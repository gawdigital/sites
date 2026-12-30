import { describe, expect, test } from 'bun:test';

import { startCheckout } from '../checkout/index.ts';
import { NOW, studio, tracksCart } from '../checkout/testing.ts';
import { EXAMPLE_DISCOUNTS, LOOK_BACK, lowestBefore, priceListOf, startedAt, STUDIO_RULES, withLowest } from '../orders/index.ts';
import type { Discount, OrderedService } from '../orders/index.ts';
import { CatalogueRepository } from './catalogue.ts';
import type { PriceEntry } from './catalogue.ts';
import { D1CheckoutStore } from './checkout-store.ts';
import { discountProblems, DiscountRepository, normaliseCode } from './discounts.ts';
import type { DiscountDetails } from './discounts.ts';
import { memoryD1 } from './testing.ts';

const DAY = 24 * 3_600_000;

function onD1(now = NOW) {
  const db = memoryD1();
  const clock = { now };
  return { db, clock, discounts: new DiscountRepository(db, () => clock.now), catalogue: new CatalogueRepository(db, STUDIO_RULES, () => clock.now) };
}

const details = (over: Partial<DiscountDetails> = {}): DiscountDetails => ({
  names: { en: 'Sale', de: 'Aktion', cs: 'Sleva' },
  value: { kind: 'percent', rateBp: 2000 },
  application: 'automatic',
  audience: 'everyone',
  validFrom: NOW,
  services: ['mix'],
  requires: [],
  firstOrder: false,
  stackable: false,
  customers: [],
  ...over,
});
const added = async (discounts: DiscountRepository, over: Partial<DiscountDetails> = {}): Promise<string> => {
  const result = await discounts.add(details(over));
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.id;
};
const only = async (discounts: DiscountRepository, id: string) => (await discounts.all()).find((d) => d.id === id)!;

describe('the discounts a database starts with', () => {
  test('are the example’s, and their history says the same', async () => {
    const { db, discounts } = onD1();
    expect(await discounts.all()).toEqual(EXAMPLE_DISCOUNTS.map((d) => ({ ...d, customers: [], used: 0, inUse: 0, revision: 0 })));
    const history = db.sqlite.query('SELECT data FROM discount_history ORDER BY rowid').all() as { data: string }[];
    expect(history.map(({ data }) => JSON.parse(data) as Discount)).toEqual([...EXAMPLE_DISCOUNTS]);
    expect(EXAMPLE_DISCOUNTS[0]!.validFrom).toBe(Date.parse('2026-01-01T00:00:00+01:00'));
  });

  test('pass their own validation', () => {
    for (const { id: _, active: __, ...terms } of EXAMPLE_DISCOUNTS) expect(discountProblems({ ...terms, customers: [] })).toEqual([]);
  });
});

describe('writing a discount', () => {
  const every: DiscountDetails = details({
    value: { kind: 'tiers', tiers: [{ minTracks: 3, rateBp: 300 }, { minTracks: 10, rateBp: 1250 }] },
    application: 'code',
    code: 'SPRING-26',
    audience: 'customers',
    customers: ['a@example.com', 'b@example.com'],
    validTo: NOW + DAY,
    services: ['mix', 'recording'],
    requires: ['mastering', 'mix'],
    minTracks: 2,
    minAmount: { CZK: 100_000, EUR: 4_000 },
    firstOrder: true,
    customerLimit: 1,
    totalLimit: 50,
    stackable: true,
  });

  test('keeps every term, under an id nobody can guess', async () => {
    const { discounts } = onD1();
    const id = await added(discounts, every);
    expect(id).toMatch(/^[\w-]{43}$/);
    expect(await only(discounts, id)).toEqual({ ...every, id, active: true, used: 0, inUse: 0, revision: 0 });
  });

  test('what prices are computed from has neither the code nor a customer', async () => {
    const { discounts, catalogue, db } = onD1();
    const id = await added(discounts, every);
    const read = await catalogue.read();
    expect(read.discounts.map((d) => d.id)).toEqual(['quantity-5', 'first-order', id]);
    const history = JSON.stringify(db.sqlite.query('SELECT * FROM discount_history').all());
    for (const text of [JSON.stringify(read), history]) for (const secret of ['SPRING-26', 'example.com']) expect(text).not.toContain(secret);
  });

  test('replaces the terms, and only from the revision that was read', async () => {
    const { discounts } = onD1();
    const id = await added(discounts, every);
    expect(await discounts.update(id, 0, details({ value: { kind: 'amount', amounts: { CZK: 20_000 } }, application: 'code', code: 'OTHER-1' }))).toEqual({ ok: true });
    const stored = await only(discounts, id);
    expect(stored).toEqual({ ...details({ value: { kind: 'amount', amounts: { CZK: 20_000 } }, application: 'code', code: 'OTHER-1' }), id, active: true, used: 0, inUse: 0, revision: 1 });
    expect(await discounts.update(id, 0, every)).toEqual({ ok: false, reason: 'conflict' });
    expect(await discounts.setActive(id, 0, false)).toEqual({ ok: false, reason: 'conflict' });
    expect(await discounts.remove(id, 0)).toEqual({ ok: false, reason: 'conflict' });
    expect(await only(discounts, id)).toEqual(stored);
    expect(await discounts.update('nobody', 0, every)).toEqual({ ok: false, reason: 'not-found' });
    expect(await discounts.setActive('nobody', 0, true)).toEqual({ ok: false, reason: 'not-found' });
  });

  test('keeps an amount in each currency it was given one in', async () => {
    const { discounts, catalogue } = onD1();
    for (const amounts of [{ CZK: 20_000, EUR: 900 }, { EUR: 900 }, { CZK: 20_000 }]) {
      const id = await added(discounts, { value: { kind: 'amount', amounts } });
      expect((await only(discounts, id)).value).toEqual({ kind: 'amount', amounts });
      expect((await catalogue.read()).discounts.find((d) => d.id === id)!.value).toEqual({ kind: 'amount', amounts });
    }
  });

  test('a code is one discount’s, a switched-off one’s too, however it is typed', async () => {
    const { discounts } = onD1();
    const id = await added(discounts, { application: 'code', code: 'SPRING-26' });
    await discounts.setActive(id, 0, false);
    expect(await discounts.add(details({ application: 'code', code: 'SPRING-26' }))).toEqual({ ok: false, problems: [{ field: 'code', code: 'taken' }] });
    for (const typed of ['SPRING-26', ' spring-26 ', 'Spring - 26']) expect(await discounts.byCode(typed)).toBe(id);
    for (const typed of ['', 'spring', 'SPRING-27', "x' OR 1=1 --", 'first-order', 'x'.repeat(10_000)]) expect(await discounts.byCode(typed)).toBeUndefined();
    expect(normaliseCode('ｓｐｒｉｎｇ 26')).toBe('SPRING26');
    // The code of a discount that stopped having one opens nothing.
    await discounts.update(id, 1, details());
    expect(await discounts.byCode('SPRING-26')).toBeUndefined();
  });

  test('one that was open to everybody cannot go behind a code: those who took it hold its id', async () => {
    const { discounts } = onD1();
    expect(await discounts.update('first-order', 0, details({ application: 'code', code: 'SECRET-1' }))).toEqual({ ok: false, reason: 'invalid', problems: [{ field: 'application', code: 'fixed' }] });
  });

  test('every problem is named, and nothing is written', async () => {
    const { discounts } = onD1();
    const problems = (over: Partial<DiscountDetails>) => discountProblems(details(over)).map(({ field, code, at }) => [field, code, at].filter(Boolean).join(' '));
    expect(problems({ names: { en: ' ', de: 'x'.repeat(81), cs: 'a\nb' } })).toEqual(['names empty en', 'names long de', 'names empty cs']);
    for (const rateBp of [0, 10_001, 1.5, Number.NaN]) expect(problems({ value: { kind: 'percent', rateBp } })).toEqual(['rate number']);
    for (const amount of [0, 1e12, Number.NaN]) expect(problems({ value: { kind: 'amount', amounts: { CZK: amount, EUR: 900 } } })).toEqual(['amount number CZK']);
    expect(problems({ value: { kind: 'amount', amounts: {} } })).toEqual(['amount empty']);
    expect(problems({ value: { kind: 'tiers', tiers: [] } })).toEqual(['tiers empty']);
    expect(problems({ value: { kind: 'tiers', tiers: [{ minTracks: 11, rateBp: 100 }] } })).toEqual(['tiers number']);
    for (const code of [undefined, '', 'ABC', 'abcdef', 'ABC DEF', '-ABCDEF']) expect(problems({ application: 'code', ...(code === undefined ? {} : { code }) })).toEqual(['code format']);
    expect(problems({ audience: 'customers' })).toEqual(['customers empty']);
    expect(problems({ audience: 'customers', customers: ['a@example.com', 'nobody'] })).toEqual(['customers format nobody']);
    expect(problems({ validFrom: Number.NaN })).toEqual(['validFrom format']);
    expect(problems({ validTo: NOW })).toEqual(['validTo order']);
    expect(problems({ services: [] })).toEqual(['services empty']);
    expect(problems({ minTracks: 0, minAmount: { EUR: 0 }, customerLimit: 0, totalLimit: 0.5 })).toEqual(['minTracks number', 'minAmount number EUR', 'customerLimit number', 'totalLimit number']);
    expect((await discounts.add(details({ services: [] }))).ok).toBe(false);
    expect(await discounts.all()).toHaveLength(2);
  });
});

describe('a discount that contradicts itself is refused', () => {
  const problems = (over: Partial<DiscountDetails>) => discountProblems(details(over)).map(({ field, code, at }) => [field, code, at].filter(Boolean).join(' '));
  const tiers = { kind: 'tiers', tiers: [{ minTracks: 3, rateBp: 500 }] } as const;

  test('one for a first order that applies by itself: no page knows whose order it is', () => {
    expect(problems({ firstOrder: true })).toEqual(['firstOrder automatic']);
    for (const over of [{ application: 'offer' }, { application: 'code', code: 'SPRING-26' }] as const) expect(problems({ firstOrder: true, ...over })).toEqual([]);
  });

  test('one on the offer page for chosen customers: that page shows only what everyone can have', () => {
    const chosen = { audience: 'customers', customers: ['name@example.com'] } as const;
    expect(problems({ ...chosen, application: 'offer' })).toEqual(['application never']);
    for (const over of [{ application: 'automatic' }, { application: 'code', code: 'SPRING-26' }] as const) expect(problems({ ...chosen, ...over })).toEqual([]);
  });

  test('one that needs services no order has together, or none of its own', () => {
    for (const [services, requires] of [[['mix'], ['recording', 'mix']], [['ai-mix'], ['ai-mix', 'mix']], [['mix'], ['ai-mastering']], [['recording'], ['mix']]] as const)
      expect(problems({ services, requires })).toEqual(['requires never']);
    for (const [services, requires] of [[['mix'], ['mastering']], [['mix', 'recording'], ['mix', 'mastering']], [['ai-mix'], ['ai-mix', 'ai-mastering']], [['recording'], ['recording']]] as const)
      expect(problems({ services, requires })).toEqual([]);
    // What is wrong is told once.
    expect(problems({ services: [], requires: ['mix', 'recording'] })).toEqual(['services empty']);
  });

  test('one that counts the songs of a recording', () => {
    expect(problems({ services: ['recording'], minTracks: 2 })).toEqual(['minTracks never']);
    expect(problems({ services: ['recording'], value: tiers })).toEqual(['tiers never']);
    expect(problems({ services: ['recording', 'mix'], requires: ['recording'], minTracks: 2 })).toEqual(['minTracks never']);
    expect(problems({ services: ['recording', 'mix'], value: tiers, minTracks: 2 })).toEqual([]);
  });

  test('an amount in both whose least order is in one of them only', () => {
    const value = { kind: 'amount', amounts: { CZK: 50_000, EUR: 2_000 } } as const;
    expect(problems({ value, minAmount: { EUR: 5_000 } })).toEqual(['minAmount never CZK']);
    expect(problems({ value, minAmount: { CZK: 100_000 } })).toEqual(['minAmount never EUR']);
    expect(problems({ value, minAmount: { CZK: 100_000, EUR: 5_000 } })).toEqual([]);
  });

  test('an amount in crowns whose least order is in euros only', () => {
    const value = { kind: 'amount', amounts: { CZK: 50_000 } } as const;
    expect(problems({ value, minAmount: { EUR: 5_000 } })).toEqual(['minAmount never CZK']);
    for (const minAmount of [{ CZK: 100_000 }, { CZK: 100_000, EUR: 5_000 }]) expect(problems({ value, minAmount })).toEqual([]);
    expect(problems({ minAmount: { EUR: 5_000 } })).toEqual([]);
  });
});

describe('the uses', () => {
  async function used() {
    const base = onD1();
    const id = await added(base.discounts, { customerLimit: 3 });
    const s = studio();
    s.deps.store = new D1CheckoutStore(base.db);
    s.deps.catalogue = await base.catalogue.read();
    expect((await startCheckout(s.deps, tracksCart('order-mix-1'))).ok).toBe(true);
    return { ...base, id, s };
  }

  test('one that was used is never deleted, only switched off, a cancelled order’s too', async () => {
    const { db, discounts, id } = await used();
    expect(await only(discounts, id)).toMatchObject({ used: 1, inUse: 1 });
    db.sqlite.run("UPDATE orders SET state = 'cancelled'");
    expect(await only(discounts, id)).toMatchObject({ used: 1, inUse: 0 });
    expect(await discounts.remove(id, 0)).toEqual({ ok: false, reason: 'used' });
    expect(() => db.sqlite.run('DELETE FROM discounts WHERE id = ?', [id])).toThrow();
    expect(await discounts.setActive(id, 0, false)).toEqual({ ok: true });
    expect((await only(discounts, id)).active).toBe(false);
  });

  test('one that never was can go, with all that belongs to it but its history', async () => {
    const { db, discounts } = onD1();
    const id = await added(discounts, { audience: 'customers', customers: ['a@example.com'] });
    expect(await discounts.remove(id, 0)).toEqual({ ok: true });
    expect(await discounts.remove(id, 0)).toEqual({ ok: false, reason: 'not-found' });
    for (const table of ['discount_services', 'discount_customers', 'discount_tiers']) expect(db.sqlite.query(`SELECT * FROM ${table} WHERE discount_id = ?`).all(id)).toEqual([]);
    expect((db.sqlite.query('SELECT data FROM discount_history WHERE discount_id = ? ORDER BY rowid').all(id) as { data: string }[]).map(({ data }) => (JSON.parse(data) as Discount).active)).toEqual([true, false]);
  });

  test('are known by address, and without one only as totals', async () => {
    const { discounts, id } = await used();
    const chosen = await added(discounts, { audience: 'customers', customers: ['name@example.com'] });
    expect(await discounts.history('name@example.com')).toEqual({ ordered: true, invited: [chosen], uses: { [id]: { customer: 1, total: 1 } } });
    expect(await discounts.history('other@example.com')).toEqual({ ordered: false, invited: [], uses: { [id]: { customer: 0, total: 1 } } });
    expect(await discounts.history()).toEqual({ uses: { [id]: { total: 1 } } });
  });

  test('of an order made anonymous stay counted, and are nobody’s', async () => {
    const { db, discounts, id } = await used();
    // As the order's own anonymising leaves it.
    db.sqlite.run('UPDATE orders SET email = NULL');
    expect((await discounts.history('name@example.com')).uses[id]).toEqual({ customer: 0, total: 1 });
    expect((await discounts.history()).uses[id]).toEqual({ total: 1 });
    expect(JSON.stringify(db.sqlite.query('SELECT * FROM discount_uses').all())).not.toContain('example.com');
  });
});

describe('a price set with VAT', () => {
  test('comes back as it was typed, and says so', async () => {
    const { catalogue } = onD1();
    const prices: PriceEntry[] = [{ service: 'mix', currency: 'EUR', amount: 25_000, withVat: true }, { service: 'mix', currency: 'CZK', amount: 500_000 }];
    expect(await catalogue.add('dana', { name: 'Dana', weeklyCapacity: 3000, position: 9, prices })).toEqual({ ok: true });
    const dana = (await catalogue.technicians()).find((t) => t.id === 'dana')!;
    expect(dana).toMatchObject({ prices: { mix: { EUR: 25_000, CZK: 500_000 } }, withVat: { mix: ['EUR'] } });
    expect((await catalogue.read()).services[0]!.withVat).toEqual({ dana: ['EUR'] });
  });
});

describe('what was before', () => {
  const lowest = async ({ discounts }: ReturnType<typeof onD1>, start: number) => lowestBefore({ ...(await discounts.past('EUR')), rules: STUDIO_RULES }, { technician: 'libor', service: 'mix', currency: 'EUR', start });
  const setMix = async ({ catalogue }: ReturnType<typeof onD1>, prices: PriceEntry[]) => {
    const { revision } = (await catalogue.technicians()).find((t) => t.id === 'libor')!;
    expect(await catalogue.update('libor', revision, { name: 'Libor', weeklyCapacity: 6000, position: 1, prices })).toEqual({ ok: true });
  };
  const mix = (amount: number, withVat = false): PriceEntry[] => [{ service: 'mix', currency: 'EUR', amount, withVat }];

  test('a row for each change of a price, and none for a save that changes nothing', async () => {
    const base = onD1();
    const rows = () => base.db.sqlite.query("SELECT service, amount, includes_vat, at FROM price_history WHERE technician_id = 'libor' AND at > 0 ORDER BY rowid").all();
    await setMix(base, mix(20_000));
    // The four services that went.
    expect(rows()).toHaveLength(4);
    expect(rows()[0]).toMatchObject({ amount: null, at: NOW });
    base.clock.now += DAY;
    await setMix(base, mix(20_000));
    expect(rows()).toHaveLength(4);
    await setMix(base, mix(20_000, true));
    expect(rows()).toHaveLength(5);
    expect(rows()[4]).toEqual({ service: 'mix', amount: 20_000, includes_vat: 1, at: NOW + DAY });
    // One from an older copy leaves none.
    expect(await base.catalogue.update('libor', 0, { name: 'Libor', weeklyCapacity: 6000, position: 1, prices: mix(1) })).toEqual({ ok: false, reason: 'conflict' });
    expect(rows()).toHaveLength(5);
  });

  test('the lowest price with VAT of the thirty days before', async () => {
    const base = onD1();
    // 200.00 without VAT all along.
    expect(await lowest(base, NOW)).toBe(24_200);
    await setMix(base, mix(21_000, true));
    base.clock.now = NOW + 5 * DAY;
    await setMix(base, mix(30_000));
    // The low price of five days counts until it is thirty days over.
    expect(await lowest(base, NOW + 20 * DAY)).toBe(21_000);
    expect(await lowest(base, NOW + 5 * DAY + LOOK_BACK)).toBe(36_300);
    expect(await lowest(base, NOW + 5 * DAY + LOOK_BACK - 1)).toBe(21_000);
  });

  test('counts a public discount of those days, one switched off or deleted since too, and no other', async () => {
    const base = onD1();
    const campaign = await added(base.discounts, { validTo: NOW + 10 * DAY });
    await added(base.discounts, { value: { kind: 'percent', rateBp: 9000 }, application: 'code', code: 'SECRET-1' });
    expect(await lowest(base, NOW + 20 * DAY)).toBe(19_360);
    expect(await lowest(base, NOW)).toBe(24_200);
    base.clock.now = NOW + DAY;
    await base.discounts.setActive(campaign, 0, false);
    expect(await lowest(base, NOW + 20 * DAY)).toBe(19_360);
    expect(await lowest(base, NOW + DAY + LOOK_BACK)).toBe(24_200);
    await base.discounts.remove(campaign, 1);
    expect(await lowest(base, NOW + 20 * DAY)).toBe(19_360);
  });

  test('nothing when it was not offered', async () => {
    const base = onD1();
    await setMix(base, []);
    expect(await lowest(base, NOW + LOOK_BACK)).toBeUndefined();
  });

  test('a discount started when it began to run without a break', async () => {
    const base = onD1();
    const id = await added(base.discounts, { validFrom: NOW + DAY });
    const start = async (now: number) => startedAt((await base.discounts.past('EUR')).discounts.get(id)!, now);
    expect(await start(NOW)).toBeUndefined();
    expect(await start(NOW + 2 * DAY)).toBe(NOW + DAY);
    // Another text does not start it anew; switching it off and on does.
    base.clock.now = NOW + 2 * DAY;
    await base.discounts.update(id, 0, details({ validFrom: NOW + DAY, names: { en: 'Big sale', de: 'Aktion', cs: 'Sleva' } }));
    expect(await start(NOW + 3 * DAY)).toBe(NOW + DAY);
    base.clock.now = NOW + 4 * DAY;
    await base.discounts.setActive(id, 1, false);
    base.clock.now = NOW + 5 * DAY;
    await base.discounts.setActive(id, 2, true);
    expect(await start(NOW + 6 * DAY)).toBe(NOW + 5 * DAY);
  });

  describe('is compared with the days before the discount was one to announce', () => {
    /** The figure an order page shows beside one track by Libor. */
    const shown = async ({ catalogue, discounts, clock: { now } }: ReturnType<typeof onD1>, service: OrderedService = 'mix') =>
      withLowest(priceListOf(await catalogue.read(), service, 'EUR', { now }), service, { ...(await discounts.past('EUR')), rules: STUDIO_RULES }, now).rows['libor']![0]!.lowest;
    /** 100.00 for ten days, up to ten days before the discount changes. */
    const cheaper = async (base: ReturnType<typeof onD1>) => {
      base.clock.now = NOW + 40 * DAY;
      await setMix(base, mix(10_000));
      base.clock.now = NOW + 50 * DAY;
      await setMix(base, mix(20_000));
      base.clock.now = NOW + 60 * DAY;
    };

    test('not one with a code, for chosen customers or for a first order', async () => {
      for (const hidden of [{ application: 'code', code: 'SPRING-26' }, { audience: 'customers', customers: ['a@example.com'] }, { application: 'offer', firstOrder: true }] as Partial<DiscountDetails>[]) {
        const base = onD1();
        const id = await added(base.discounts, hidden);
        await cheaper(base);
        expect(await base.discounts.update(id, 0, details())).toEqual({ ok: true });
        expect(await shown(base)).toBe(12_100);
      }
    });

    test('nor one for other services', async () => {
      const base = onD1();
      const id = await added(base.discounts);
      const mastering = (amount: number): PriceEntry[] => [...mix(20_000), { service: 'mastering', currency: 'EUR', amount, withVat: false }];
      base.clock.now = NOW + 5 * DAY;
      await setMix(base, mastering(9_000));
      base.clock.now = NOW + 12 * DAY;
      await setMix(base, mastering(18_000));
      base.clock.now = NOW + 20 * DAY;
      await base.discounts.update(id, 0, details({ services: ['mix', 'mastering'] }));
      expect(await shown(base, 'mastering')).toBe(10_890);
      // For the mix it has run since the first day.
      expect(await shown(base)).toBe(24_200);
    });

    test('a fixed amount written before there were two lists is one in crowns', async () => {
      const base = onD1();
      const id = await added(base.discounts, { value: { kind: 'amount', amounts: { CZK: 20_000 } } });
      const { data } = base.db.sqlite.query('SELECT data FROM discount_history WHERE discount_id = ?').get(id) as { data: string };
      base.db.sqlite.run('UPDATE discount_history SET data = ? WHERE discount_id = ?', [JSON.stringify({ ...JSON.parse(data), value: { kind: 'amount', amount: 20_000 } }), id]);
      const past = await base.discounts.past('CZK');
      expect(past.discounts.get(id)!.map(({ discount }) => discount?.value)).toEqual([{ kind: 'amount', amounts: { CZK: 20_000 } }]);
    });

    test('nor one in crowns, which no price in euros had', async () => {
      const base = onD1();
      const id = await added(base.discounts, { value: { kind: 'amount', amounts: { CZK: 20_000 } } });
      await cheaper(base);
      await base.discounts.update(id, 0, details());
      expect(await shown(base)).toBe(12_100);
    });
  });
});
