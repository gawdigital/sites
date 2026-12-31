// How a checkout ends when something went missing on the way: money for an order that was closed before, a
// notification that never came, a payment that was never opened, a customer who came back at the last moment.
import { describe, expect, test } from 'bun:test';

import { hold } from '../booking/index.ts';
import { transition } from '../orders/index.ts';
import type { OrderState } from '../orders/index.ts';
import { PaymentError } from '../payments/index.ts';
import { startCheckout } from './start.ts';
import { isOpen, isUnfinished } from './store.ts';
import { ASKS_PER_RUN, sweep, UNOPENED_MS } from './sweep.ts';
import { HOUR, MINUTE, MORNING, names, recordingCart, STORES, studio, tracksCart } from './testing.ts';
import type { Studio } from './testing.ts';
import type { Effect } from './types.ts';

const DAY = 24 * HOUR;

/** A person moves the order on, past the checkout. */
async function byHand(s: Studio, orderId: string, to: OrderState): Promise<void> {
  const checkout = await s.checkout(orderId);
  const moved = transition(checkout.order, to, new Date(s.clock.now));
  if (!moved.ok) throw new Error(`not ${to}`);
  expect(await s.store.save({ ...checkout, order: moved.order })).toBeDefined();
}

/** Counts the questions to the provider about a payment, by its id; `down` makes them fail. */
function questions(s: Studio) {
  const asked: string[] = [];
  const cancelled: string[] = [];
  const state: { down?: PaymentError } = {};
  const { payments } = s;
  const [getPayment, cancel] = [payments.getPayment.bind(payments), payments.cancel.bind(payments)];
  payments.getPayment = async (id) => {
    asked.push(id);
    if (state.down) throw state.down;
    return getPayment(id);
  };
  payments.cancel = async (id) => {
    cancelled.push(id);
    if (state.down) throw state.down;
    return cancel(id);
  };
  return { asked, cancelled, state };
}

const alertOf = (effects: readonly Effect[]) => effects.flatMap((effect) => (effect.type === 'email' && effect.template === 'studio-alert' ? [effect] : []));

/** Nothing went out to the customer or the books, however often the provider and the clock ask again. */
async function staysQuiet(s: Studio, orderId: string): Promise<void> {
  const before = await s.checkout(orderId);
  for (let i = 0; i < 2; i++) {
    expect(await s.notify(orderId)).toMatchObject({ ok: true, outcome: 'duplicate', unfinished: false, effects: [] });
    s.clock.now += DAY;
    expect(await sweep(s.deps)).toMatchObject({ cancelled: [], unsettled: [], skipped: [], failed: [], effects: [] });
  }
  expect(await s.checkout(orderId)).toEqual(before);
}

for (const kind of STORES) {
  describe(`money for an order that was closed before, on the ${kind} store`, () => {
    for (const [what, cart, lost] of [
      ['tracks', tracksCart('order-one-1'), false],
      ['a recording', recordingCart('order-one-1'), false],
      ['a recording whose slot is lost too', recordingCart('order-one-1'), true],
    ] as const) {
      test(`${what}: the payment is recorded, one alert is raised, and nothing else happens`, async () => {
        const s = studio({}, kind);
        await startCheckout(s.deps, cart);
        await byHand(s, 'order-one-1', 'cancelled');
        if (lost) s.calendar.push({ start: MORNING.start, end: MORNING.end, kind: 'calendar' });

        const result = await s.settle('order-one-1', 'paid');
        expect(result).toMatchObject({ ok: true, outcome: 'applied', state: 'cancelled', unfinished: false });
        expect(names(result.effects)).toEqual(['studio-alert:closed-order-paid']);
        expect(alertOf(result.effects)[0]!.data.detail).toContain('fake-1');
        const checkout = await s.checkout('order-one-1');
        expect(checkout).toMatchObject({ order: { state: 'cancelled' }, payment: { status: 'paid' } });
        for (const part of ['settlement', 'refund', 'session']) expect(part in checkout).toBe(false);
        expect(s.invoicing.calls).toEqual([]);
        expect(s.payments.refunds).toEqual([]);
        expect(await s.booking()).toMatchObject({ holds: [], sessions: [] });
        await staysQuiet(s, 'order-one-1');
      });
    }

    test('closed after the slot was booked and before the order was paid: the slot is given back', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, recordingCart('order-one-1'));
      const save = s.store.save.bind(s.store);
      s.store.save = async (checkout) => {
        if (!checkout.session) return save(checkout);
        s.store.save = save;
        await byHand(s, 'order-one-1', 'cancelled');
        return save(checkout);
      };
      expect(await s.settle('order-one-1', 'paid')).toMatchObject({ ok: false, error: 'busy', effects: [] });
      expect((await s.booking()).sessions).toHaveLength(1);

      expect(names((await sweep(s.deps)).effects)).toEqual(['studio-alert:closed-order-paid']);
      expect((await s.booking()).sessions).toEqual([]);
      expect(s.invoicing.calls).toEqual([]);
      await staysQuiet(s, 'order-one-1');
    });

    test('closed while the refund of its lost slot waits: the refund goes through, and nothing throws', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, recordingCart('order-one-1'));
      s.calendar.push({ start: MORNING.start, end: MORNING.end, kind: 'calendar' });
      s.payments.failNext();
      await s.settle('order-one-1', 'paid');
      await byHand(s, 'order-one-1', 'cancelled');

      expect(await sweep(s.deps)).toMatchObject({ failed: [], unsettled: [], effects: [] });
      expect(await s.checkout('order-one-1')).toMatchObject({ order: { state: 'cancelled' }, refund: { state: 'done' }, payment: { refunded: 387_200 } });
      expect(s.payments.refunds).toHaveLength(1);
      await staysQuiet(s, 'order-one-1');
    });
  });

  describe(`a notification that never came, on the ${kind} store`, () => {
    test('tracks that were paid: the sweep asks, and settles the order', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, tracksCart('order-one-1'));
      s.payments.settle('fake-1', 'paid');
      s.clock.now += 15 * MINUTE;
      expect(names((await sweep(s.deps)).effects)).toEqual(['order-confirmed', 'studio-new-order', 'order-paid']);
      expect(await s.checkout('order-one-1')).toMatchObject({ order: { state: 'awaiting-files' }, settlement: { done: true } });
    });

    test('tracks whose payment expired: the order is cancelled and the customer told', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, tracksCart('order-one-1'));
      s.payments.settle('fake-1', 'cancelled');
      s.clock.now += 15 * MINUTE;
      const swept = await sweep(s.deps);
      expect(swept.cancelled).toEqual(['order-one-1']);
      expect(names(swept.effects)).toEqual(['payment-not-completed']);
      expect(isUnfinished(await s.checkout('order-one-1'))).toBe(false);
    });

    test('an order cancelled by hand: its payment is closed at the provider, and the checkout is over', async () => {
      for (const lost of [false, true]) {
        const s = studio({}, kind);
        await startCheckout(s.deps, tracksCart('order-one-1'));
        await byHand(s, 'order-one-1', 'cancelled');
        // The provider closed it itself and the notification was lost, or it is still open there.
        if (lost) s.payments.settle('fake-1', 'cancelled');
        expect(isOpen(await s.checkout('order-one-1'))).toBe(true);
        expect(await sweep(s.deps)).toMatchObject({ failed: [], cancelled: [], effects: [] });
        expect(s.payments.payments.get('fake-1')?.status).toBe('cancelled');
        expect(isUnfinished(await s.checkout('order-one-1'))).toBe(false);
      }
    });

    test('a payment that stays open is asked about ever more rarely, and at least once a day', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, tracksCart('order-one-1'));
      const { asked, cancelled } = questions(s);
      const at: number[] = [];
      const started = s.clock.now;
      for (; s.clock.now <= started + 5 * DAY; s.clock.now += 5 * MINUTE) {
        const before = asked.length;
        expect((await sweep(s.deps)).effects).toEqual([]);
        if (asked.length > before) at.push((s.clock.now - started) / MINUTE);
      }
      expect(at).toEqual([15, 30, 60, 120, 240, 480, 960, 1920, 3360, 4800, 6240]);
      expect(cancelled).toEqual([]);
    });

    test('a pass asks about a bounded number of payments, and the next one about the others', async () => {
      const s = studio({}, kind);
      for (let i = 0; i < ASKS_PER_RUN + 5; i++) await startCheckout(s.deps, tracksCart(`order-many-${i}`));
      const { asked } = questions(s);
      s.clock.now += HOUR;
      await sweep(s.deps);
      expect(asked).toHaveLength(ASKS_PER_RUN);
      await sweep(s.deps);
      await sweep(s.deps);
      expect(asked).toHaveLength(ASKS_PER_RUN + 5);
      expect(new Set(asked).size).toBe(ASKS_PER_RUN + 5);
    });

    test('a provider that is down is asked again by the next pass; one that refuses is reported, and later', async () => {
      const s = studio({}, kind);
      await startCheckout(s.deps, tracksCart('order-one-1'));
      const { asked, state } = questions(s);
      s.clock.now += HOUR;
      state.down = new PaymentError('transport', 'unreachable');
      await sweep(s.deps);
      expect((await sweep(s.deps)).failed).toEqual([]);
      expect(asked).toHaveLength(2);

      state.down = new PaymentError('rejected', 'unknown payment');
      expect((await sweep(s.deps)).failed).toEqual([{ orderId: 'order-one-1', error: 'unknown payment' }]);
      expect((await sweep(s.deps)).failed).toEqual([]);
      expect(asked).toHaveLength(3);
    });

    test('tracks whose payment was never opened are cancelled after a day, unless the customer is back', async () => {
      const s = studio({}, kind);
      s.payments.failNext();
      expect(await startCheckout(s.deps, tracksCart('order-one-1'))).toMatchObject({ ok: false, error: 'payment-unavailable' });
      s.clock.now += UNOPENED_MS - 1;
      expect((await sweep(s.deps)).cancelled).toEqual([]);
      s.clock.now += 1;
      const checkout = await s.checkout('order-one-1');
      const claimed = await s.store.save({ ...checkout, paymentClaim: { at: s.clock.now } });
      expect((await sweep(s.deps)).cancelled).toEqual([]);
      const { paymentClaim: _, ...idle } = claimed!;
      await s.store.save(idle);
      expect(await sweep(s.deps)).toMatchObject({ cancelled: ['order-one-1'], effects: [] });
      expect(isUnfinished(await s.checkout('order-one-1'))).toBe(false);
    });
  });

  describe(`a customer who comes back at the last moment, on the ${kind} store`, () => {
    test('a sweep with a stale list leaves the hold the customer has just taken again', async () => {
      const s = studio({}, kind);
      s.payments.failNext();
      await startCheckout(s.deps, recordingCart('order-one-1'));
      s.clock.now += 11 * MINUTE;
      const unfinished = s.store.unfinished.bind(s.store);
      s.store.unfinished = async () => {
        const list = await unfinished();
        expect(await startCheckout(s.deps, recordingCart('order-one-1'))).toMatchObject({ ok: true });
        return list;
      };
      expect(await sweep(s.deps)).toMatchObject({ skipped: ['order-one-1'], cancelled: [], effects: [] });
      expect((await s.booking()).holds.map((held) => held.id)).toEqual(['order-one-1']);

      // Nobody else gets the slot, and the payment is honoured.
      const rival = { id: 'order-two-2', start: MORNING.start, end: MORNING.end, technicianId: null };
      expect(hold(await s.booking(), rival, await s.deps.booking(), s.clock.now).ok).toBe(false);
      expect(names((await s.settle('order-one-1', 'paid')).effects)).toContain('order-confirmed');
    });
  });
}
