import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { CatalogueRepository, DiscountRepository, RecordingRepository } from './db/index.ts';
import type { DiscountDetails, RecordingEntry } from './db/index.ts';
import { memoryD1 } from './db/testing.ts';
import type { MemoryD1 } from './db/testing.ts';
import type { OrderPageData } from './order-page.ts';

// The Worker's bindings, as the routes get them; a test sets the database.
const env: { DB?: unknown; CODE_LIMITER?: unknown } = {};
mock.module('cloudflare:workers', () => ({ env, waitUntil: () => {} }));

// The routes themselves, not only what they call.
const mix = await import('../../routes/[[lang=locale]]/mix/order/+page.server.ts');
const mastering = await import('../../routes/[[lang=locale]]/mastering/order/+page.server.ts');
const recording = await import('../../routes/[[lang=locale]]/recording/book/+page.server.ts');

const failures = spyOn(console, 'error').mockImplementation(() => {});
afterAll(() => failures.mockRestore());

/** A browser's cookies, and how each was set. */
const jar = () => {
  const values = new Map<string, string>();
  const options: Record<string, unknown> = {};
  return { values, options, get: (name: string) => values.get(name), set: (name: string, value: string, how: object) => void (values.set(name, value), Object.assign(options, how)) };
};
let cookies = jar();

const load = async (route: typeof mix | typeof mastering | typeof recording, path = '/mix/order') => {
  const headers: Record<string, string> = {};
  const data = await route.load({ cookies, url: new URL(path, 'https://studio.example'), setHeaders: (more: Record<string, string>) => Object.assign(headers, more) } as never);
  const page = data as OrderPageData;
  /** The list the page starts with. */
  const prices = page.lists.find(({ currency }) => currency === page.currency)!;
  return { ...page, prices, headers };
};

let db: MemoryD1;
beforeEach(() => {
  db = memoryD1();
  env.DB = db;
  env.CODE_LIMITER = undefined;
  cookies = jar();
});

describe('the order pages', () => {
  test('are rendered on request, and not kept by a browser', async () => {
    expect([mix.prerender, mastering.prerender, recording.prerender]).toEqual([false, false, false]);
    expect((await load(mix)).headers).toEqual({ 'cache-control': 'no-cache' });
  });

  test('take names and prices from the database, as it is now', async () => {
    const catalogue = new CatalogueRepository(db);
    const names = async (route: typeof mix | typeof mastering) => {
      const { engineers, prices } = await load(route);
      return engineers.map(({ id, name }) => `${name} ${prices.rows[id]![0]!.net}`);
    };
    expect(await names(mix)).toEqual(['Libor 20000', 'Nèro 30000']);
    expect(await names(mastering)).toEqual(['Libor 10000', 'Risto 18000']);

    const prices = [
      { service: 'mix', currency: 'EUR', amount: 12_345 },
      { service: 'mastering', currency: 'EUR', amount: 9_900 },
    ];
    expect(await catalogue.add('dana', { name: 'Dana', weeklyCapacity: 1000, position: 9, prices })).toEqual({ ok: true });
    await catalogue.setActive('libor', 0, false);
    expect(await names(mix)).toEqual(['Nèro 30000', 'Dana 12345']);
    expect(await names(mastering)).toEqual(['Risto 18000', 'Dana 9900']);
    expect((await load(mix)).prices.rows.anyone![0]!.net).toBe(12_345);
  });

  test('have no price at all when nobody offers the service', async () => {
    db.sqlite.run('UPDATE technicians SET active = 0');
    expect(await load(mix)).toMatchObject({ lists: [], engineers: [], discounts: [] });
  });

  test('fail with a 503 when the database is missing, empty of tables or broken, never with a price', async () => {
    env.DB = undefined;
    await expect(load(mix)).rejects.toMatchObject({ status: 503 });
    db.sqlite.run('DROP TABLE technician_prices');
    env.DB = db;
    await expect(load(mix)).rejects.toMatchObject({ status: 503 });
    env.DB = { prepare: () => ({}), batch: () => Promise.reject(new Error('D1_ERROR')) };
    await expect(load(mastering)).rejects.toMatchObject({ status: 503 });
  });
});

const NOW = Date.now();
const DAY = 24 * 3_600_000;
const terms = (over: Partial<DiscountDetails> = {}): DiscountDetails => ({
  names: { en: 'Sale', de: 'Aktion', cs: 'Akce' },
  value: { kind: 'percent', rateBp: 2000 },
  application: 'automatic',
  audience: 'everyone',
  validFrom: NOW - DAY,
  services: ['mix'],
  requires: [],
  firstOrder: false,
  stackable: true,
  customers: [],
  ...over,
});
const add = async (over: Partial<DiscountDetails> = {}): Promise<string> => {
  const result = await new DiscountRepository(db, () => NOW - DAY).add(terms(over));
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.id;
};
const page = load;

describe('the prices of an order page', () => {
  test('are with VAT for every engineer and number of songs, the quantity discount in them', async () => {
    const { prices } = await page(mix);
    expect(Object.keys(prices.rows)).toEqual(['libor', 'nero', 'anyone']);
    expect(prices.rows.libor![0]).toEqual({ total: 24_200, net: 20_000, vat: 4_200, each: 24_200, discounts: [] });
    expect(prices.rows.libor![5]).toEqual({ total: 137_940, net: 114_000, vat: 23_940, each: 22_990, before: 145_200, discounts: [{ id: 'quantity-5', amount: 7_260 }] });
    expect(prices.rows.anyone).toEqual(prices.rows.libor!);
    expect(prices.discounts.map((d) => d.id)).toEqual(['quantity-5']);
  });

  test('take a public discount after the quantity one, and name the lowest price before it', async () => {
    const id = await add();
    const { rows } = (await page(mix)).prices;
    // 5 % and 20 % make 24 %.
    expect(rows.libor![4]).toMatchObject({ before: 121_000, total: 91_960, lowest: 24_200, discounts: [{ id: 'quantity-5' }, { id }] });
    expect(rows.nero![0]).toMatchObject({ total: 29_040, lowest: 36_300 });
    expect(rows.anyone![0]).toMatchObject({ lowest: 24_200 });
    // It is not for the mastering.
    expect((await page(mastering)).prices.rows.libor![0]).not.toHaveProperty('before');
  });

  test('are the visitor’s own once they have taken the offer, and then kept by no cache', async () => {
    cookies.values.set('__Host-discounts', 'first-order.');
    const { prices, taken, headers } = await page(mix);
    expect(prices.rows.libor![0]).toMatchObject({ before: 24_200, total: 21_780, discounts: [{ id: 'first-order', amount: 2_420 }] });
    // For new customers only, so it is no price reduction announced to everybody.
    expect(prices.rows.libor![0]).not.toHaveProperty('lowest');
    expect(taken.map((d) => d.id)).toEqual(['first-order']);
    expect(headers).toEqual({ 'cache-control': 'private, no-store' });
  });

  test('say nothing of a discount in crowns, taken or not: these prices are in euros', async () => {
    const dead = await add({ value: { kind: 'amount', amounts: { CZK: 20_000 } } });
    cookies.values.set('__Host-discounts', `${dead}.`);
    const { prices, taken } = await page(mix);
    expect(prices.discounts.map((d) => d.id)).toEqual(['quantity-5']);
    expect(taken).toEqual([]);
  });

  test('do not follow a cookie made up by hand', async () => {
    const secret = await add({ application: 'code', code: 'SECRET-1' });
    const plain = JSON.stringify((await page(mix)).prices);
    for (const value of ['SECRET-1', '.SECRET-1', 'nobody.nobody', '../..', '{}', 'x'.repeat(5000), '__proto__.constructor']) {
      cookies.values.set('__Host-discounts', value);
      expect(JSON.stringify((await page(mix)).prices)).toBe(plain);
    }
    expect(plain).not.toContain(secret);
  });
});

describe('the two price lists', () => {
  const czk = (service: string, amount: number, technician = 'libor') => void db.sqlite.run('INSERT INTO technician_prices (technician_id, service, currency, amount) VALUES (?, ?, ?, ?)', [technician, service, 'CZK', amount]);

  test('the Czech page starts in crowns, the others in euros, and both have both', async () => {
    czk('mix', 400_000);
    for (const [path, currency] of [['/cs/mix/order', 'CZK'], ['/mix/order', 'EUR'], ['/de/mix/order', 'EUR']] as const) {
      const data = await page(mix, path);
      expect(data.currency).toBe(currency);
      expect(data.lists.map((list) => list.currency)).toEqual(['CZK', 'EUR']);
      expect(data.lists.map((list) => list.rows.libor![0]!.net)).toEqual([400_000, 20_000]);
    }
  });

  test('a page starts in the currency there is when nobody has a price in its own, and gives no other', async () => {
    const czech = await page(mix, '/cs/mix/order');
    expect([czech.currency, czech.lists.length]).toEqual(['EUR', 1]);
    db.sqlite.run("DELETE FROM technician_prices WHERE service <> 'mix'");
    db.sqlite.run("UPDATE technician_prices SET currency = 'CZK'");
    expect((await page(mix, '/mix/order')).currency).toBe('CZK');
  });

  test('an engineer with a price in one of them is there, and in that list only', async () => {
    czk('mix', 400_000);
    czk('mix-preprocess', 500_000);
    const { engineers, lists } = await page(mix);
    expect(engineers).toEqual([{ id: 'libor', name: 'Libor', prepares: true }, { id: 'nero', name: 'Nèro', prepares: true }]);
    expect(lists.map(({ rows }) => Object.keys(rows))).toEqual([['libor', 'anyone'], ['libor', 'nero', 'anyone']]);
    expect(lists.map(({ prepared }) => Object.keys(prepared))).toEqual([['libor', 'anyone'], ['libor', 'nero', 'anyone']]);
  });

  test('a fixed discount takes each list’s own amount, is shown once, and each has its own lowest price before', async () => {
    czk('mix', 400_000);
    db.sqlite.run("INSERT INTO price_history (technician_id, service, currency, amount, includes_vat, at) VALUES ('libor', 'mix', 'CZK', 400000, 0, 0)");
    const id = await add({ value: { kind: 'amount', amounts: { CZK: 20_000, EUR: 900 } } });
    const { lists, discounts } = await page(mix);
    expect(lists.map(({ rows }) => rows.libor![0])).toMatchObject([
      { before: 484_000, total: 464_000, lowest: 484_000 },
      { before: 24_200, total: 23_300, lowest: 24_200 },
    ]);
    expect(discounts.map((d) => d.id)).toEqual(['quantity-5', id]);
  });

  test('a discount in one currency is told on the page, and takes nothing in the other', async () => {
    czk('mix', 400_000);
    const id = await add({ value: { kind: 'amount', amounts: { CZK: 20_000 } }, application: 'offer' });
    cookies.values.set('__Host-discounts', `${id}.`);
    const { lists, discounts, taken } = await page(mix);
    expect(lists.map(({ rows }) => rows.libor![0]!.discounts.length)).toEqual([1, 0]);
    expect(discounts.map((d) => d.id)).toContain(id);
    expect(taken.map((d) => d.id)).toEqual([id]);
  });
});

describe('the booking of a recording', () => {
  const BOTH: RecordingEntry[] = [
    { kind: 'block', currency: 'CZK', amount: 320_000 },
    { kind: 'block', currency: 'EUR', amount: 13_500 },
    { kind: 'day', currency: 'CZK', amount: 640_000 },
    { kind: 'day', currency: 'EUR', amount: 27_000 },
    { kind: 'hour', currency: 'CZK', amount: 80_000 },
    { kind: 'hour', currency: 'EUR', amount: 3_500 },
  ];
  const set = async (entries: RecordingEntry[], at = NOW - 2 * DAY) => {
    const store = new RecordingRepository(db, () => at);
    expect(await store.update((await store.read()).revision, entries)).toEqual({ ok: true });
  };
  const book = (path = '/recording/book') => page(recording, path);

  test('has the block and the day in both currencies, with VAT, and nobody to choose', async () => {
    await set(BOTH);
    const { lists, currency, engineers } = await book('/cs/recording/book');
    expect(currency).toBe('CZK');
    expect((await book()).currency).toBe('EUR');
    expect(engineers).toEqual([]);
    expect(lists.map(({ rows }) => Object.fromEntries(Object.entries(rows).map(([kind, own]) => [kind, own.map(({ total }) => total)])))).toEqual([
      { block: [387_200], day: [774_400], anyone: [387_200] },
      { block: [16_335], day: [32_670], anyone: [16_335] },
    ]);
    expect(lists[0]!.rows.block![0]).toEqual({ total: 387_200, net: 320_000, vat: 67_200, each: 387_200, discounts: [] });
    expect(lists.map(({ prepared }) => prepared)).toEqual([{}, {}]);
  });

  test('has only what is sold: a kind without a price is missing, and an hour alone is no booking here', async () => {
    await set(BOTH.filter(({ kind, currency }) => kind === 'day' || currency === 'EUR'));
    expect((await book()).lists.map(({ rows }) => Object.keys(rows))).toEqual([['day', 'anyone'], ['block', 'day', 'anyone']]);
    await set(BOTH.filter(({ kind }) => kind === 'hour'));
    expect((await book()).lists).toEqual([]);
  });

  test('takes a discount for recording, and names the lowest price of the session before it', async () => {
    // Cheaper for a day within the thirty days before the discount; one of them was typed with VAT.
    await set([{ kind: 'block', currency: 'EUR', amount: 15_000, withVat: true }, ...BOTH.slice(2)], NOW - 5 * DAY);
    await set(BOTH, NOW - 4 * DAY);
    const id = await add({ services: ['recording'] });
    await add({ services: ['mix'] });
    const { prices, discounts } = await book();
    expect(discounts.map((discount) => discount.id)).toEqual([id]);
    expect(prices.rows.block![0]).toMatchObject({ before: 16_335, total: 13_068, discounts: [{ id, amount: 3_267 }], lowest: 15_000 });
    expect(prices.rows.day![0]!.lowest).toBe(32_670);
    expect(prices.rows.anyone![0]!.lowest).toBe(15_000);
  });

  test('has the studio without a technician as its own way, whose lowest price is never taken for the other', async () => {
    const rental: RecordingEntry[] = [
      { kind: 'rental-block', currency: 'EUR', amount: 7_500 },
      { kind: 'rental-day', currency: 'EUR', amount: 15_000 },
    ];
    await set([...BOTH, ...rental]);
    await add({ services: ['recording'] });
    const { rows } = (await book()).prices;
    expect(Object.fromEntries(Object.entries(rows).map(([kind, own]) => [kind, [own[0]!.before, own[0]!.lowest]]))).toEqual({
      block: [16_335, 16_335],
      day: [32_670, 32_670],
      anyone: [16_335, 16_335],
      'rental-block': [9_075, 9_075],
      'rental-day': [18_150, 18_150],
      'rental-anyone': [9_075, 9_075],
    });
  });

  test('sells the rental alone, with its discount', async () => {
    await set([{ kind: 'rental-day', currency: 'EUR', amount: 15_000 }]);
    const id = await add({ services: ['recording'] });
    const { lists, prices } = await book();
    expect(lists.map(({ rows }) => Object.keys(rows))).toEqual([['rental-day', 'rental-anyone']]);
    expect(prices.rows['rental-day']![0]!.discounts.map((discount) => discount.id)).toEqual([id]);
  });

  test('fails with a 503 when the prices cannot be read', async () => {
    db.sqlite.run('DROP TABLE recording_prices');
    await expect(book()).rejects.toMatchObject({ status: 503 });
  });

  test('has the code field too', async () => {
    env.CODE_LIMITER = { limit: async () => ({ success: true }) };
    await set(BOTH);
    const id = await add({ services: ['recording'], application: 'code', code: 'STUDIO-10' });
    const body = new FormData();
    body.set('code', 'STUDIO-10');
    const url = new URL('https://studio.example/recording/book');
    await expect(recording.actions.code!({ request: new Request(url, { method: 'POST', body }), cookies, url } as never)).rejects.toMatchObject({ status: 303, location: '/recording/book#discounts' });
    const rental = new URL('https://studio.example/recording/book?/code&rental');
    await expect(recording.actions.code!({ request: new Request(rental, { method: 'POST', body }), cookies, url: rental } as never)).rejects.toMatchObject({ location: '/recording/book?rental#discounts' });
    expect((await book()).prices.rows.block![0]!.discounts.map((discount) => discount.id)).toEqual([id]);
  });
});

describe('the code field', () => {
  const type = async (code: string | undefined, route: typeof mix | typeof mastering = mix) => {
    const request = new Request('https://studio.example/cs/mix/order?/code', { method: 'POST', headers: { 'cf-connecting-ip': '192.0.2.1' }, body: new URLSearchParams(code === undefined ? {} : { code }) });
    return Promise.resolve(route.actions.code!({ request, cookies, url: new URL(request.url) } as never)).then(
      (value) => value as unknown as { status: number; data: unknown; location?: string },
      (thrown: unknown) => thrown as { status: number; data?: unknown; location: string },
    );
  };
  const keys: string[] = [];
  beforeEach(() => {
    keys.length = 0;
    env.CODE_LIMITER = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: true }) };
  });

  test('takes the discount, tells the browser only its id, and the page then has it', async () => {
    const id = await add({ application: 'code', code: 'SPRING-26' });
    expect(await type(' spring-26 ')).toMatchObject({ status: 303, location: '/cs/mix/order#discounts' });
    expect(cookies.values.get('__Host-discounts')).toBe(`.${id}`);
    expect(cookies.options).toEqual({ path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 2_592_000 });
    expect(keys).toEqual(['192.0.2.1']);
    const data = await page(mix);
    expect(data.prices.rows.libor![0]).toMatchObject({ before: 24_200, total: 19_360 });
    expect(JSON.stringify(data)).not.toContain('SPRING');
    // The other page says it was taken, though it takes nothing off there.
    expect(await page(mastering)).toMatchObject({ taken: [{ id }], prices: { discounts: [{ id: 'quantity-5' }] } });
  });

  test('takes none that no order can use', async () => {
    await add({ application: 'code', code: 'CROWNS-1', value: { kind: 'amount', amounts: { CZK: 20_000 } } });
    expect(await type('CROWNS-1')).toMatchObject({ status: 400, data: { code: 'unknown' } });
    expect(cookies.values.size).toBe(0);
  });

  test('keeps the offer taken before', async () => {
    cookies.values.set('__Host-discounts', 'first-order.');
    const id = await add({ application: 'code', code: 'SPRING-26' });
    await type('SPRING-26');
    expect(cookies.values.get('__Host-discounts')).toBe(`first-order.${id}`);
  });

  test('answers a wrong code and one that no longer applies alike', async () => {
    await add({ application: 'code', code: 'ENDED-1', validFrom: 0, validTo: NOW - 1 });
    await add({ application: 'code', code: 'LATER-1', validFrom: NOW + DAY });
    const off = await add({ application: 'code', code: 'OFF-123' });
    await new DiscountRepository(db).setActive(off, 0, false);
    for (const code of ['NOTHING-1', 'ENDED-1', 'LATER-1', 'OFF-123', 'first-order', '', undefined]) expect(await type(code)).toMatchObject({ status: 400, data: { code: 'unknown' } });
    expect(cookies.values.size).toBe(0);
  });

  test('limits the tries, before the database is asked, and takes no code without the limit', async () => {
    await add({ application: 'code', code: 'SPRING-26' });
    env.CODE_LIMITER = { limit: async () => ({ success: false }) };
    env.DB = undefined;
    expect(await type('SPRING-26')).toMatchObject({ status: 429, data: { code: 'rate' } });
    env.DB = db;
    env.CODE_LIMITER = undefined;
    expect(await type('SPRING-26')).toMatchObject({ status: 503, data: { code: 'failed' } });
    expect(cookies.values.size).toBe(0);
  });
});

test('the limit has a namespace of its own, in the previews too', async () => {
  const config = await Bun.file(new URL('../../../wrangler.jsonc', import.meta.url)).text();
  const ids = [...config.matchAll(/"name": "(\w+)",\s*"namespace_id": "(\d+)"/g)].map(([, name, id]) => `${name} ${id}`);
  expect(ids).toEqual(['CONTACT_LIMITER 1003', 'CODE_LIMITER 1005', 'CONTACT_LIMITER 1004', 'CODE_LIMITER 1006']);
});
