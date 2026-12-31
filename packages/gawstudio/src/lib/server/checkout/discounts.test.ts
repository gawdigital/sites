// The discounts on their way through the checkout: priced for the customer, counted with the order, given back when
// the payment does not arrive, and on the invoice as in the payment.
import { describe, expect, spyOn, test } from 'bun:test';

import { D1CheckoutStore } from '../db/checkout-store.ts';
import { DiscountRepository } from '../db/discounts.ts';
import type { DiscountDetails } from '../db/discounts.ts';
import { memoryD1 } from '../db/testing.ts';
import type { MemoryD1 } from '../db/testing.ts';
import { catalogueOf, EXAMPLE_TECHNICIANS, priceListOf, STUDIO_RULES, transition } from '../orders/index.ts';
import type { Discount, PricedTechnician } from '../orders/index.ts';
import { PaymentError } from '../payments/index.ts';
import { handlePaymentNotification } from './notify.ts';
import { startCheckout } from './start.ts';
import { DiscountSpent, MemoryCheckoutStore } from './store.ts';
import type { CheckoutStore } from './store.ts';
import { sweep } from './sweep.ts';
import { HOUR, NOW, recordingCart, STORES, studio, tracksCart } from './testing.ts';
import type { Studio, StoreKind } from './testing.ts';
import type { Checkout, CheckoutRequest, StartResult } from './types.ts';

const terms = (over: Partial<DiscountDetails> = {}): DiscountDetails => ({
  names: { en: 'Sale', de: 'Aktion', cs: 'Sleva' },
  value: { kind: 'percent', rateBp: 2000 },
  application: 'automatic',
  audience: 'everyone',
  validFrom: 0,
  services: ['mix', 'mastering', 'recording'],
  requires: [],
  firstOrder: false,
  stackable: false,
  customers: [],
  ...over,
});

interface Shop extends Studio {
  /** Adds a discount to the catalogue, and to the database where there is one. */
  offer(details: DiscountDetails): Promise<string>;
  /** Deletes one that no order has, there and there; a catalogue read before still has it. */
  withdraw(id: string): Promise<void>;
}

async function shop(kind: StoreKind): Promise<Shop> {
  const s = studio({}, kind);
  const db: MemoryD1 = memoryD1();
  const repository = new DiscountRepository(db, () => NOW - HOUR);
  const memory = new MemoryCheckoutStore();
  const store: CheckoutStore = kind === 'd1' ? new D1CheckoutStore(db) : memory;
  s.deps.store = store;
  return {
    ...s,
    store,
    checkout: async (id) => (await store.get(id))!,
    async offer({ customers, code, ...details }) {
      const added = await repository.add({ ...details, customers, ...(code ? { code } : {}) });
      if (!added.ok) throw new Error(JSON.stringify(added.problems));
      const discount: Discount = { ...details, id: added.id, active: true };
      s.deps.catalogue = { ...s.deps.catalogue, discounts: [...s.deps.catalogue.discounts, discount] };
      if (details.audience === 'customers') memory.invited.set(added.id, customers);
      return added.id;
    },
    async withdraw(id) {
      const { revision } = (await repository.all()).find((each) => each.id === id)!;
      expect(await repository.remove(id, revision)).toEqual({ ok: true });
      s.deps.catalogue = { ...s.deps.catalogue, discounts: s.deps.catalogue.discounts.filter((each) => each.id !== id) };
    },
  };
}

const from = (email: string, request: CheckoutRequest): CheckoutRequest => ({ ...request, customer: { ...request.customer, email } });
const settle = async (s: Shop, orderId: string, status: 'paid' | 'cancelled') => {
  s.payments.settle((await s.checkout(orderId)).payment!.paymentId, status);
  return handlePaymentNotification(s.deps, s.payments.notification((await s.checkout(orderId)).payment!.paymentId));
};
const discountsOf = async (s: Shop, orderId: string) => (await s.checkout(orderId)).quote.lines.filter((line) => line.type === 'discount').map((line) => [line.code, line.amount]);

for (const kind of STORES) {
  describe(`on the ${kind} store`, () => {
    test('the quantity discount is in the payment and on the invoice', async () => {
      const s = await shop(kind);
      expect((await startCheckout(s.deps, tracksCart('order-mix-1', 'mix', 5))).ok).toBe(true);
      expect(await discountsOf(s, 'order-mix-1')).toEqual([['quantity-5', -5_000]]);
      expect((await s.checkout('order-mix-1')).payment).toMatchObject({ amount: { amount: 114_950, currency: 'EUR' } });
      await settle(s, 'order-mix-1', 'paid');
      expect((await s.checkout('order-mix-1')).settlement).toMatchObject({ done: true });
      expect(await s.invoicing.getInvoice((await s.checkout('order-mix-1')).settlement!.invoiceId!)).toMatchObject({ value: { total: { amount: 114_950, currency: 'EUR' }, paid: true } });
    });

    test('the offer applies to a first order once it is taken, and to that one only', async () => {
      const s = await shop(kind);
      const cart = (id: string, unlocked: string[] = []): CheckoutRequest => ({ ...tracksCart(id), unlocked });
      await startCheckout(s.deps, from('other@example.com', cart('order-mix-0')));
      expect(await discountsOf(s, 'order-mix-0')).toEqual([]);
      expect((await startCheckout(s.deps, cart('order-mix-1', ['first-order']))).ok).toBe(true);
      expect(await discountsOf(s, 'order-mix-1')).toEqual([['first-order', -4_000]]);
      // The first is not paid yet and may still be: the second is no first order.
      expect((await startCheckout(s.deps, cart('order-mix-2', ['first-order']))).ok).toBe(true);
      expect(await discountsOf(s, 'order-mix-2')).toEqual([]);
    });

    test('a discount that is not this customer’s is told before the order is placed', async () => {
      const s = await shop(kind);
      await startCheckout(s.deps, tracksCart('order-mix-1'));
      // The page showed 10 % off; the address says it is no first order.
      const shown: CheckoutRequest = { ...tracksCart('order-mix-2'), unlocked: ['first-order'], expectedTotal: 43_560 };
      expect(await startCheckout(s.deps, shown)).toMatchObject({ ok: false, error: 'price-changed', quote: { total: 48_400 } });
      expect(await s.store.get('order-mix-2')).toBeUndefined();
      expect((await startCheckout(s.deps, { ...shown, expectedTotal: 48_400 })).ok).toBe(true);
      // A lower price than shown is nothing to ask about.
      expect((await startCheckout(s.deps, { ...tracksCart('order-mix-3'), expectedTotal: 99_999 })).ok).toBe(true);
    });

    test('a discount for chosen customers is theirs by address', async () => {
      const s = await shop(kind);
      const id = await s.offer(terms({ audience: 'customers', customers: ['name@example.com'] }));
      await startCheckout(s.deps, from('Name@Example.com', tracksCart('order-mix-1')));
      expect(await discountsOf(s, 'order-mix-1')).toEqual([[id, -8_000]]);
      await startCheckout(s.deps, from('other@example.com', { ...tracksCart('order-mix-2'), unlocked: [id] }));
      expect(await discountsOf(s, 'order-mix-2')).toEqual([]);
    });

    test('the limits hold, and a payment that does not arrive gives the use back', async () => {
      const s = await shop(kind);
      const id = await s.offer(terms({ totalLimit: 2, customerLimit: 1 }));
      const used = async () => (await s.store.history('name@example.com')).uses[id];
      await startCheckout(s.deps, tracksCart('order-mix-1'));
      await startCheckout(s.deps, tracksCart('order-mix-2'));
      expect(await discountsOf(s, 'order-mix-2')).toEqual([]);
      await startCheckout(s.deps, from('b@example.com', tracksCart('order-mix-3')));
      await startCheckout(s.deps, from('c@example.com', tracksCart('order-mix-4')));
      expect(await discountsOf(s, 'order-mix-4')).toEqual([]);
      expect(await used()).toEqual({ customer: 1, total: 2 });

      // The notification says the customer gave up.
      await settle(s, 'order-mix-1', 'cancelled');
      expect((await s.checkout('order-mix-1')).order.state).toBe('cancelled');
      expect(await used()).toEqual({ customer: 0, total: 1 });
      await startCheckout(s.deps, tracksCart('order-mix-5'));
      expect(await discountsOf(s, 'order-mix-5')).toEqual([[id, -8_000]]);
      // A paid order keeps its use.
      await settle(s, 'order-mix-5', 'paid');
      expect(await used()).toEqual({ customer: 1, total: 2 });
    });

    test('so does the sweep that closes an order whose payment was never opened, and a person who cancels one', async () => {
      const s = await shop(kind);
      const id = await s.offer(terms({ totalLimit: 1 }));
      const used = async () => (await s.store.history('name@example.com')).uses[id]?.total ?? 0;
      s.payments.createPayment = async () => {
        throw new PaymentError('transport', 'down');
      };
      expect(await startCheckout(s.deps, recordingCart('order-rec-1'))).toMatchObject({ ok: false, error: 'payment-unavailable' });
      expect(await used()).toBe(1);
      s.clock.now += 24 * HOUR;
      expect((await sweep(s.deps)).cancelled).toEqual(['order-rec-1']);
      expect(await used()).toBe(0);

      await startCheckout(s.deps, tracksCart('order-mix-1'));
      expect(await used()).toBe(1);
      const checkout = await s.checkout('order-mix-1');
      const cancelled = transition(checkout.order, 'cancelled', new Date(s.clock.now));
      await s.store.save({ ...checkout, order: cancelled.ok ? cancelled.order : checkout.order });
      expect(await used()).toBe(0);
    });

    test('of two orders at once for the last use, one gets it and the other is told its price', async () => {
      const s = await shop(kind);
      const id = await s.offer(terms({ totalLimit: 1 }));
      const results = await Promise.all(['a', 'b', 'c'].map((who, i) => startCheckout(s.deps, from(`${who}@example.com`, { ...tracksCart(`order-mix-${i}`), expectedTotal: 38_720 }))));
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      for (const result of results.filter((each) => !each.ok)) expect(result).toMatchObject({ error: 'price-changed', quote: { total: 48_400 } });
      expect((await s.store.history('a@example.com')).uses[id]!.total).toBe(1);
      const stored = await Promise.all([0, 1, 2].map((i) => s.store.get(`order-mix-${i}`)));
      expect(stored.filter(Boolean)).toHaveLength(1);
    });

    test('two first orders of one customer at once are not both the first', async () => {
      const s = await shop(kind);
      const results = await Promise.all([1, 2].map((i) => startCheckout(s.deps, { ...tracksCart(`order-mix-${i}`), unlocked: ['first-order'], expectedTotal: 43_560 })));
      expect(results.map((result) => result.ok).sort()).toEqual([false, true]);
    });

    test('the same form sent twice at once gets the order it has placed, never a new price for it', async () => {
      const cart: CheckoutRequest = { ...tracksCart('order-mix-1'), unlocked: ['first-order'], expectedTotal: 43_560 };
      // The other one is through just after this one found no order: before the price is made, or in place of the insert.
      for (const at of ['history', 'insert'] as const) {
        const s = await shop(kind);
        const { store } = s.deps;
        let first: StartResult | undefined;
        const between = async () => void (first ??= await startCheckout({ ...s.deps, store }, cart));
        const slow = Object.assign(Object.create(store) as CheckoutStore, {
          history: async (email: string) => (at === 'history' && (await between()), store.history(email)),
          insert: async (...given: Parameters<CheckoutStore['insert']>) => {
            if (at === 'history') return store.insert(...given);
            await between();
            throw new DiscountSpent();
          },
          get: (id: string) => store.get(id),
          save: (checkout: Checkout) => store.save(checkout),
        });
        const second = await startCheckout({ ...s.deps, store: slow }, cart);
        expect(first).toMatchObject({ ok: true, resumed: false });
        expect(second).toEqual({ ...first!, resumed: true } as StartResult);
        // A changed cart is still another one.
        expect(await startCheckout(s.deps, { ...cart, unlocked: [] })).toEqual({ ok: false, error: 'order-exists' });
      }
    });

    test('and while the payment of that order is being opened, is told to wait', async () => {
      const s = await shop(kind);
      const cart: CheckoutRequest = { ...tracksCart('order-mix-1'), unlocked: ['first-order'], expectedTotal: 43_560 };
      const open = s.payments.createPayment.bind(s.payments);
      let second: StartResult | undefined;
      s.payments.createPayment = async (input) => {
        let asked = 0;
        // It read the order before it was stored, and the customer's orders after.
        const early = Object.assign(Object.create(s.store) as CheckoutStore, { get: async (id: string) => (asked++ === 0 ? undefined : s.store.get(id)), history: (email: string) => s.store.history(email) });
        second = await startCheckout({ ...s.deps, store: early }, cart);
        return open(input);
      };
      expect(await startCheckout(s.deps, cart)).toMatchObject({ ok: true });
      expect(second).toEqual({ ok: false, error: 'busy' });
    });

    test('the store refuses a use past its limit by itself, and stores nothing of the order', async () => {
      const s = await shop(kind);
      const id = await s.offer(terms({ totalLimit: 1 }));
      await startCheckout(s.deps, tracksCart('order-mix-1'));
      const copy = { ...(await s.checkout('order-mix-1')), version: 1 };
      const second = { ...copy, order: { ...copy.order, id: 'order-mix-2' } };
      const claims = [{ id, firstOrder: false, totalLimit: 1 }];
      await expect(s.store.insert(second, claims)).rejects.toBeInstanceOf(DiscountSpent);
      expect(await s.store.get('order-mix-2')).toBeUndefined();
      // The same id again is still "taken", whatever its discounts.
      expect(await s.store.insert(copy, claims)).toBe(false);
      expect(await s.store.insert(second, [])).toBe(true);
    });

    test('each of the other limits holds by itself: the uses of one customer, and a first order', async () => {
      const s = await shop(kind);
      const id = await s.offer(terms());
      await startCheckout(s.deps, tracksCart('order-mix-1'));
      const copy = { ...(await s.checkout('order-mix-1')), version: 1 };
      const next = (orderId: string, email = copy.customer.email) => ({ ...copy, customer: { ...copy.customer, email }, order: { ...copy.order, id: orderId } });
      const once = [{ id, firstOrder: false, customerLimit: 1 }];
      const first = [{ id: 'first-order', firstOrder: true }];
      for (const claims of [once, first]) {
        await expect(s.store.insert(next('order-mix-2'), claims)).rejects.toBeInstanceOf(DiscountSpent);
        expect(await s.store.get('order-mix-2')).toBeUndefined();
      }
      // Another customer has neither a use nor an order.
      expect(await s.store.insert(next('order-mix-3', 'b@example.com'), once)).toBe(true);
      expect(await s.store.insert(next('order-mix-4', 'c@example.com'), first)).toBe(true);
      // The second use is within a limit of two, and of two uses the first customer has made one.
      expect(await s.store.insert(next('order-mix-5'), [{ id, firstOrder: false, customerLimit: 2 }])).toBe(true);
    });

    test('the discounts taken are part of the cart, in whatever order and however often they are listed', async () => {
      const s = await shop(kind);
      const cart = (unlocked?: string[]): CheckoutRequest => ({ ...tracksCart('order-mix-1'), ...(unlocked ? { unlocked } : {}) });
      expect(await startCheckout(s.deps, cart(['first-order', 'another']))).toMatchObject({ ok: true, resumed: false });
      expect(await startCheckout(s.deps, cart(['another', 'first-order', 'another']))).toMatchObject({ ok: true, resumed: true });
      for (const other of [undefined, [], ['first-order'], ['another'], ['first-order', 'another', 'third']]) expect(await startCheckout(s.deps, cart(other))).toEqual({ ok: false, error: 'order-exists' });
      // None is none, whether it is said or not.
      expect(await startCheckout(s.deps, tracksCart('order-mix-2'))).toMatchObject({ ok: true, resumed: false });
      expect(await startCheckout(s.deps, { ...tracksCart('order-mix-2'), unlocked: [] })).toMatchObject({ ok: true, resumed: true });
    });

    test('a price set with VAT is the same on the page, in the payment and on the invoice', async () => {
      const s = await shop(kind);
      await s.offer(terms({ value: { kind: 'percent', rateBp: 1337 } }));
      const [libor] = EXAMPLE_TECHNICIANS as [PricedTechnician];
      s.deps.catalogue = catalogueOf(STUDIO_RULES, [{ ...libor, prices: { mix: { EUR: 9_999 } }, withVat: { mix: ['EUR'] } }], s.deps.catalogue.discounts);
      const { total } = priceListOf(s.deps.catalogue, 'mix', 'EUR', { now: NOW }).rows['libor']![6]!;
      const create = spyOn(s.invoicing, 'createInvoice');
      expect(await startCheckout(s.deps, { ...tracksCart('order-mix-1', 'mix', 7), expectedTotal: total })).toMatchObject({ ok: true });
      await settle(s, 'order-mix-1', 'paid');
      const { payment, settlement } = await s.checkout('order-mix-1');
      expect(settlement).toMatchObject({ done: true });
      expect(payment!.amount).toEqual({ amount: total, currency: 'EUR' });
      expect(create.mock.calls.map(([input]) => input.priceMode)).toEqual(['gross']);
      expect(await s.invoicing.getInvoice(settlement!.invoiceId!)).toMatchObject({ value: { total: { amount: total, currency: 'EUR' }, paid: true } });
      // One without VAT is invoiced as one.
      s.deps.catalogue = catalogueOf(STUDIO_RULES, [libor], []);
      await startCheckout(s.deps, tracksCart('order-mix-2'));
      await settle(s, 'order-mix-2', 'paid');
      expect(create.mock.lastCall![0].priceMode).toBe('net');
    });

    test('the price is the order’s for good: a form sent again pays the same after the discount ended', async () => {
      const s = await shop(kind);
      const id = await s.offer(terms({ validTo: NOW + HOUR }));
      const cart = { ...tracksCart('order-mix-1'), unlocked: [id] };
      const first = await startCheckout(s.deps, cart);
      s.clock.now = NOW + HOUR;
      expect(await startCheckout(s.deps, cart)).toMatchObject({ ok: true, resumed: true, redirectUrl: first.ok ? first.redirectUrl : '' });
      expect((await s.checkout('order-mix-1')).quote.total).toBe(38_720);
      // The clock is the server's: a new order does not get it any more.
      await startCheckout(s.deps, { ...tracksCart('order-mix-2'), unlocked: [id] });
      expect(await discountsOf(s, 'order-mix-2')).toEqual([]);
      // Other discounts are another cart.
      expect(await startCheckout(s.deps, tracksCart('order-mix-1'))).toEqual({ ok: false, error: 'order-exists' });
    });
  });
}

test('a discount deleted while its order is being placed is told as a new price', async () => {
  const s = await shop('d1');
  const id = await s.offer(terms());
  // The price was made from a catalogue that had it.
  const read = s.deps.catalogue;
  await s.withdraw(id);
  const deps = { ...s.deps, catalogue: read };
  const cart: CheckoutRequest = { ...tracksCart('order-mix-1'), expectedTotal: 38_720 };
  expect(await startCheckout(deps, cart)).toMatchObject({ ok: false, error: 'price-changed', quote: { total: 48_400 } });
  expect(await s.store.get('order-mix-1')).toBeUndefined();
  expect(await startCheckout({ ...s.deps }, { ...cart, expectedTotal: 48_400 })).toMatchObject({ ok: true });
});

test('what a request says of its discounts is checked', async () => {
  const s = studio();
  const problems = async (over: object) => {
    const result = await startCheckout(s.deps, { ...tracksCart('order-mix-1'), ...over });
    return !result.ok && result.error === 'invalid' ? result.problems : [];
  };
  for (const unlocked of ['first-order', [1], Array.from({ length: 11 }, () => 'x')]) expect(await problems({ unlocked })).toEqual([{ code: 'invalid-discounts', path: 'unlocked' }]);
  for (const expectedTotal of [-1, 1.5, '100']) expect(await problems({ expectedTotal })).toEqual([{ code: 'invalid-total', path: 'expectedTotal' }]);
});
