// What a scheduled job does every few minutes: clears the holds that ran out, closes the unpaid payments behind
// them, asks about the payments whose notification may be lost, takes up the work earlier calls left, and reports
// what the admin should look at.
//
// A payment is never called cancelled on our word alone. The provider is asked to cancel it; when it has, the
// order is cancelled; when it will not (the customer paid in that very minute, the payment is authorised, the
// provider cannot cancel), its status is read and applied like a notification, so a payment that did arrive goes
// the "paid after the hold ran out" way. The payment behind an order that a person cancelled is closed likewise.
// Orders without a hold (tracks) are only asked about: they end when the provider says that their payment did, and
// are reported as overdue once they have waited for it longer than the order settings allow. One whose payment was
// never opened has nothing to wait for, and is cancelled after `UNOPENED_MS`.
//
// The provider is asked about `ASKS_PER_RUN` payments a pass, those not asked for longest first. A payment that is
// still open is left alone until it is twice as old as when it was asked, 15 minutes to a day later.
//
// Orders do not depend on each other here: an error in one is reported (`failed`) and the pass goes on, so the
// effects gathered from the others always reach the caller.
import { expire } from '../booking/index.ts';
import { isFinal, overdueOrders } from '../orders/index.ts';
import { isFinal as isFinalPayment, isPaymentError } from '../payments/index.ts';
import type { PaymentEvent } from '../payments/index.ts';
import { applyEvent, Busy, commit, messageOf, progress, releaseOrder } from './settle.ts';
import type { Run } from './settle.ts';
import { PAYMENT_CLAIM_MS } from './start.ts';
import { isUnfinished } from './store.ts';
import type { Checkout, CheckoutDeps, SweepResult, Unsettled } from './types.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How many payments one pass asks the provider about. */
export const ASKS_PER_RUN = 20;

/** The shortest and the longest time between two questions about one payment; the first one waits the shortest. */
const ASK_AGAIN_MS = { min: 15 * MINUTE, max: DAY } as const;

/** How long an order without a hold is kept for a customer whose payment could not be opened. */
export const UNOPENED_MS = DAY;

const awaiting = (checkout: Checkout): boolean => checkout.order.state === 'awaiting-payment';

/** Whether the order has no more use for its payment: its hold ran out, or it is over. */
const givenUp = ({ order, slot }: Checkout, now: number): boolean => isFinal(order) || (order.state === 'awaiting-payment' && slot !== undefined && now >= slot.holdExpiresAt);

/** Whether the provider is to be asked now about a payment that has not ended here. */
function isAskDue(checkout: Checkout, now: number): boolean {
  const { payment, paymentAskedAt: asked, createdAt } = checkout;
  if (!payment || isFinalPayment(payment.status)) return false;
  if (asked !== undefined) return now - asked >= Math.min(Math.max(asked - createdAt, ASK_AGAIN_MS.min), ASK_AGAIN_MS.max);
  // While a hold runs, the customer may still be paying.
  return givenUp(checkout, now) || (!checkout.slot && now - createdAt >= ASK_AGAIN_MS.min);
}

/** Whether no payment was ever opened for the order, and none will be: its hold ran out, or nobody came back. */
function isAbandoned(checkout: Checkout, now: number): boolean {
  if (checkout.payment || !awaiting(checkout)) return false;
  if (checkout.slot) return givenUp(checkout, now);
  const { createdAt, paymentClaim } = checkout;
  return now - createdAt >= UNOPENED_MS && (!paymentClaim || now - paymentClaim.at >= PAYMENT_CLAIM_MS);
}

/** Learns how an order's payment stands, and closes it first when the order has no more use for it. */
async function askProvider(run: Run, checkout: Checkout): Promise<Checkout> {
  const { payments } = run.deps;
  const payment = checkout.payment!;

  let event: PaymentEvent | undefined;
  try {
    if (payment.status === 'pending' && payments.cancel && givenUp(checkout, run.now)) {
      try {
        await payments.cancel(payment.paymentId);
        event = { provider: payment.provider, paymentId: payment.paymentId, reference: payment.reference, status: 'cancelled', amount: payment.amount, test: false };
      } catch (error) {
        if (!isPaymentError(error, 'rejected')) throw error;
      }
    }
    event ??= await payments.getPayment(payment.paymentId);
  } catch (error) {
    // Unreachable just now: the next sweep asks again.
    if (isPaymentError(error, 'transport')) return checkout;
    // An answer, though no status: noted, so that it is not asked for in every pass, and reported (`failed`).
    if (isPaymentError(error)) await commit(run, { ...checkout, paymentAskedAt: run.now });
    throw error;
  }
  const { checkout: applied } = await applyEvent(run, checkout, event);
  return isFinalPayment(applied.payment!.status) ? applied : commit(run, { ...applied, paymentAskedAt: run.now });
}

function unsettledOf(checkout: Checkout): Unsettled[] {
  const orderId = checkout.order.id;
  const found: Unsettled[] = [];
  const { settlement, refund } = checkout;
  if (settlement && !settlement.done) {
    const error = settlement.lastError;
    found.push({ orderId, what: 'settlement', state: 'pending', ...(error ? { error: `${error.step}: ${error.kind}: ${error.message}` } : {}) });
  }
  if (refund && refund.state !== 'done') found.push({ orderId, what: 'refund', state: refund.state, ...(refund.lastError ? { error: refund.lastError } : {}) });
  return found;
}

/** One pass over everything unfinished. Safe to run as often as wanted, and alongside notifications. */
export async function sweep(deps: CheckoutDeps): Promise<SweepResult> {
  const now = deps.now();
  const run: Run = { deps, now, effects: [] };
  const result: SweepResult = { expiredHolds: [], cancelled: [], unsettled: [], overdue: [], skipped: [], failed: [], effects: run.effects };

  result.expiredHolds = await deps.store.updateBooking((state) => ({
    state: expire(state, now),
    result: state.holds.filter((held) => held.expiresAt <= now).map((held) => held.id),
  }));

  const unfinished = await deps.store.unfinished();
  const due = unfinished.filter((checkout) => isAskDue(checkout, now)).sort((a, b) => (a.paymentAskedAt ?? 0) - (b.paymentAskedAt ?? 0));
  const asked = new Set(due.slice(0, ASKS_PER_RUN));

  const orders = [];
  for (const stored of unfinished) {
    let checkout = stored;
    try {
      if (asked.has(stored)) checkout = await askProvider(run, checkout);
      else if (isAbandoned(checkout, now)) checkout = await releaseOrder(run, checkout);
      else checkout = await progress(run, checkout);
      // Finished by a person past the checkout: saved once, so that a database stops listing it.
      if (checkout.version === stored.version && !isUnfinished(checkout)) checkout = await commit(run, checkout);
      if (awaiting(stored) && checkout.order.state === 'cancelled') result.cancelled.push(checkout.order.id);
    } catch (error) {
      if (error instanceof Busy) result.skipped.push(stored.order.id);
      else result.failed.push({ orderId: stored.order.id, error: messageOf(error) });
      continue;
    }
    result.unsettled.push(...unsettledOf(checkout));
    orders.push(checkout.order);
  }

  result.overdue = overdueOrders(orders, deps.settings.orders, new Date(now));
  return result;
}
