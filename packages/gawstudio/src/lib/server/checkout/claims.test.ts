// Two runs on one order, runs that die or hang half-way, and errors in the middle of a pass: what must hold is
// that the outside world is asked once, nothing owed is forgotten, and no effect is lost.
import { describe, expect, test } from 'bun:test';

import { redeem } from '../auth/index.ts';
import { PaymentError } from '../payments/index.ts';
import { WORK_CLAIM_MS } from './settle.ts';
import { startCheckout } from './start.ts';
import { sweep } from './sweep.ts';
import { MINUTE, MORNING, names, recordingCart, slot, STORES, studio, tracksCart } from './testing.ts';
import type { Studio } from './testing.ts';
import type { Checkout, Effect } from './types.ts';

const CONFIRMED = ['order-confirmed', 'studio-new-order', 'order-paid'];
const STEPS = ['ensureCustomer', 'createInvoice', 'recordPayment', 'sendInvoiceEmail'] as const;

/**
 * Makes the next call of a method wait: before it does anything, or after it did its work (`answer`: the caller
 * is kept from hearing of it). `reached` resolves when the call waits; `release` lets it go on.
 */
function pause<T extends object>(target: T, method: keyof T & string, at: 'call' | 'answer' = 'call') {
  const original = (target[method] as (...args: unknown[]) => Promise<unknown>).bind(target);
  let release!: () => void;
  let arrived!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const reached = new Promise<void>((resolve) => (arrived = resolve));
  let calls = 0;
  const wrapped = async (...args: unknown[]) => {
    if (++calls > 1) return original(...args);
    if (at === 'call') {
      arrived();
      await gate;
      return original(...args);
    }
    let answer: () => unknown;
    try {
      const value = await original(...args);
      answer = () => value;
    } catch (error) {
      answer = () => {
        throw error;
      };
    }
    arrived();
    await gate;
    return answer();
  };
  (target as Record<string, unknown>)[method] = wrapped;
  return { reached, release, calls: () => calls };
}

const calls = (s: Studio) => STEPS.map((step) => s.invoicing.calls.filter((call) => call === step).length);

const alertText = (effects: readonly Effect[]): string =>
  effects.flatMap((effect) => (effect.type === 'email' && effect.template === 'studio-alert' && effect.data.problem === 'refund-failed' ? [effect.data.detail] : [])).join('\n');

/** An order paid at the provider whose slot a rehearsal has taken: its notification leads to the refund. */
async function lostSlot(s: Studio): Promise<void> {
  await startCheckout(s.deps, recordingCart('order-rec-1'));
  s.calendar.push({ start: MORNING.start, end: MORNING.end, kind: 'calendar' });
  s.payments.settle('fake-1', 'paid');
}

for (const kind of STORES) {
  describe(`one run at a time on the ${kind} store`, () => {
    for (const step of STEPS) {
      test(`invoice: a sweep and a repeated notification during ${step} ask for nothing twice`, async () => {
        const s = studio({}, kind);
        await startCheckout(s.deps, tracksCart('order-mix-1'));
        const paused = pause(s.invoicing, step);
        const first = s.settle('order-mix-1', 'paid');
        await paused.reached;

        const swept = await sweep(s.deps);
        expect(swept).toMatchObject({ skipped: ['order-mix-1'], effects: [] });
        expect(await s.notify('order-mix-1')).toEqual({ ok: false, error: 'busy', status: 503, effects: [] });
        // Turned away, and not forgotten: the order is still the next sweep's.
        expect((await s.store.unfinished()).map((checkout) => checkout.order.id)).toEqual(['order-mix-1']);

        paused.release();
        const result = await first;
        expect(result).toMatchObject({ ok: true, unfinished: false });
        expect(names(result.effects)).toEqual(CONFIRMED);
        expect(calls(s)).toEqual([1, 1, 1, 1]);
        const checkout = await s.checkout('order-mix-1');
        expect(checkout.settlement?.done).toBe(true);
        expect('workClaim' in checkout).toBe(false);
        expect(await sweep(s.deps)).toMatchObject({ skipped: [], unsettled: [], effects: [] });
        expect(calls(s)).toEqual([1, 1, 1, 1]);
      });
    }

    test('invoice: the claim of a run that died expires, and the sweep takes the work up', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, tracksCart('order-mix-1'));
      const paused = pause(s.invoicing, 'createInvoice');
      void s.settle('order-mix-1', 'paid');
      await paused.reached;

      s.clock.now += WORK_CLAIM_MS - 1;
      expect((await sweep(s.deps)).skipped).toEqual(['order-mix-1']);
      s.clock.now += 1;
      const swept = await sweep(s.deps);
      expect(swept).toMatchObject({ skipped: [], unsettled: [] });
      expect(names(swept.effects)).toEqual(CONFIRMED);
      expect(calls(s)).toEqual([1, 1, 1, 1]);
      expect((await s.checkout('order-mix-1')).settlement?.done).toBe(true);
    });

    for (const [where, target] of [
      ['a provider call', (s: Studio) => pause(s.invoicing, 'createInvoice', 'answer')],
      ['the exchange rate', (s: Studio) => pause(s.deps, 'exchangeRate')],
    ] as const) {
      test(`invoice: a run that hung in ${where} until another took over makes no further call`, async () => {
        const s = studio({}, kind);
        await startCheckout(s.deps, tracksCart('order-mix-1'));
        const paused = target(s);
        const first = s.settle('order-mix-1', 'paid');
        await paused.reached;

        s.clock.now += WORK_CLAIM_MS;
        const swept = await sweep(s.deps);
        expect(names(swept.effects)).toEqual(CONFIRMED);
        const made = [...s.invoicing.calls];

        paused.release();
        expect(await first).toEqual({ ok: false, error: 'busy', status: 503, effects: [] });
        expect(s.invoicing.calls).toEqual(made);
        expect(s.invoicing.issued).toHaveLength(1);
        expect(s.invoicing.issued[0]).toMatchObject({ emails: 1, document: { paid: true } });
      });
    }

    test('invoice: a slow run that gets on keeps its claim, step by step', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, tracksCart('order-mix-1'));
      const customer = pause(s.invoicing, 'ensureCustomer');
      const issue = pause(s.invoicing, 'createInvoice');
      const first = s.settle('order-mix-1', 'paid');
      await customer.reached;
      s.clock.now += WORK_CLAIM_MS - 1;
      customer.release();
      await issue.reached;
      s.clock.now += WORK_CLAIM_MS - 1;

      expect((await sweep(s.deps)).skipped).toEqual(['order-mix-1']);
      issue.release();
      expect(await first).toMatchObject({ ok: true, unfinished: false });
      expect(calls(s)).toEqual([1, 1, 1, 1]);
    });

    test('invoice: another save of the order in the middle of a step does not lose what the step did', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, tracksCart('order-mix-1'));
      const paused = pause(s.invoicing, 'sendInvoiceEmail', 'answer');
      const first = s.settle('order-mix-1', 'paid');
      await paused.reached;
      // News about the payment, an alert: saved by a request that does not hold the claim.
      const between = await s.checkout('order-mix-1');
      expect(await s.store.save({ ...between, alerts: ['news'] })).toBeDefined();

      paused.release();
      expect(await first).toMatchObject({ ok: true, unfinished: false });
      expect(await s.checkout('order-mix-1')).toMatchObject({ alerts: ['news'], settlement: { invoiceEmailed: true, done: true } });
      await sweep(s.deps);
      expect(calls(s)).toEqual([1, 1, 1, 1]);
    });

    test('refund: a sweep during the refund asks for none, and the order ends refunded without a false alert', async () => {
      const s = studio({}, kind);
      await lostSlot(s);
      const paused = pause(s.payments, 'refund', 'answer');
      const first = s.notify('order-rec-1');
      await paused.reached;

      const swept = await sweep(s.deps);
      expect(swept).toMatchObject({ skipped: ['order-rec-1'], effects: [] });
      paused.release();
      const result = await first;
      expect(result).toMatchObject({ ok: true, state: 'refunded', unfinished: false });
      expect(names(result.effects)).toEqual(['slot-lost', 'studio-alert:slot-lost']);
      expect(paused.calls()).toBe(1);
      const checkout = await s.checkout('order-rec-1');
      expect(checkout).toMatchObject({ refund: { state: 'done', attempts: 1 }, payment: { refunded: 387_200 } });
      expect('workClaim' in checkout).toBe(false);
      expect(await sweep(s.deps)).toMatchObject({ unsettled: [], effects: [] });
    });

    test('refund: a provider that reports the refund before it answers us is not counted twice', async () => {
      const s = studio({}, kind);
      await lostSlot(s);
      const paused = pause(s.payments, 'refund', 'answer');
      const first = s.notify('order-rec-1');
      await paused.reached;
      expect(await s.notify('order-rec-1')).toMatchObject({ ok: false, error: 'busy' });
      expect((await s.checkout('order-rec-1')).payment?.refunded).toBe(387_200);

      paused.release();
      expect(await first).toMatchObject({ ok: true, state: 'refunded' });
      expect((await s.checkout('order-rec-1')).payment?.refunded).toBe(387_200);
    });

    test('refund: refused after an attempt that was never answered, a person is told to look before paying', async () => {
      const s = studio({}, kind);
      await lostSlot(s);
      const paused = pause(s.payments, 'refund', 'answer');
      void s.notify('order-rec-1');
      await paused.reached;

      s.clock.now += WORK_CLAIM_MS;
      const swept = await sweep(s.deps);
      expect(names(swept.effects)).toEqual(['studio-alert:refund-failed']);
      expect(alertText(swept.effects)).toContain('may already have returned the money');
      expect(await s.checkout('order-rec-1')).toMatchObject({ order: { state: 'awaiting-payment' }, refund: { state: 'manual', attempts: 2, uncertain: true } });
      expect((await sweep(s.deps)).effects).toEqual([]);
    });

    test('refund: refused after a transport error, the same; refused outright, it is to be made by hand', async () => {
      const s = studio({}, kind);
      await lostSlot(s);
      const refund = s.payments.refund.bind(s.payments);
      s.payments.refund = async (request) => {
        s.payments.refund = refund;
        await refund(request);
        throw new PaymentError('transport', 'the connection was closed');
      };
      expect(names((await s.notify('order-rec-1')).effects)).toEqual(['slot-lost', 'studio-alert:slot-lost']);
      expect(alertText((await sweep(s.deps)).effects)).toContain('may already have returned the money');

      const other = studio({}, kind);
      await lostSlot(other);
      other.payments.failNext(new PaymentError('rejected', 'refunds are switched off'));
      const detail = alertText((await other.notify('order-rec-1')).effects);
      expect(detail).toContain('It has to be made by hand.');
      expect(detail).not.toContain('already');
    });

    test('refund: attempts that die count, and the last one leaves it to a person', async () => {
      const s = studio({ refundAttempts: 2 }, kind);
      await lostSlot(s);
      let asked = 0;
      s.payments.refund = () => {
        asked++;
        return new Promise(() => {});
      };
      void s.notify('order-rec-1');
      while (asked < 1) await Bun.sleep(0);
      s.clock.now += WORK_CLAIM_MS;
      void sweep(s.deps);
      while (asked < 2) await Bun.sleep(0);
      s.clock.now += WORK_CLAIM_MS;

      const swept = await sweep(s.deps);
      expect(asked).toBe(2);
      expect(alertText(swept.effects)).toContain('may already have returned the money');
      expect(swept.unsettled).toMatchObject([{ orderId: 'order-rec-1', what: 'refund', state: 'manual' }]);
      expect('workClaim' in (await s.checkout('order-rec-1'))).toBe(false);
    });
  });

  describe(`an error in the middle on the ${kind} store`, () => {
    test('sweep: one failing order is reported, and the others are worked off with their effects', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, recordingCart('order-rec-1'));
      await startCheckout(s.deps, recordingCart('order-rec-2', slot('14:00', '18:00')));
      await startCheckout(s.deps, tracksCart('order-mix-3'));
      s.payments.settle('fake-2', 'paid');
      s.payments.settle('fake-3', 'paid');
      s.invoicing.failNext('createInvoice', { kind: 'unavailable', message: 'down' });
      await s.notify('order-mix-3');
      s.clock.now += 11 * MINUTE;
      // Order 1 ran out unpaid, order 2 needs the calendar to take its late payment, order 3 waits for its invoice.
      const booking = s.deps.booking;
      s.deps.booking = async () => {
        throw new Error('the calendar is down');
      };

      const swept = await sweep(s.deps);
      expect(swept.failed).toEqual([{ orderId: 'order-rec-2', error: 'the calendar is down' }]);
      expect(swept).toMatchObject({ cancelled: ['order-rec-1'], unsettled: [], skipped: [] });
      expect(names(swept.effects)).toEqual(['payment-not-completed']);
      expect((await s.checkout('order-mix-3')).settlement?.done).toBe(true);

      s.deps.booking = booking;
      const later = await sweep(s.deps);
      expect(later.failed).toEqual([]);
      expect(names(later.effects)).toEqual(CONFIRMED);
    });

    test('notification: an error after the confirmation was stored still hands out its effects, and is sent again', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, tracksCart('order-mix-1'));
      const save = s.store.save.bind(s.store);
      s.store.save = async (checkout: Checkout) => {
        if (checkout.settlement?.done) throw new Error('the database is down');
        return save(checkout);
      };
      const result = await s.settle('order-mix-1', 'paid');
      expect(result).toMatchObject({ ok: false, error: 'failed', status: 500, detail: 'the database is down' });
      expect(names(result.effects)).toEqual(CONFIRMED);
      const [confirmation] = result.effects;
      if (confirmation?.type !== 'email' || confirmation.template !== 'order-confirmed') throw new Error('no confirmation');
      expect(await redeem(s.auth, confirmation.data.link.token, s.clock.now)).toMatchObject({ ok: true });

      s.store.save = save;
      expect(await s.notify('order-mix-1')).toMatchObject({ ok: true, outcome: 'duplicate', unfinished: false, effects: [] });
    });

    test('notification: a save that was stored and whose answer was lost keeps its effects', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, tracksCart('order-mix-1'));
      const save = s.store.save.bind(s.store);
      s.store.save = async (checkout: Checkout) => {
        const saved = await save(checkout);
        if (!checkout.settlement?.confirmed) return saved;
        s.store.save = save;
        throw new Error('the connection was closed');
      };
      const result = await s.settle('order-mix-1', 'paid');
      expect(result).toMatchObject({ ok: false, error: 'failed', status: 500 });
      expect(names(result.effects)).toEqual(CONFIRMED);
      expect(await s.notify('order-mix-1')).toMatchObject({ ok: true, unfinished: false, effects: [] });
    });
  });
}
