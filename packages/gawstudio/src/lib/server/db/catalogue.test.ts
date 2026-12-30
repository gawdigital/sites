import { describe, expect, test } from 'bun:test';

import { DEFAULT_SETTINGS } from '../booking/index.ts';
import { checkoutReport, startCheckout } from '../checkout/index.ts';
import { NOW, studio, tracksCart } from '../checkout/testing.ts';
import { ANYONE, estimateForAnyone, EXAMPLE_CATALOGUE, EXAMPLE_TECHNICIANS, EXAMPLE_WORK_WEEK, quote, schedule, techniciansFor, trackPrice } from '../orders/index.ts';
import type { Catalogue, QueueEntry } from '../orders/index.ts';
import { technicianProblems } from '../shared/technician.ts';
import { CatalogueRepository, detailProblems } from './catalogue.ts';
import type { PriceEntry, TechnicianDetails, TechnicianRecord } from './catalogue.ts';
import { D1CheckoutStore } from './checkout-store.ts';
import { OrderRepository } from './orders.ts';
import { memoryD1 } from './testing.ts';

function onD1() {
  const db = memoryD1();
  return { db, catalogue: new CatalogueRepository(db) };
}

const EUR = (service: string, amount: number): PriceEntry => ({ service, currency: 'EUR', amount });
const details = (over: Partial<TechnicianDetails> = {}): TechnicianDetails => ({ name: 'Dana', weeklyCapacity: 3000, position: 4, prices: [EUR('mix', 15_000)], ...over });

const found = async (catalogue: CatalogueRepository, id: string): Promise<TechnicianRecord> => {
  const technician = (await catalogue.technicians()).find((t) => t.id === id);
  if (!technician) throw new Error(`no technician ${id}`);
  return technician;
};
const priceOf = (catalogue: Catalogue, service: string, technician: string) => trackPrice(catalogue.services.find((s) => s.id === service)!, technician, 'EUR');
const ids = (catalogue: Catalogue) => catalogue.technicians.map((t) => t.id);

describe('the technicians a database starts with', () => {
  test('are the example’s, to the last price', async () => {
    const { catalogue } = onD1();
    expect(await catalogue.read()).toEqual(EXAMPLE_CATALOGUE);
    expect(await catalogue.technicians()).toEqual(EXAMPLE_TECHNICIANS.map((t, i) => ({ ...t, position: i + 1, active: true, revision: 0 })));
  });

  test('pass their own validation', async () => {
    for (const { prices, ...rest } of await onD1().catalogue.technicians()) {
      const entries = Object.entries(prices).flatMap(([service, own]) => Object.entries(own).map(([currency, amount]) => ({ service, currency, amount })));
      expect(detailProblems({ ...rest, prices: entries })).toEqual([]);
    }
  });
});

describe('adding a technician', () => {
  test('puts them in the catalogue the server charges by, in their place', async () => {
    const { catalogue } = onD1();
    expect(await catalogue.add('dana', details({ name: '  Dana ', position: 0 }))).toEqual({ ok: true });

    const read = await catalogue.read();
    expect(ids(read)).toEqual(['dana', 'libor', 'nero', 'risto']);
    expect(read.technicians[0]).toEqual({ id: 'dana', name: 'Dana', weeklyCapacity: 3000 });
    expect(techniciansFor(read, 'mix', 'EUR').map((t) => t.id)).toEqual(['dana', 'libor', 'nero']);
    const priced = quote(read, { currency: 'EUR', tracks: [{ service: 'mix', technician: 'dana', tracks: 2 }] });
    expect(priced.ok && priced.quote.subtotal).toBe(30_000);
    // The lowest price is theirs now, and "anyone" pays it.
    expect(priceOf(read, 'mix', ANYONE)).toBe(15_000);
  });

  test('refuses an id that is taken, by a switched-off technician too, and leaves that one alone', async () => {
    const { catalogue } = onD1();
    await catalogue.setActive('risto', 0, false);
    const before = await catalogue.technicians();
    expect(await catalogue.add('risto', details())).toEqual({ ok: false, problems: [{ field: 'id', code: 'taken' }] });
    expect(await catalogue.technicians()).toEqual(before);
  });

  test('of two requests adding one id at once, the second changes nothing', async () => {
    const { db, catalogue } = onD1();
    // The other request gets in between this one's look and its write.
    let raced = false;
    const racing = new CatalogueRepository({
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        if (!raced) {
          raced = true;
          await catalogue.add('dana', details({ name: 'First' }));
        }
        return db.batch(statements);
      },
    });
    expect(await racing.add('dana', details({ name: 'Second', prices: [EUR('mastering', 1)] }))).toEqual({ ok: false, problems: [{ field: 'id', code: 'taken' }] });
    expect(await found(catalogue, 'dana')).toMatchObject({ name: 'First', prices: { mix: { EUR: 15_000 } } });
  });

  test.each(['', 'Dana', 'dana b', '1dana', 'dana-', 'da--na', 'dána', 'd'.repeat(33), '__proto__'])('refuses the id %p', async (id) => {
    const { catalogue } = onD1();
    expect(await catalogue.add(id, details())).toEqual({ ok: false, problems: [{ field: 'id', code: 'format' }] });
  });

  test('refuses "anyone", which is the customer’s choice of nobody', async () => {
    const { catalogue } = onD1();
    expect(await catalogue.add(ANYONE, details())).toEqual({ ok: false, problems: [{ field: 'id', code: 'reserved' }] });
    // An id JavaScript's own objects know is one like any other.
    expect(await catalogue.add('constructor', details())).toEqual({ ok: true });
    expect(priceOf(await catalogue.read(), 'mix', 'constructor')).toBe(15_000);
  });
});

describe('the validation of what is written', () => {
  const codes = (over: Partial<TechnicianDetails>) => detailProblems(details(over)).map((p) => `${p.field}: ${p.code}`);

  test('the name is something, and not an essay', () => {
    expect(codes({ name: '   ' })).toEqual(['name: empty']);
    expect(codes({ name: 'a\nb' })).toEqual(['name: empty']);
    expect(codes({ name: 'x'.repeat(61) })).toEqual(['name: long']);
    expect(codes({ name: 'Nèro d’Avola' })).toEqual([]);
  });

  test('the capacity is a non-negative whole number of load units', () => {
    for (const weeklyCapacity of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 1e9]) expect(codes({ weeklyCapacity })).toEqual(['weeklyCapacity: number']);
    expect(codes({ weeklyCapacity: 0 })).toEqual([]);
    expect(codes({ position: 1.5 })).toEqual(['position: number']);
  });

  test('a price is a positive whole number of minor units, for a known service and currency, once', () => {
    for (const amount of [0, -100, 99.5, Number.NaN, 1e12]) expect(codes({ prices: [EUR('mix', amount)] })).toEqual(['price: number']);
    expect(codes({ prices: [EUR('vocals', 100)] })).toEqual(['price: unknown']);
    expect(codes({ prices: [{ service: 'mix', currency: 'USD', amount: 100 }] })).toEqual(['price: unknown']);
    expect(codes({ prices: [{ service: '__proto__', currency: 'EUR', amount: 100 }] })).toEqual(['price: unknown']);
    expect(codes({ prices: [EUR('mix', 100), EUR('mix', 200)] })).toEqual(['price: twice']);
    expect(codes({ prices: [EUR('mix', 100), { service: 'mix', currency: 'CZK', amount: 2500 }] })).toEqual([]);
    expect(codes({ prices: [] })).toEqual([]);
  });

  test('the preparation is an addition to a mix, so it needs a price for the mix in the same currency', () => {
    expect(codes({ prices: [EUR('mix-preprocess', 100)] })).toEqual(['price: needs-mix']);
    expect(codes({ prices: [EUR('mix-preprocess', 100), { service: 'mix', currency: 'CZK', amount: 2500 }] })).toEqual(['price: needs-mix']);
  });

  test('every problem is named, and none of it is written', async () => {
    const { catalogue } = onD1();
    const before = await catalogue.technicians();
    const bad = details({ name: '', weeklyCapacity: -1, prices: [EUR('mix', 0)] });
    expect((await catalogue.add('Bad id', bad)) as unknown).toEqual({
      ok: false,
      problems: [
        { field: 'id', code: 'format' },
        { field: 'name', code: 'empty' },
        { field: 'weeklyCapacity', code: 'number' },
        { field: 'price', service: 'mix', currency: 'EUR', code: 'number' },
      ],
    });
    expect(await catalogue.update('libor', 0, bad)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await catalogue.technicians()).toEqual(before);
  });
});

describe('editing a technician', () => {
  test('replaces the details and the prices, and leaves everyone else’s', async () => {
    const { catalogue } = onD1();
    expect(await catalogue.update('nero', 0, details({ name: 'Nero', position: 9, prices: [EUR('mastering', 9_000)] }))).toEqual({ ok: true });
    expect(await catalogue.technicians()).toEqual([
      { ...EXAMPLE_TECHNICIANS[0]!, position: 1, active: true, revision: 0 },
      { ...EXAMPLE_TECHNICIANS[2]!, position: 3, active: true, revision: 0 },
      { id: 'nero', name: 'Nero', weeklyCapacity: 3000, position: 9, active: true, revision: 1, prices: { mastering: { EUR: 9_000 } } },
    ]);
    const read = await catalogue.read();
    expect(quote(read, { currency: 'EUR', tracks: [{ service: 'mix', technician: 'nero', tracks: 1 }] })).toEqual({ ok: false, errors: [{ code: 'not-offered', path: 'tracks[0]' }] });
    expect(priceOf(read, 'mastering', ANYONE)).toBe(9_000);
  });

  test('from an older copy is a conflict and writes nothing, not even a price', async () => {
    const { catalogue } = onD1();
    // Two people opened Libor at revision 0. The first saves.
    expect(await catalogue.update('libor', 0, details({ name: 'First' }))).toEqual({ ok: true });
    const first = await catalogue.technicians();
    expect(await catalogue.update('libor', 0, details({ name: 'Second', prices: [EUR('mastering', 1), EUR('ai-mix', 1)] }))).toEqual({ ok: false, reason: 'conflict' });
    expect(await catalogue.setActive('libor', 0, false)).toEqual({ ok: false, reason: 'conflict' });
    expect(await catalogue.technicians()).toEqual(first);
    // Having seen it, the second may.
    expect(await catalogue.update('libor', 1, details({ name: 'Second' }))).toEqual({ ok: true });
    expect((await found(catalogue, 'libor')).name).toBe('Second');
  });

  test('switching counts as a write: a form opened before it is a conflict', async () => {
    const { catalogue } = onD1();
    await catalogue.setActive('libor', 0, false);
    expect(await catalogue.update('libor', 0, details())).toEqual({ ok: false, reason: 'conflict' });
  });

  test('of nobody is not-found, and adds nobody', async () => {
    const { catalogue } = onD1();
    expect(await catalogue.update('guest', 0, details())).toEqual({ ok: false, reason: 'not-found' });
    expect(await catalogue.setActive('guest', 0, false)).toEqual({ ok: false, reason: 'not-found' });
    expect(await catalogue.read()).toEqual(EXAMPLE_CATALOGUE);
  });
});

describe('a technician who is switched off', () => {
  test('is in no list and no price, and comes back as they were', async () => {
    const { catalogue } = onD1();
    // Libor asks the least for everything: "anyone" and the lowest price must not remember him.
    await catalogue.setActive('libor', 0, false);
    const read = await catalogue.read();
    expect(ids(read)).toEqual(['nero', 'risto']);
    expect(JSON.stringify(read)).not.toContain('libor');
    expect(priceOf(read, 'mix', ANYONE)).toBe(30_000);
    expect(priceOf(read, 'mastering', ANYONE)).toBe(18_000);
    expect(priceOf(read, 'ai-mix', ANYONE)).toBeUndefined();
    expect(techniciansFor(read, 'ai-mix', 'EUR')).toEqual([]);
    expect(quote(read, { currency: 'EUR', tracks: [{ service: 'mix', technician: 'libor', tracks: 1 }] })).toEqual({ ok: false, errors: [{ code: 'unknown-technician', path: 'tracks[0]' }] });
    expect(quote(read, { currency: 'EUR', tracks: [{ service: 'ai-mix', technician: ANYONE, tracks: 1 }] }).ok).toBe(false);

    expect(await catalogue.setActive('libor', 1, true)).toEqual({ ok: true });
    expect(await catalogue.read()).toEqual(EXAMPLE_CATALOGUE);
  });

  test('with everyone off, nothing is offered and nothing breaks', async () => {
    const { catalogue } = onD1();
    for (const id of ['libor', 'nero', 'risto']) await catalogue.setActive(id, 0, false);
    const read = await catalogue.read();
    expect(read.technicians).toEqual([]);
    expect(read.services.every((service) => Object.keys(service.prices).length === 0)).toBe(true);
    expect(estimateForAnyone(techniciansFor(read, 'mix', 'EUR'), { queue: [], load: 1000, week: EXAMPLE_WORK_WEEK, now: new Date(NOW) })).toBeUndefined();
  });

  test('keeps their orders, still named and scheduled by the same id', async () => {
    const { db, catalogue } = onD1();
    const s = studio();
    s.deps.store = new D1CheckoutStore(db);
    s.deps.catalogue = await catalogue.read();
    expect((await startCheckout(s.deps, tracksCart('order-mix-1'))).ok).toBe(true);
    const before = await new OrderRepository(db).get('order-mix-1');

    await catalogue.update('libor', 0, details({ name: 'Libor K.', weeklyCapacity: 5000 }));
    await catalogue.setActive('libor', 1, false);
    expect(await new OrderRepository(db).get('order-mix-1')).toEqual(before!);
    expect(db.sqlite.query('SELECT DISTINCT technician FROM order_lines WHERE technician IS NOT NULL').all()).toEqual([{ technician: 'libor' }]);
    expect(db.sqlite.query('SELECT technician, load FROM order_work').all()).toEqual([{ technician: 'libor', load: 2000 }]);

    const libor = await found(catalogue, 'libor');
    expect(libor).toMatchObject({ name: 'Libor K.', active: false });
    const queue: QueueEntry[] = before!.quote.work.map((work) => ({ orderId: 'order-mix-1', technician: work.technician, kind: work.kind, load: work.load }));
    // 1000 a working day from Thursday 21 May 2026.
    expect(schedule(libor, queue, EXAMPLE_WORK_WEEK, new Date(NOW)).map((entry) => entry.date)).toEqual(['2026-05-22']);

    // The next customer cannot have them, by name or through an old form.
    s.deps.catalogue = await catalogue.read();
    expect(await startCheckout(s.deps, tracksCart('order-mix-2'))).toMatchObject({ ok: false, error: 'invalid', problems: [{ code: 'unknown-technician' }] });
  });

  test('and can still be booked for a session is reported', async () => {
    const { catalogue } = onD1();
    const s = studio();
    const bookable = [{ id: 'libor', busy: [] }];
    s.deps.catalogue = await catalogue.read();
    expect(checkoutReport(s.deps, { settings: DEFAULT_SETTINGS, technicians: bookable }).problems).toEqual([]);
    await catalogue.setActive('libor', 0, false);
    s.deps.catalogue = await catalogue.read();
    const problem = 'Technician "libor" can be booked for a session and is not in the catalogue.';
    expect(technicianProblems(s.deps.catalogue.technicians, bookable)).toEqual([problem]);
    expect(checkoutReport(s.deps, { settings: DEFAULT_SETTINGS, technicians: bookable }).problems).toEqual([problem]);
  });
});

describe('capacity and the queue', () => {
  test('an estimate follows the capacity as it is stored', async () => {
    const { catalogue } = onD1();
    const input = { queue: [], load: 6000, week: EXAMPLE_WORK_WEEK, now: new Date(NOW) };
    const best = async () => estimateForAnyone(techniciansFor(await catalogue.read(), 'mix', 'EUR'), input);
    expect(await best()).toMatchObject({ technician: 'libor', date: '2026-05-27' });
    await catalogue.update('nero', 0, details({ name: 'Nèro', weeklyCapacity: 30_000 }));
    expect(await best()).toMatchObject({ technician: 'nero', date: '2026-05-21' });
    await catalogue.update('nero', 1, details({ name: 'Nèro', weeklyCapacity: 0 }));
    expect(await best()).toMatchObject({ technician: 'libor' });
  });
});

describe('what is stored and not understood', () => {
  test('a price for a service that is no longer sold is left out', async () => {
    const { db, catalogue } = onD1();
    db.sqlite.run("INSERT INTO technician_prices (technician_id, service, currency, amount) VALUES ('libor', 'cassette', 'EUR', 100)");
    expect(await catalogue.read()).toEqual(EXAMPLE_CATALOGUE);
  });

  test('a currency nobody knows is an error, and so is a database without the tables', async () => {
    const { db, catalogue } = onD1();
    db.sqlite.run("INSERT INTO technician_prices (technician_id, service, currency, amount) VALUES ('libor', 'mix', 'USD', 100)");
    await expect(catalogue.read()).rejects.toThrow(/technician_prices\.currency/);
    db.sqlite.run('DROP TABLE technician_prices');
    await expect(catalogue.read()).rejects.toThrow(/no such table/);
  });

  test('the database refuses what the repository never writes', () => {
    const { db } = onD1();
    for (const sql of [
      "INSERT INTO technicians (id, name, weekly_capacity, position) VALUES ('x', 'X', -1, 1)",
      "INSERT INTO technicians (id, name, weekly_capacity, position, active) VALUES ('x', 'X', 1, 1, 2)",
      "INSERT INTO technician_prices (technician_id, service, currency, amount) VALUES ('libor', 'mix', 'CZK', 0)",
      "INSERT INTO technician_prices (technician_id, service, currency, amount) VALUES ('guest', 'mix', 'EUR', 100)",
      "DELETE FROM technicians WHERE id = 'libor'",
    ])
      expect(() => db.sqlite.run(sql)).toThrow();
  });
});
