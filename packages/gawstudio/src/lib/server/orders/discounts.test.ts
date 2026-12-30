import { describe, expect, test } from 'bun:test';

import { appliesIn } from '../../discount-currencies.ts';
import { catalogueOf } from './catalogue.ts';
import type { Catalogue, PricedTechnician } from './catalogue.ts';
import { asSold, currentOffer, isOpenTo, LEAST_TO_PAY, soldIn, tierRate } from './discounts.ts';
import type { Buyer, Discount } from './discounts.ts';
import { EXAMPLE_CATALOGUE, EXAMPLE_DISCOUNTS, EXAMPLE_RECORDING } from './example.ts';
import { documentTotals } from './money.ts';
import { priceListOf } from './price-list.ts';
import { quote } from './quote.ts';
import type { Quote, QuoteRequest, TrackRequest } from './quote.ts';
import { STUDIO_RULES } from './rules.ts';

const NOW = Date.UTC(2026, 4, 20, 8);
const HOUR = 3_600_000;
const [QUANTITY, FIRST] = EXAMPLE_DISCOUNTS as [Discount, Discount];

/** A percentage off everything, automatic and for everyone, unless told otherwise. */
const discount = (over: Partial<Discount> = {}): Discount => ({
  id: 'd',
  names: { en: 'Sale', de: 'Aktion', cs: 'Sleva' },
  value: { kind: 'percent', rateBp: 2000 },
  application: 'automatic',
  audience: 'everyone',
  validFrom: 0,
  services: ['mix', 'mastering', 'ai-mix', 'ai-mastering', 'recording'],
  requires: [],
  firstOrder: false,
  stackable: false,
  active: true,
  ...over,
});

/** One technician with round prices in both currencies. */
const DANA: PricedTechnician = { id: 'dana', name: 'Dana', weeklyCapacity: 6000, prices: { mix: { CZK: 100_000, EUR: 10_000 }, mastering: { CZK: 50_000, EUR: 4_000 } } };
const withDiscounts = (...discounts: Discount[]): Catalogue => ({
  ...catalogueOf(STUDIO_RULES, [DANA], discounts, EXAMPLE_RECORDING),
  addOns: [{ id: 'post', name: 'Post-production', kinds: ['mix'], prices: { CZK: 20_000, EUR: 2_000 }, load: 500 }],
});
const tracks = (n: number, service = 'mix', addOns: TrackRequest['addOns'] = []): TrackRequest => ({ service, technician: 'dana', tracks: n, addOns });

function priced(discounts: Discount[], request: Partial<QuoteRequest>, buyer: Partial<Buyer> = {}): Quote {
  const result = quote(withDiscounts(...discounts), { currency: 'CZK', ...request }, { now: NOW, ...buyer });
  if (!result.ok) throw new Error(`Not priced: ${JSON.stringify(result.errors)}`);
  return result.quote;
}
const off = (q: Quote) => q.lines.filter((line) => line.type === 'discount').map((line) => [line.code, line.amount]);

describe('what applies together', () => {
  const five = discount({ ...QUANTITY });
  const twenty = discount({ id: 'twenty', stackable: true });

  test('the quantity discount goes first, the other from what it left: 5 % and 20 % are 24 %', () => {
    // In whichever order they are listed.
    for (const list of [[five, twenty], [twenty, five]]) {
      const q = priced(list, { tracks: [tracks(5)] });
      expect(off(q)).toEqual([['quantity-5', -25_000], ['twenty', -95_000]]);
      expect(q.subtotal).toBe(500_000 * 0.76);
      expect(q.total).toBe(459_800);
    }
  });

  test('of those that do not stack only one applies, the one that takes the most', () => {
    const q = priced([discount({ id: 'ten', value: { kind: 'percent', rateBp: 1000 } }), discount({ id: 'fifteen', value: { kind: 'percent', rateBp: 1500 } })], { tracks: [tracks(1)] });
    expect(off(q)).toEqual([['fifteen', -15_000]]);
  });

  test('the quantity discount also goes with one that does not stack', () => {
    for (const other of [discount({ id: 'alone' }), discount({ id: 'fixed', value: { kind: 'amount', amounts: { CZK: 20_000 } } })]) {
      expect(off(priced([other, five], { tracks: [tracks(5)] })).map(([id]) => id)).toEqual(['quantity-5', other.id]);
    }
    expect(priced([five, discount({ id: 'alone' })], { tracks: [tracks(5)] }).subtotal).toBe(500_000 * 0.76);
    // Unless the quantity discount itself is set not to.
    expect(off(priced([{ ...five, stackable: false }, discount({ id: 'alone' })], { tracks: [tracks(5)] })).map(([id]) => id)).toEqual(['alone']);
  });

  test('beside the quantity discount one alone or all that stack, whichever comes to less', () => {
    const ten = discount({ id: 'ten', stackable: true, value: { kind: 'percent', rateBp: 1000 } });
    const alone = (rateBp: number) => discount({ id: 'alone', value: { kind: 'percent', rateBp } });
    const ids = (rateBp: number) => off(priced([five, twenty, ten, alone(rateBp)], { tracks: [tracks(5)] })).map(([id]) => id);
    // 20 % and 10 % make 28 %.
    expect(ids(2700)).toEqual(['quantity-5', 'twenty', 'ten']);
    expect(ids(2900)).toEqual(['quantity-5', 'alone']);
  });

  test('at the same total the one that uses up less', () => {
    const ten = discount({ id: 'ten', stackable: true, value: { kind: 'percent', rateBp: 1000 } });
    const same = discount({ id: 'alone', value: { kind: 'percent', rateBp: 2800 } });
    expect(off(priced([twenty, ten, same], { tracks: [tracks(5)] })).map(([id]) => id)).toEqual(['alone']);
  });

  test('a fixed amount goes last, so all of it is off', () => {
    const fixed = discount({ id: 'fixed', value: { kind: 'amount', amounts: { CZK: 20_000 } }, stackable: true });
    const q = priced([fixed, twenty], { tracks: [tracks(1)] });
    // 1,210 Kč with VAT, less 20 %, less 200 Kč.
    expect(off(q)).toEqual([['twenty', -24_200], ['fixed', -20_000]]);
    expect(q.total).toBe(76_800);
  });

  test('a discount on some services counts from what one before it left on them', () => {
    const everything = discount({ id: 'all', stackable: true, value: { kind: 'percent', rateBp: 1000 } });
    const masters = discount({ id: 'masters', stackable: true, services: ['mastering'], value: { kind: 'percent', rateBp: 5000 } });
    const q = priced([everything, masters], { tracks: [tracks(1), tracks(1, 'mastering')] });
    expect(off(q)).toEqual([['all', -15_000], ['masters', -22_500]]);
  });
});

describe('what a discount takes from', () => {
  test('the services it names, a mix with the preparation being a mix, and never an add-on', () => {
    const mixes = discount({ services: ['mix'] });
    expect(off(priced([mixes], { tracks: [tracks(2, 'mix', [{ id: 'post' }]), tracks(1, 'mastering')] }))).toEqual([['d', -40_000]]);
    expect(off(priced([mixes], { tracks: [tracks(1, 'mastering')] }))).toEqual([]);
    const prepared = quote({ ...EXAMPLE_CATALOGUE, discounts: [mixes] }, { currency: 'EUR', tracks: [{ service: 'mix-preprocess', technician: 'libor', tracks: 1 }] }, { now: NOW });
    expect(prepared.ok && off(prepared.quote)).toEqual([['d', -8_000]]);
  });

  test('recording', () => {
    expect(priced([discount()], { recording: [{ type: 'block' }] })).toMatchObject({ subtotal: 256_000, total: 309_760 });
    expect(off(priced([discount({ services: ['mix'] })], { recording: [{ type: 'block' }] }))).toEqual([]);
  });

  test('something stays to pay, with VAT', () => {
    for (const currency of ['CZK', 'EUR'] as const) {
      const q = priced([discount({ value: { kind: 'percent', rateBp: 10_000 } })], { currency, tracks: [tracks(1)] });
      expect(q.total).toBe(LEAST_TO_PAY[currency]);
    }
    const fixed = priced([discount({ value: { kind: 'amount', amounts: { CZK: 99_999_900 } } })], { tracks: [tracks(1)] });
    expect(fixed).toMatchObject({ pricesIncludeVat: true, total: 100 });
    // Together they leave as much.
    const both = priced([discount({ id: 'a', stackable: true, value: { kind: 'percent', rateBp: 9900 } }), discount({ id: 'b', stackable: true, value: { kind: 'amount', amounts: { CZK: 5_000 } } })], { tracks: [tracks(1)] });
    expect(both.total).toBe(100);
  });
});

describe('the conditions on the order', () => {
  const applies = (over: Partial<Discount>, request: Partial<QuoteRequest>) => off(priced([discount(over)], request)).length > 0;

  test('the number of tracks counts over the order, of the discounted services', () => {
    const over: Partial<Discount> = { minTracks: 4, services: ['mix'] };
    expect(applies(over, { tracks: [tracks(3)] })).toBe(false);
    expect(applies(over, { tracks: [tracks(2), tracks(2)] })).toBe(true);
    expect(applies(over, { tracks: [tracks(3), tracks(5, 'mastering')] })).toBe(false);
  });

  test('the amount is with VAT, before discounts, in the order’s own currency', () => {
    const over: Partial<Discount> = { minAmount: { CZK: 242_000 } };
    expect(applies(over, { tracks: [tracks(1)] })).toBe(false);
    expect(applies(over, { tracks: [tracks(2)] })).toBe(true);
    expect(applies(over, { tracks: [tracks(1, 'mix', [{ id: 'post' }]), tracks(1, 'mastering')] })).toBe(false);
    expect(applies(over, { currency: 'EUR', tracks: [tracks(10)] })).toBe(false);
  });

  test('services required together', () => {
    const over: Partial<Discount> = { requires: ['mix', 'mastering'] };
    expect(applies(over, { tracks: [tracks(3)] })).toBe(false);
    expect(applies(over, { tracks: [tracks(3), tracks(3, 'mastering')] })).toBe(true);
  });

  test('a fixed amount in crowns is for orders in crowns only', () => {
    const over: Partial<Discount> = { value: { kind: 'amount', amounts: { CZK: 10_000 } } };
    expect(applies(over, { tracks: [tracks(1)] })).toBe(true);
    expect(applies(over, { currency: 'EUR', tracks: [tracks(1)] })).toBe(false);
  });
});

describe('whom a discount is open to', () => {
  const uses = (total: number, customer?: number) => ({ uses: { d: { total, ...(customer === undefined ? {} : { customer }) } } });

  test('only while it runs: from the first moment, up to the last and not at it', () => {
    const d = discount({ validFrom: NOW, validTo: NOW + HOUR });
    expect([NOW - 1, NOW, NOW + HOUR - 1, NOW + HOUR].map((now) => isOpenTo(d, { now }))).toEqual([false, true, true, false]);
    expect(isOpenTo(discount({ active: false }), { now: NOW })).toBe(false);
  });

  test('an offer and a code need taking', () => {
    for (const application of ['offer', 'code'] as const) {
      expect(isOpenTo(discount({ application }), { now: NOW })).toBe(false);
      expect(isOpenTo(discount({ application }), { now: NOW, unlocked: ['other'] })).toBe(false);
      expect(isOpenTo(discount({ application }), { now: NOW, unlocked: ['d'] })).toBe(true);
    }
  });

  test('up to the limits', () => {
    const d = discount({ customerLimit: 1, totalLimit: 3 });
    expect(isOpenTo(d, { now: NOW })).toBe(true);
    expect(isOpenTo(d, { now: NOW, history: uses(2, 0) })).toBe(true);
    expect(isOpenTo(d, { now: NOW, history: uses(2, 1) })).toBe(false);
    expect(isOpenTo(d, { now: NOW, history: uses(3, 0) })).toBe(false);
    expect(isOpenTo({ ...d, id: 'constructor' }, { now: NOW, history: uses(3, 0) })).toBe(true);
  });

  test('chosen customers and first orders, once the customer is known; before that only what the visitor took', () => {
    const chosen = discount({ audience: 'customers' });
    expect(isOpenTo(chosen, { now: NOW, history: { uses: {}, invited: ['d'] } })).toBe(true);
    expect(isOpenTo(chosen, { now: NOW, unlocked: ['d'], history: { uses: {}, invited: [] } })).toBe(false);
    expect(isOpenTo(chosen, { now: NOW })).toBe(false);
    expect(isOpenTo(chosen, { now: NOW, unlocked: ['d'] })).toBe(true);
    const first = discount({ firstOrder: true });
    expect(isOpenTo(first, { now: NOW, history: { uses: {}, ordered: false } })).toBe(true);
    expect(isOpenTo(first, { now: NOW, unlocked: ['d'], history: { uses: {}, ordered: true } })).toBe(false);
    expect(isOpenTo(first, { now: NOW })).toBe(false);
    expect(isOpenTo(first, { now: NOW, unlocked: ['d'] })).toBe(true);
  });
});

/** The example: mixes and masters in euros, recording in crowns. */
const SOLD = soldIn(EXAMPLE_CATALOGUE);

describe('the current offer', () => {
  const timed = discount({ id: 'spring', validFrom: NOW - HOUR, validTo: NOW + 2 * HOUR });

  test('is the standing one, until a campaign with an end runs', () => {
    expect(currentOffer(EXAMPLE_DISCOUNTS, SOLD, { now: NOW })?.id).toBe('first-order');
    expect(currentOffer([...EXAMPLE_DISCOUNTS, timed], SOLD, { now: NOW })?.id).toBe('spring');
    expect(currentOffer([...EXAMPLE_DISCOUNTS, timed], SOLD, { now: NOW + 2 * HOUR })?.id).toBe('first-order');
    expect(currentOffer([...EXAMPLE_DISCOUNTS, timed, { ...timed, id: 'sooner', application: 'offer', validTo: NOW + HOUR }], SOLD, { now: NOW })?.id).toBe('sooner');
  });

  test('is the standing one that started last, so that a new one replaces the old', () => {
    const newer = discount({ id: 'newer', application: 'offer', validFrom: NOW - HOUR });
    for (const discounts of [[...EXAMPLE_DISCOUNTS, newer], [newer, ...EXAMPLE_DISCOUNTS]]) expect(currentOffer(discounts, SOLD, { now: NOW })?.id).toBe('newer');
    expect(currentOffer([...EXAMPLE_DISCOUNTS, { ...newer, validFrom: NOW + HOUR }], SOLD, { now: NOW })?.id).toBe('first-order');
  });

  test('is never for the AI services alone, which have no page to go on to', () => {
    expect(currentOffer([...EXAMPLE_DISCOUNTS, { ...timed, services: ['ai-mix', 'ai-mastering'] }], SOLD, { now: NOW })?.id).toBe('first-order');
    expect(currentOffer([{ ...timed, services: ['ai-mix', 'mix'] }], SOLD, { now: NOW })?.id).toBe('spring');
  });

  test('is never one with a code, for chosen customers or used up, nor an automatic one without an end', () => {
    for (const over of [{ application: 'code' }, { audience: 'customers' }] as const) expect(currentOffer([{ ...timed, ...over }], SOLD, { now: NOW })).toBeUndefined();
    expect(currentOffer([{ ...timed, totalLimit: 1 }], SOLD, { now: NOW, history: { uses: { spring: { total: 1 } } } })).toBeUndefined();
    expect(currentOffer([QUANTITY], SOLD, { now: NOW })).toBeUndefined();
    expect(currentOffer([], SOLD, { now: NOW })).toBeUndefined();
  });
});

describe('a discount in a currency its services are not sold in', () => {
  const crowns: Partial<Discount> = { validTo: NOW + HOUR, value: { kind: 'amount', amounts: { CZK: 20_000 } } };

  test('is not on offer, nor on an order page, since nobody would get it', () => {
    for (const over of [crowns, { validTo: NOW + HOUR, minAmount: { CZK: 100_000 } }]) {
      const dead = discount({ ...over, services: ['mix', 'mastering'] });
      expect(currentOffer([...EXAMPLE_DISCOUNTS, dead], SOLD, { now: NOW })?.id).toBe('first-order');
      expect(priceListOf({ ...EXAMPLE_CATALOGUE, discounts: [dead] }, 'mix', 'EUR', { now: NOW }).discounts).toEqual([]);
      expect(priceListOf(withDiscounts(dead), 'mix', 'CZK', { now: NOW }).discounts).toHaveLength(1);
    }
  });

  test('is on offer for the recording, which is sold in crowns, and for nothing else', () => {
    const d = discount({ ...crowns, services: ['mix', 'recording'] });
    expect(currentOffer([d], SOLD, { now: NOW })?.id).toBe('d');
    expect(asSold(d, SOLD)?.services).toEqual(['recording']);
    expect(asSold(discount({ ...crowns, services: ['mix'] }), SOLD)).toBeUndefined();
    expect(asSold(FIRST, SOLD)).toEqual(FIRST);
  });

  test('goes by the prices there are: one price in crowns, and the same discount is on offer', () => {
    const d = discount({ ...crowns, services: ['mix'] });
    const catalogue = catalogueOf(STUDIO_RULES, [{ id: 'dana', name: 'Dana', weeklyCapacity: 1000, prices: { mix: { CZK: 100_000 } } }], [d]);
    expect(soldIn(catalogue)).toMatchObject({ mix: ['CZK'], mastering: [], recording: [] });
    // The booking page offers a block and a day; an hour's price alone sells nothing there.
    expect(soldIn(catalogueOf(STUDIO_RULES, [], [], { prices: { hour: { CZK: 80_000 } } })).recording).toEqual([]);
    expect(soldIn(catalogueOf(STUDIO_RULES, [], [], { prices: { day: { EUR: 27_000 } } })).recording).toEqual(['EUR']);
    expect(currentOffer([d], soldIn(catalogue), { now: NOW })?.id).toBe('d');
  });

  test('is not promised when the services it requires are not sold in one currency together', () => {
    const d = discount({ ...crowns, services: ['mix'], requires: ['mix', 'mastering'] });
    const sold = (mastering: Record<string, number>) =>
      soldIn(catalogueOf(STUDIO_RULES, [{ id: 'dana', name: 'Dana', weeklyCapacity: 1000, prices: { mix: { CZK: 100_000 }, mastering } }], [d]));
    expect(asSold(d, sold({ EUR: 4_000 }))).toBeUndefined();
    expect(currentOffer([d], sold({ EUR: 4_000 }), { now: NOW })).toBeUndefined();
    expect(currentOffer([d], sold({ EUR: 4_000, CZK: 90_000 }), { now: NOW })?.id).toBe('d');
  });
});

describe('a fixed amount in two currencies', () => {
  const both = discount({ value: { kind: 'amount', amounts: { CZK: 20_000, EUR: 900 } } });

  test('takes the amount of the order’s own currency, never a converted one', () => {
    expect(off(priced([both], { tracks: [tracks(1)] }))).toEqual([['d', -20_000]]);
    expect(off(priced([both], { currency: 'EUR', tracks: [tracks(1)] }))).toEqual([['d', -900]]);
  });

  test('is on the order pages of both, and one in euros alone only on theirs', () => {
    const on = (d: Discount, currency: 'CZK' | 'EUR') => priceListOf(withDiscounts(d), 'mix', currency, { now: NOW }).discounts.length;
    expect([on(both, 'CZK'), on(both, 'EUR')]).toEqual([1, 1]);
    const euros = discount({ value: { kind: 'amount', amounts: { EUR: 900 } } });
    expect([on(euros, 'CZK'), on(euros, 'EUR')]).toEqual([0, 1]);
  });

  test('with a least order in one of them applies in that one', () => {
    const d = { ...both, minAmount: { CZK: 1 } };
    expect(appliesIn(both)).toEqual(['CZK', 'EUR']);
    expect(appliesIn(d)).toEqual(['CZK']);
    expect(off(priced([d], { currency: 'EUR', tracks: [tracks(1)] }))).toEqual([]);
  });
});

describe('a price set with VAT', () => {
  const GROSS: PricedTechnician = { ...DANA, id: 'gita', name: 'Gita', prices: { mix: { EUR: 10_000, CZK: 250_000 }, mastering: { EUR: 5_000 } }, withVat: { mix: ['EUR'] } };
  const catalogue = (...discounts: Discount[]) => catalogueOf(STUDIO_RULES, [DANA, GROSS], discounts);
  const by = (technician: string, service: string, n: number): TrackRequest => ({ technician, service, tracks: n });
  const of = (c: Catalogue, ...lines: TrackRequest[]) => {
    const result = quote(c, { currency: 'EUR', tracks: lines }, { now: NOW });
    if (!result.ok) throw new Error('not priced');
    return result.quote;
  };

  test('stays exactly that, times the tracks', () => {
    for (const n of [1, 3, 7]) expect(of(catalogue(), by('gita', 'mix', n))).toMatchObject({ pricesIncludeVat: true, total: n * 10_000 });
    expect(of(catalogue(), by('gita', 'mix', 1))).toMatchObject({ subtotal: 8_264, vat: 1_736 });
  });

  test('takes a net price beside it along: the whole order is with VAT', () => {
    const q = of(catalogue(), by('gita', 'mix', 1), by('gita', 'mastering', 2));
    expect(q.lines.map((line) => line.unitPrice)).toEqual([10_000, 6_050]);
    expect(q).toMatchObject({ pricesIncludeVat: true, total: 22_100 });
    expect(of(catalogue(), by('gita', 'mastering', 2)).pricesIncludeVat).toBe(false);
  });

  test('"anyone" pays the lowest price with VAT, whichever way it was set', () => {
    // 100.00 with VAT is less than 100.00 without.
    expect(of(catalogue(), by('anyone', 'mix', 1)).total).toBe(10_000);
    expect(of(catalogueOf(STUDIO_RULES, [GROSS, { ...DANA, prices: { mix: { EUR: 8_000 } } }]), by('anyone', 'mix', 1))).toMatchObject({ pricesIncludeVat: false, total: 9_680 });
  });

  test('is on the invoice as on the page, discounts and all', () => {
    const c = catalogue(QUANTITY, discount({ stackable: true, value: { kind: 'percent', rateBp: 1337 } }));
    for (const lines of [[by('gita', 'mix', 7)], [by('dana', 'mix', 7)], [by('gita', 'mix', 5), by('dana', 'mastering', 9)]]) {
      const q = of(c, ...lines);
      expect(documentTotals(q.lines, q.pricesIncludeVat)).toEqual({ subtotal: q.subtotal, vat: q.vat, total: q.total });
    }
  });
});

describe('the price list of an order page', () => {
  test('has what the quote charges, for every engineer and number of tracks', () => {
    for (const unlocked of [[], ['first-order']]) {
      const buyer = { now: NOW, unlocked };
      const list = priceListOf(EXAMPLE_CATALOGUE, 'mix', 'EUR', buyer);
      expect(Object.keys(list.rows)).toEqual(['libor', 'nero', 'anyone']);
      for (const [rows, service] of [[list.rows, 'mix'], [list.prepared, 'mix-preprocess']] as const)
        for (const [technician, own] of Object.entries(rows)) {
          expect(own).toHaveLength(10);
          own.forEach((row, i) => {
            const q = quote(EXAMPLE_CATALOGUE, { currency: 'EUR', tracks: [{ service, technician, tracks: i + 1 }] }, buyer);
            expect(q.ok && [q.quote.total, q.quote.subtotal, q.quote.vat]).toEqual([row.total, row.net, row.vat]);
            expect(row.discounts.reduce((sum, d) => sum + d.amount, row.total)).toBe(row.before ?? row.total);
          });
        }
    }
  });

  test('names the discounts open to the visitor for this service, met or not', () => {
    const ids = (service: 'mix' | 'mastering', unlocked: string[] = [], ...more: Discount[]) =>
      priceListOf({ ...EXAMPLE_CATALOGUE, discounts: [...EXAMPLE_DISCOUNTS, ...more] }, service, 'EUR', { now: NOW, unlocked }).discounts.map((d) => d.id);
    expect(ids('mix')).toEqual(['quantity-5']);
    expect(ids('mix', ['first-order'])).toEqual(['quantity-5', 'first-order']);
    const bundle = discount({ id: 'bundle', services: ['mastering'], requires: ['mix', 'mastering'] });
    expect(ids('mastering', [], bundle)).toEqual(['quantity-5', 'bundle']);
    expect(ids('mix', [], bundle, discount({ id: 'secret', application: 'code' }))).toEqual(['quantity-5']);
  });

  test('shows the price before, each discount and the price after', () => {
    const row = priceListOf(EXAMPLE_CATALOGUE, 'mix', 'EUR', { now: NOW }).rows['libor']![4]!;
    expect(row).toEqual({ total: 114_950, net: 95_000, vat: 19_950, each: 22_990, before: 121_000, discounts: [{ id: 'quantity-5', amount: 6_050 }] });
    // The first order's 10 % comes off what the 5 % left.
    expect(priceListOf(EXAMPLE_CATALOGUE, 'mix', 'EUR', { now: NOW, unlocked: [FIRST.id] }).rows['libor']![4]!.discounts).toEqual([{ id: 'quantity-5', amount: 6_050 }, { id: 'first-order', amount: 11_495 }]);
  });
});

test('the tier reached is the highest, in whatever order they are listed', () => {
  const tiers = [{ minTracks: 10, rateBp: 1000 }, { minTracks: 3, rateBp: 300 }, { minTracks: 5, rateBp: 500 }];
  expect([1, 3, 4, 5, 9, 10, 99].map((n) => tierRate(tiers, n))).toEqual([0, 300, 300, 500, 500, 1000, 1000]);
});
