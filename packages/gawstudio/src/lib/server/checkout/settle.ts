// What a payment's event does to an order, as steps that can each be repeated. `applyEvent` stores the payment's
// new status first, in one save with the note of what is owed; `progress` then works that off and is what a
// notification delivered again, and the sweep, call to take up whatever an earlier call left.
//
// Why a step is safe to repeat:
// - the payment's effect comes from `applyPaymentEvent`, which gives `confirm` or `release` once in its life;
// - the session is confirmed under the order's id, and `confirmLate` returns the same session when asked twice;
// - the calls to the invoicing provider and the refund are made by one run at a time, under a claim stored
//   before each of them (`workClaim`): another run stops (`Busy`) while the claim is fresh, and takes the work up
//   from the last marker once it has expired;
// - every other step writes its marker in the save that follows it, and that save is refused when another
//   request got there first (`Busy`): the loser stops.
//
// Effects are stored with the save that makes them due (`Checkout.outbox`), handed to the run once that save is
// known to be stored, and struck out by a second one (`commit`). Every way out of the use cases returns them, an
// error included. A save that failed without an answer is looked up: stored, its effects go out; not stored, they
// do not, since the retry decides again, perhaps otherwise. When the store cannot say either, the run hands out
// nothing, and whoever next works on the order finds in the outbox what is owed, or nothing. An effect can come
// twice, under the same `id`, when the striking out failed.
//
// What this cannot give:
// - a request that dies between striking its effects out and the caller's queue has lost them, so the caller
//   should queue the effects before it answers the provider;
// - a single provider call that takes longer than the claim can be made again by the run that takes over, and so
//   can one whose run died before its marker was stored. The invoice is then found by the order's reference, a
//   paid invoice takes no second payment, and a second refund is refused; an invoice e-mail goes out twice.
import { accountForOrder, issueMagicLink } from '../auth/index.ts';
import { confirmLate, release } from '../booking/index.ts';
import type { InvoiceLine, InvoicingError, Result } from '../invoicing/index.ts';
import { isFinal, pragueDate, transition } from '../orders/index.ts';
import type { Order, OrderState, QuoteLine } from '../orders/index.ts';
import { applyPaymentEvent, isPaymentError, noteRefund } from '../payments/index.ts';
import type { PaymentEvent, PaymentOutcome } from '../payments/index.ts';
import type { AlertProblem, Amount, Checkout, CheckoutDeps, Effect, InvoiceStep, Recipient, Settlement } from './types.ts';

/** One call of a use case: its dependencies, its one reading of the clock, and the effects gathered so far. */
export interface Run {
  deps: CheckoutDeps;
  now: number;
  effects: Effect[];
}

/** Another request saved the order first: this one stops and leaves the rest to it, or to the next delivery. */
export class Busy extends Error {
  override readonly name = 'Busy';
}

/** How often a save is made again on a fresh copy, after another request's, before the run gives way. */
const SAVE_ATTEMPTS = 5;

/**
 * Saves the order, and hands out the effects that this save makes due: none when another request was first, or
 * when the save failed and was not stored.
 */
export async function commit(run: Run, checkout: Checkout, effects: readonly Effect[] = []): Promise<Checkout> {
  const id = crypto.randomUUID();
  const next = effects.length === 0 ? checkout : { ...checkout, outbox: [...(checkout.outbox ?? []), { id, effects: effects.map(withoutLink) }] };
  let saved: Checkout | undefined;
  try {
    saved = await run.deps.store.save(next);
  } catch (error) {
    // Stored or not, the failure does not say; the stored order does, as soon as it can be read.
    const stored = effects.length === 0 ? undefined : await run.deps.store.get(checkout.order.id).catch(() => undefined);
    if (stored) await handOut(run, stored, id, effects).catch(() => undefined);
    throw error;
  }
  if (!saved) throw new Busy(`order ${checkout.order.id} was changed by another request`);
  return effects.length === 0 ? saved : handOut(run, saved, id, effects);
}

/**
 * Strikes a stored entry of the outbox out and hands its effects to the run. An entry that is gone was handed out
 * by another run. Returns the order as it is stored then, with what other requests changed meanwhile.
 */
async function handOut(run: Run, checkout: Checkout, id: string, effects: readonly Effect[]): Promise<Checkout> {
  for (let attempt = 1; checkout.outbox?.some((entry) => entry.id === id); attempt++) {
    const { outbox, ...rest } = checkout;
    const others = outbox!.filter((entry) => entry.id !== id);
    let saved: Checkout | undefined;
    try {
      saved = await run.deps.store.save(others.length > 0 ? { ...rest, outbox: others } : rest);
    } catch (error) {
      // They are due all the same; should the entry still be there, they come once more under the same ids.
      run.effects.push(...effects);
      throw error;
    }
    if (saved) {
      run.effects.push(...effects);
      return saved;
    }
    const fresh = await run.deps.store.get(checkout.order.id);
    if (!fresh) throw new Busy(`order ${checkout.order.id} is gone`);
    checkout = fresh;
    // Still in the outbox, so not lost: the next run on this order hands them out.
    if (attempt === SAVE_ATTEMPTS) break;
  }
  return checkout;
}

type Confirmation = Extract<Effect, { template: 'order-confirmed' }>;

const isConfirmation = (effect: Effect): effect is Confirmation => effect.type === 'email' && effect.template === 'order-confirmed';

/** An effect as the outbox keeps it: the sign-in token is stored nowhere, and a new one is made in its place. */
const withoutLink = (effect: Effect): Effect => (isConfirmation(effect) ? { ...effect, data: { ...effect.data, link: { token: '', expiresAt: 0 } } } : effect);

/** Hands out the effects of a run that stored them and never learnt so, or died before it struck them out. */
async function handOutOwed(run: Run, checkout: Checkout): Promise<Checkout> {
  for (const { id, effects } of checkout.outbox ?? []) {
    const due: Effect[] = [];
    for (const effect of effects) due.push(isConfirmation(effect) ? { ...effect, data: { ...effect.data, link: await orderLink(run, checkout) } } : effect);
    checkout = await handOut(run, checkout, id, due);
  }
  return checkout;
}

/** A new magic link that signs the customer in to the order. */
async function orderLink(run: Run, checkout: Checkout): Promise<Confirmation['data']['link']> {
  const { auth, settings } = run.deps;
  const orderId = checkout.order.id;
  const link = await issueMagicLink(auth, { email: checkout.customer.email, purpose: { kind: 'order', orderId }, now: run.now, settings: settings.auth });
  if (!link) throw new Error(`checkout: order ${orderId} has no usable address`);
  return { token: link.token, expiresAt: link.expiresAt };
}

/**
 * How long a run's claim on an order's work at the providers keeps other runs out. It is renewed before every
 * call, so it has to outlast one call, not the chain; a claim this old belongs to a run that died or hangs.
 */
export const WORK_CLAIM_MS = 2 * 60_000;

/**
 * Takes the order's work for this run, in one save with `change`. A fresh claim of another run, or a save that
 * another request won, is `Busy`: the work stays noted on the order, for the next notification or sweep.
 */
async function claim(run: Run, checkout: Checkout, change: Partial<Checkout> = {}): Promise<Checkout> {
  const now = run.deps.now();
  if (checkout.workClaim && now - checkout.workClaim.at < WORK_CLAIM_MS) throw new Busy(`order ${checkout.order.id} is being worked on by another request`);
  return commit(run, { ...checkout, ...change, workClaim: { id: crypto.randomUUID(), at: now } });
}

/**
 * Saves a change under the claim this run holds, and renews it, or lets it go with `release`. Requests that do
 * not hold the claim may save the order meanwhile (news about the payment, an account): the change is then made
 * on the fresh copy, so what the provider did is not forgotten. When the claim is another run's by now, that run
 * has the work: `Busy`, and this one makes no further call.
 */
async function saveHeld(run: Run, held: Checkout, change: (checkout: Checkout) => Partial<Checkout>, { release = false, effects = [] }: { release?: boolean; effects?: readonly Effect[] } = {}): Promise<Checkout> {
  const id = held.workClaim!.id;
  let checkout: Checkout | undefined = held;
  for (let attempt = 1; ; attempt++) {
    const { workClaim: _, ...rest }: Checkout = { ...checkout, ...change(checkout) };
    try {
      const saved = await commit(run, release ? rest : { ...rest, workClaim: { id, at: run.deps.now() } }, effects);
      // Handing the effects out may have ended on a copy another run saved: its claim is not this run's to use.
      if (release || saved.workClaim?.id === id) return saved;
    } catch (error) {
      if (!(error instanceof Busy) || attempt === SAVE_ATTEMPTS) throw error;
      checkout = await run.deps.store.get(held.order.id);
      if (checkout?.workClaim?.id !== id) throw error;
      continue;
    }
    throw new Busy(`order ${held.order.id} was taken over by another request`);
  }
}

export const customerOf = (checkout: Checkout): Recipient => ({ kind: 'customer', ...checkout.customer });

export const totalOf = (checkout: Checkout): Amount => ({ amount: checkout.quote.total, currency: checkout.quote.currency });

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const STUDIO: Recipient = { kind: 'studio' };

/** `about` is what tells this alert from another with the same problem, the payment's id in it: part of the effect's id. */
export function alert(problem: AlertProblem, detail: string, about: string, orderId?: string): Effect {
  return { type: 'email', id: `${orderId ?? 'unknown'}:studio-alert:${problem}:${about}`, to: STUDIO, template: 'studio-alert', data: { ...(orderId ? { orderId } : {}), problem, detail } };
}

/** Raises a studio alert unless this order already raised it: for problems an event delivered again would repeat. */
async function alertOnce(run: Run, checkout: Checkout, problem: AlertProblem, key: string, detail: string): Promise<Checkout> {
  if (checkout.alerts.includes(key)) return checkout;
  return commit(run, { ...checkout, alerts: [...checkout.alerts, key] }, [alert(problem, detail, key, checkout.order.id)]);
}

/** The order moved on; a move its flow does not allow means the stored data contradicts itself. */
function advance(order: Order, to: OrderState, now: number): Order {
  const moved = transition(order, to, new Date(now));
  if (!moved.ok) throw new Error(`checkout: order ${order.id} cannot go from ${order.state} to ${to}`);
  return moved.order;
}

/**
 * Applies a provider's event to an order, and does what follows from it. An event that changes nothing still
 * takes up unfinished work, which is what makes a notification delivered again the retry.
 */
export async function applyEvent(run: Run, checkout: Checkout, event: PaymentEvent): Promise<{ checkout: Checkout; outcome: PaymentOutcome }> {
  const orderId = checkout.order.id;
  if (!checkout.payment) {
    // A payment whose creation never answered us: nobody was sent to it, so it is reported, not adopted.
    const detail = `Payment ${event.paymentId} (${event.status}) names order ${orderId}, which has no payment on record.`;
    return { checkout: await alertOnce(run, checkout, 'payment-mismatch', `no-payment:${event.paymentId}:${event.status}`, detail), outcome: 'payment_mismatch' };
  }

  const applied = applyPaymentEvent(checkout.payment, event, run.now, { acceptTest: run.deps.settings.acceptTestPayments });
  switch (applied.outcome) {
    case 'applied': {
      const settlement: Settlement = { booking: checkout.slot ? 'pending' : 'none', done: false };
      checkout = await commit(run, { ...checkout, payment: applied.record, ...(applied.effect === 'confirm' ? { settlement } : {}) });
      break;
    }
    case 'noted':
      // The status stands; the payment's method or its refunded amount is news, and is kept.
      checkout = await commit(run, { ...checkout, payment: applied.record });
      break;
    case 'duplicate':
    case 'stale':
      break;
    case 'conflict': {
      const detail = `Payment ${event.paymentId} of order ${orderId} is ${checkout.payment.status} here and ${event.status} at the provider.`;
      return { checkout: await alertOnce(run, checkout, 'payment-conflict', `conflict:${event.paymentId}:${event.status}`, detail), outcome: applied.outcome };
    }
    default: {
      const detail = `An event for order ${orderId} does not match its payment (${applied.outcome}): payment ${event.paymentId}, ${event.status}, ${event.amount.amount} ${event.amount.currency}${event.test ? ', test' : ''}.`;
      return { checkout: await alertOnce(run, checkout, 'payment-mismatch', `${applied.outcome}:${event.paymentId}:${event.status}`, detail), outcome: applied.outcome };
    }
  }
  return { checkout: await progress(run, checkout), outcome: applied.outcome };
}

/** Works off whatever the order's stored state says is owed. Does nothing when nothing is. */
export async function progress(run: Run, checkout: Checkout): Promise<Checkout> {
  checkout = await handOutOwed(run, checkout);
  if (checkout.payment?.status === 'cancelled' && checkout.order.state === 'awaiting-payment') checkout = await releaseOrder(run, checkout);
  if (checkout.payment?.status === 'paid' && checkout.settlement && !checkout.settlement.done) checkout = closedUnpaid(checkout.order) ? await setAside(run, checkout) : await settlePaid(run, checkout);
  if (checkout.refund?.state === 'pending') checkout = await refund(run, checkout);
  return checkout;
}

/** Whether the order ended without ever having been paid: cancelled, or closed by a person's own refund. */
const closedUnpaid = (order: Order): boolean => isFinal(order) && !order.history.some((entry) => entry.state === 'paid');

/**
 * Money came for an order that was closed before the payment was settled. The payment stays on record and nothing
 * is confirmed, booked, invoiced or refunded: what becomes of the money is a person's decision, asked for once.
 */
async function setAside(run: Run, checkout: Checkout): Promise<Checkout> {
  const { settlement: _, session: __, ...rest } = checkout;
  const { order, slot } = checkout;
  const { paymentId } = checkout.payment!;
  // The run that was settling may have booked the slot just before the order was closed. Freed before the save,
  // so that no failure leaves it taken: a closed order never takes it again.
  if (slot) {
    await run.deps.store.updateBooking((state) => ({ state: { ...release(state, order.id), sessions: state.sessions.filter((session) => session.id !== order.id) }, result: undefined }), { ids: [order.id] });
  }
  const { amount, currency } = totalOf(checkout);
  const detail = `Payment ${paymentId} (${amount} ${currency}) came for order ${order.id}, which is ${order.state}. Nothing was confirmed, invoiced or refunded: decide whether to return the money or to make a new order.`;
  return commit(run, rest, [alert('closed-order-paid', detail, paymentId, order.id)]);
}

/**
 * The payment failed or was given up: the order is cancelled and the slot is free again. The slot only after the
 * save is won: until then the customer may have come back and taken it again. Should the release fail, the hold
 * runs out by itself.
 */
export async function releaseOrder(run: Run, checkout: Checkout): Promise<Checkout> {
  const { slot, order } = checkout;
  const effects: Effect[] = [];
  // Without a payment the customer never reached the provider and was told so on the spot: nothing to write.
  if (checkout.payment) {
    const reason = slot && run.now >= slot.holdExpiresAt ? 'expired' : 'cancelled';
    effects.push({
      type: 'email',
      id: `${order.id}:payment-not-completed`,
      to: customerOf(checkout),
      template: 'payment-not-completed',
      data: { orderId: order.id, reason, ...(slot ? { slot: { start: slot.start, end: slot.end } } : {}) },
    });
  }
  const cancelled = await commit(run, { ...checkout, order: advance(order, 'cancelled', run.now) }, effects);
  if (slot) await run.deps.store.updateBooking((state) => ({ state: release(state, order.id), result: undefined }), { ids: [order.id] });
  return cancelled;
}

const UNITS: Record<QuoteLine['unit'], string | undefined> = { session: undefined, hour: 'h', track: 'track', discount: undefined };

const invoiceLine = (line: QuoteLine): InvoiceLine => {
  const unit = UNITS[line.unit];
  return { name: line.description, quantity: line.quantity, ...(unit ? { unit } : {}), unitPrice: line.unitPrice, vatRate: line.vatRateBp / 100 };
};

/** Our key for a billing identity: the account, and the company when the order is for one. */
function billingReference(accountId: string, checkout: Checkout): string {
  const company = checkout.quote.company;
  return company?.name ? `account:${accountId}:company:${company.companyId ?? company.name}` : `account:${accountId}`;
}

const invoiceDone = (settlement: Settlement, sendEmail: boolean): boolean =>
  settlement.invoiceId !== undefined && settlement.invoicePaid === true && (!sendEmail || settlement.invoiceEmailed === true);

/**
 * The invoice for a paid order: the customer at the provider, the invoice (found by the order's reference when
 * it was already issued), the payment on it, and the provider's e-mail. Stops at the first failure and notes
 * it; the steps already made are not made again. One run at a time: the claim is saved right before every call.
 */
async function invoice(run: Run, checkout: Checkout, accountId: string): Promise<Checkout> {
  const { deps, now } = run;
  const { invoicing, settings } = deps;
  const orderId = checkout.order.id;
  const payment = checkout.payment!;
  const { quote } = checkout;
  let step: InvoiceStep = 'customer';

  /** Stores what a step did. The claim is renewed by the same save, which leaves the next call its whole time. */
  const mark = (changes: Partial<Settlement>, effects: readonly Effect[] = []): Promise<Checkout> =>
    saveHeld(run, checkout, (fresh) => ({ settlement: { ...fresh.settlement!, ...changes } }), { effects });
  const failed = (error: InvoicingError): Promise<Checkout> =>
    saveHeld(run, checkout, (fresh) => ({ settlement: { ...fresh.settlement!, lastError: { step, kind: error.kind, message: error.message, at: now } } }), { release: true });
  /** The value, or `undefined` after noting the failure. */
  const taken = async <T>(result: Result<T>): Promise<{ value: T } | undefined> => {
    if (result.ok) return { value: result.value };
    checkout = await failed(result.error);
    return undefined;
  };

  checkout = await claim(run, checkout);
  try {
    if (!checkout.settlement!.invoiceCustomerId) {
      const company = quote.company;
      const customer = await taken(
        await invoicing.ensureCustomer({
          reference: billingReference(accountId, checkout),
          name: checkout.customer.name,
          email: checkout.customer.email,
          ...(company?.name ? { company: { name: company.name, ...(company.companyId ? { companyId: company.companyId } : {}), ...(company.vatId ? { vatId: company.vatId } : {}) } } : {}),
        }),
      );
      if (!customer) return checkout;
      checkout = await mark({ invoiceCustomerId: customer.value.id });
    }

    const paidOn = pragueDate(new Date(payment.updatedAt));
    if (!checkout.settlement!.invoiceId) {
      step = 'invoice';
      const issuedOn = pragueDate(new Date(now));
      const exchangeRate = await deps.exchangeRate?.(quote.currency, paidOn);
      // Asking for the rate took its own time: the claim is made sure of before the invoice is.
      if (deps.exchangeRate) checkout = await mark({});
      const issued = await taken(
        await invoicing.createInvoice({
          orderReference: orderId,
          customerId: checkout.settlement!.invoiceCustomerId!,
          currency: quote.currency,
          priceMode: quote.pricesIncludeVat ? 'gross' : 'net',
          lines: quote.lines.map(invoiceLine),
          language: checkout.customer.language,
          tag: settings.invoiceTag,
          issuedOn,
          // Paid before the work is done: the day of the payment is the day of the taxable supply.
          ...(paidOn !== issuedOn ? { taxableSupplyOn: paidOn } : {}),
          ...(exchangeRate ? { exchangeRate } : {}),
          ...(settings.invoiceNote ? { note: settings.invoiceNote } : {}),
          ...(settings.invoicePaymentMethod ? { paymentMethod: settings.invoicePaymentMethod } : {}),
        }),
      );
      if (!issued) return checkout;
      const { document } = issued.value;
      const effects: Effect[] = [];
      if (document.total.amount !== payment.amount.amount || document.total.currency !== payment.amount.currency) {
        const detail = `Invoice ${document.number} of order ${orderId} is for ${document.total.amount} ${document.total.currency}; ${payment.amount.amount} ${payment.amount.currency} was paid.`;
        effects.push(alert('invoice-total-mismatch', detail, payment.paymentId, orderId));
      }
      checkout = await mark({ invoiceId: document.id, invoiceUrl: document.publicUrl }, effects);
    }

    if (!checkout.settlement!.invoicePaid) {
      step = 'payment';
      const recorded = await taken(await invoicing.recordPayment(checkout.settlement!.invoiceId!, { paidOn, amount: totalOf(checkout) }));
      if (!recorded) return checkout;
      checkout = await mark({ invoicePaid: true });
    }

    if (settings.sendInvoiceEmail && !checkout.settlement!.invoiceEmailed) {
      step = 'email';
      const sent = await taken(await invoicing.sendInvoiceEmail(checkout.settlement!.invoiceId!));
      if (!sent) return checkout;
      checkout = await mark({ invoiceEmailed: true });
    }
  } catch (error) {
    if (error instanceof Busy) throw error;
    // An adapter that throws instead of answering: noted like any failure, and retried like one.
    return failed({ kind: 'unexpected', message: messageOf(error) });
  }

  return saveHeld(
    run,
    checkout,
    (fresh) => {
      const { lastError: _, ...settlement } = fresh.settlement!;
      return { settlement };
    },
    { release: true },
  );
}

/**
 * Everything a paid order is owed, in order: the session (recording), the order's state, the customer's account,
 * the invoice with its payment, the confirmation with the order's magic link.
 *
 * A failing invoice does not hold the confirmation back: the customer has paid and is told so; the invoice
 * follows when invoicing works again (the next notification or sweep).
 */
async function settlePaid(run: Run, checkout: Checkout): Promise<Checkout> {
  const { deps, now } = run;
  const orderId = checkout.order.id;
  const { slot } = checkout;

  if (slot && checkout.settlement!.booking === 'pending') {
    // The paid hold becomes a session in one change of the booking state. A payment that comes after the hold
    // ran out is the booking's late acceptance (`confirmLate`): the slot is given if it is still free, and the
    // lead time is not asked again. When it cannot be had, the answer is the refusal, and the money goes back.
    const context = await deps.booking();
    const request = { id: orderId, start: slot.start, end: slot.end, technicianId: slot.technicianId };
    const secured = await deps.store.updateBooking(
      (state) => {
        const outcome = confirmLate(state, request, context, now);
        return { state: outcome.state, result: outcome };
      },
      { ids: [orderId] },
    );
    if (!secured.ok) {
      // The slot went to someone else, or the calendar took it: no invoice is issued. The order was never
      // `paid` in the lifecycle's sense (nothing was sold): it waits where it is until the refund is through,
      // and then goes straight to `refunded`.
      const window = { start: slot.start, end: slot.end };
      return commit(
        run,
        {
          ...checkout,
          settlement: { ...checkout.settlement!, booking: 'lost', done: true },
          refund: { reason: 'slot-lost', detail: secured.reason, amount: totalOf(checkout), state: 'pending', attempts: 0 },
        },
        [
          { type: 'email', id: `${orderId}:slot-lost`, to: customerOf(checkout), template: 'slot-lost', data: { orderId, slot: window, amount: totalOf(checkout) } },
          alert('slot-lost', `Order ${orderId} was paid, and its slot could not be confirmed (${secured.reason}); the payment is being refunded.`, checkout.payment!.paymentId, orderId),
        ],
      );
    }
    checkout = await commit(run, { ...checkout, session: secured.session, settlement: { ...checkout.settlement!, booking: secured.late ? 'rebooked' : 'confirmed' } });
  }

  if (checkout.order.state === 'awaiting-payment') {
    let order = advance(checkout.order, 'paid', now);
    // A classic order now waits for its files. A recording order stays paid until its session; an AI order
    // stays paid until its draft is started, which is the `order-paid` effect's business.
    if (order.flow === 'classic') order = advance(order, 'awaiting-files', now);
    checkout = await commit(run, { ...checkout, order });
  }

  let accountId = checkout.settlement!.accountId;
  if (!accountId) {
    const ensured = await accountForOrder(deps.auth, checkout.customer.email, now);
    if (!ensured) throw new Error(`checkout: order ${orderId} has no usable address`);
    accountId = ensured.account.id;
    checkout = await commit(run, { ...checkout, settlement: { ...checkout.settlement!, accountId } });
  }

  if (!invoiceDone(checkout.settlement!, deps.settings.sendInvoiceEmail)) checkout = await invoice(run, checkout, accountId);

  if (!checkout.settlement!.confirmed) {
    const link = await orderLink(run, checkout);
    const { flow } = checkout.order;
    const session = checkout.session ? { session: checkout.session } : {};
    const total = totalOf(checkout);
    const invoiceUrl = checkout.settlement!.invoiceUrl;
    checkout = await commit(run, { ...checkout, settlement: { ...checkout.settlement!, confirmed: true } }, [
      {
        type: 'email',
        id: `${orderId}:order-confirmed`,
        to: customerOf(checkout),
        template: 'order-confirmed',
        data: { orderId, flow, lines: checkout.quote.lines, total, ...session, link, ...(invoiceUrl ? { invoiceUrl } : {}) },
      },
      {
        type: 'email',
        id: `${orderId}:studio-new-order`,
        to: STUDIO,
        template: 'studio-new-order',
        data: { orderId, flow, total, customer: { name: checkout.customer.name, email: checkout.customer.email }, ...session },
      },
      { type: 'order-paid', id: `${orderId}:order-paid`, orderId, flow, ...session },
    ]);
  }

  if (invoiceDone(checkout.settlement!, deps.settings.sendInvoiceEmail)) checkout = await commit(run, { ...checkout, settlement: { ...checkout.settlement!, done: true } });
  return checkout;
}

/**
 * Returns the payment of a lost slot. The order goes from `awaiting-payment` straight to `refunded` once the
 * money is back, and the payment's record notes the amount (Comgate never reports a refund itself). One run at a
 * time asks the provider, under a claim. A provider that cannot be reached is asked again by the next call, up to
 * `refundAttempts` times; a refusal, or the last failed attempt, leaves the refund to a person (`manual`) and
 * says so to the studio. A refund is always the whole amount under one reference, so a provider that did carry
 * out an attempt we never heard back from refuses the next one as more than was paid, and that ends as `manual`
 * too: never as money returned twice. The alert then asks the person to look first (`uncertain`).
 */
async function refund(run: Run, checkout: Checkout): Promise<Checkout> {
  const { deps, now } = run;
  const owed = checkout.refund!;
  const { amount } = owed;
  const orderId = checkout.order.id;
  // A claim still there once `claim` lets this run past it has expired: that attempt was never answered.
  const abandoned = checkout.workClaim !== undefined;
  const exhausted = abandoned && owed.attempts >= deps.settings.refundAttempts;
  const attempts = exhausted ? owed.attempts : owed.attempts + 1;
  const held = await claim(run, checkout, { refund: { ...owed, attempts, ...(abandoned ? { uncertain: true } : {}) } });

  /** Notes the attempt's failure; without another attempt to come, the refund is a person's. */
  const failed = (lastError: string, message: string, { uncertain, again }: { uncertain: boolean; again: boolean }): Promise<Checkout> => {
    const todo = uncertain
      ? 'An attempt that was never answered may already have returned the money: look the payment up at the provider, and make the refund by hand only if it has not.'
      : 'It has to be made by hand.';
    return saveHeld(run, held, (fresh) => ({ refund: { ...fresh.refund!, state: again ? 'pending' : 'manual', lastError, ...(uncertain ? { uncertain } : {}) } }), {
      release: true,
      effects: again ? [] : [alert('refund-failed', `The refund of order ${orderId} (${amount.amount} ${amount.currency}) did not go through: ${message}. ${todo}`, checkout.payment!.paymentId, orderId)],
    });
  };

  if (exhausted) return failed('unanswered: the last attempt broke off', 'the last attempt broke off', { uncertain: true, again: false });
  try {
    await deps.payments.refund({ paymentId: checkout.payment!.paymentId, amount, reference: `${orderId}-refund` });
  } catch (error) {
    // Anything else is a fault of ours: the claim is left to expire, which counts the attempt as unanswered.
    if (!isPaymentError(error)) throw error;
    const unanswered = error.kind === 'transport';
    return failed(`${error.kind}: ${error.message}`, error.message, { uncertain: unanswered || held.refund!.uncertain === true, again: unanswered && attempts < deps.settings.refundAttempts });
  }

  const returned = noteRefund(held.payment!, amount.amount).refunded!;
  return saveHeld(
    run,
    held,
    (fresh) => {
      const { lastError: _, uncertain: __, ...rest } = fresh.refund!;
      return {
        // Closed by a person meanwhile, it stays what they made it; the money is back either way.
        order: isFinal(fresh.order) ? fresh.order : advance(fresh.order, 'refunded', now),
        // A provider that reports refunds may have told us of this one already: it is not counted twice.
        payment: { ...fresh.payment!, refunded: Math.max(fresh.payment!.refunded ?? 0, returned) },
        refund: { ...rest, state: 'done' },
      };
    },
    { release: true },
  );
}
