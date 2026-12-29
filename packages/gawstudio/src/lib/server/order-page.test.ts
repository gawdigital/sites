import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { CatalogueRepository } from './db/index.ts';
import { memoryD1 } from './db/testing.ts';
import type { MemoryD1 } from './db/testing.ts';

// The Worker's bindings, as the routes get them; a test sets the database.
const env: { DB?: unknown } = {};
mock.module('cloudflare:workers', () => ({ env }));

// The routes themselves, not only what they call.
const mix = await import('../../routes/[[lang=locale]]/mix/order/+page.server.ts');
const mastering = await import('../../routes/[[lang=locale]]/mastering/order/+page.server.ts');

const failures = spyOn(console, 'error').mockImplementation(() => {});
afterAll(() => failures.mockRestore());

const load = async (route: typeof mix | typeof mastering) => {
  const headers: Record<string, string> = {};
  const data = await route.load({ setHeaders: (more: Record<string, string>) => Object.assign(headers, more) } as never);
  return { ...(data as { offer: { engineers: { id: string; name: string; price: number }[]; from?: number } }), headers };
};

let db: MemoryD1;
beforeEach(() => {
  db = memoryD1();
  env.DB = db;
});

describe('the order pages', () => {
  test('are rendered on request, and not kept by a browser', async () => {
    expect([mix.prerender, mastering.prerender]).toEqual([false, false]);
    expect((await load(mix)).headers).toEqual({ 'cache-control': 'no-cache' });
  });

  test('take names and prices from the database, as it is now', async () => {
    const catalogue = new CatalogueRepository(db);
    const names = async (route: typeof mix | typeof mastering) => (await load(route)).offer.engineers.map((e) => `${e.name} ${e.price}`);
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
    expect((await load(mix)).offer.from).toBe(12_345);
  });

  test('have no price at all when nobody offers the service', async () => {
    db.sqlite.run('UPDATE technicians SET active = 0');
    expect((await load(mix)).offer).toEqual({ currency: 'EUR', engineers: [] } as never);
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
