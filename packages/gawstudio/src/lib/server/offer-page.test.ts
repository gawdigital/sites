import { beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { DiscountRepository } from './db/index.ts';
import type { DiscountDetails } from './db/index.ts';
import { memoryD1 } from './db/testing.ts';
import type { MemoryD1 } from './db/testing.ts';
import type { OfferPageData } from './offer-page.ts';

const env: { DB?: unknown } = {};
mock.module('cloudflare:workers', () => ({ env, waitUntil: () => {} }));
const route = await import('../../routes/[[lang=locale]]/offer/+page.server.ts');

const NOW = Date.now();
const DAY = 24 * 3_600_000;
let db: MemoryD1;
let cookies: Map<string, string>;
beforeEach(() => {
  db = memoryD1();
  env.DB = db;
  cookies = new Map();
});

const jar = () => ({ get: (name: string) => cookies.get(name), set: (name: string, value: string) => void cookies.set(name, value) });
const load = async () => {
  const headers: Record<string, string> = {};
  const data = (await route.load({ cookies: jar(), setHeaders: (more: object) => Object.assign(headers, more) } as never)) as OfferPageData;
  return { id: data.offer?.id, taken: data.taken, headers, data };
};
const take = async (offer: string, path = '/de/offer') => {
  const request = new Request(`https://studio.example${path}`, { method: 'POST', body: new URLSearchParams({ offer }) });
  return Promise.resolve(route.actions.default!({ request, cookies: jar(), url: new URL(request.url) } as never)).then(
    (value) => value as unknown as { status: number },
    (thrown: unknown) => thrown as { status: number },
  );
};
const add = async (over: Partial<DiscountDetails>): Promise<string> => {
  const base: DiscountDetails = { names: { en: 'Sale', de: 'Aktion', cs: 'Akce' }, value: { kind: 'percent', rateBp: 2000 }, application: 'offer', audience: 'everyone', validFrom: NOW - DAY, validTo: NOW + DAY, services: ['mix'], requires: [], firstOrder: false, stackable: false, customers: [] };
  const result = await new DiscountRepository(db).add({ ...base, ...over });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.id;
};

describe('the offer page', () => {
  test('is rendered on request, and shows the standing offer until it is taken', async () => {
    expect(route.prerender).toBe(false);
    expect(await load()).toMatchObject({ id: 'first-order', taken: false, headers: { 'cache-control': 'no-cache' } });
    expect(await take('first-order')).toMatchObject({ status: 303, location: '/de/offer' });
    expect(cookies.get('__Host-discounts')).toBe('first-order.');
    expect(await load()).toMatchObject({ id: 'first-order', taken: true, headers: { 'cache-control': 'private, no-store' } });
  });

  test('shows a running campaign instead, to be taken or applying by itself', async () => {
    const campaign = await add({});
    expect(await load()).toMatchObject({ id: campaign, taken: false });
    const sooner = await add({ application: 'automatic', validTo: NOW + DAY / 2 });
    expect(await load()).toMatchObject({ id: sooner, taken: true });
  });

  test('is never about an amount in crowns for what is sold in euros, and names only the services that have it', async () => {
    const value = { kind: 'amount', amounts: { CZK: 20_000 } } as const;
    const dead = await add({ value });
    expect(await load()).toMatchObject({ id: 'first-order' });
    expect(await take(dead)).toMatchObject({ status: 409 });
    const recording = await add({ value, services: ['mix', 'recording'] });
    expect(await load()).toMatchObject({ id: recording, data: { offer: { services: ['recording'] } } });
  });

  test('is about an amount in crowns once somebody has a price in crowns', async () => {
    const id = await add({ value: { kind: 'amount', amounts: { CZK: 20_000 } } });
    expect(await load()).toMatchObject({ id: 'first-order' });
    db.sqlite.run("INSERT INTO technician_prices (technician_id, service, currency, amount) VALUES ('libor', 'mix', 'CZK', 400000)");
    expect(await load()).toMatchObject({ id });
    expect(await take(id)).toMatchObject({ status: 303 });
  });

  test('takes no other than the current one', async () => {
    const campaign = await add({});
    for (const id of ['first-order', 'quantity-5', '', 'nobody']) expect(await take(id)).toMatchObject({ status: 409, data: { changed: true } });
    expect(cookies.size).toBe(0);
    expect(await take(campaign)).toMatchObject({ status: 303 });
  });

  test('never shows a discount with a code or for chosen customers', async () => {
    await new DiscountRepository(db).setActive('first-order', 0, false);
    const code = await add({ application: 'code', code: 'SECRET-1' });
    const chosen = await add({ application: 'automatic', audience: 'customers', customers: ['name@example.com'] });
    await add({ validFrom: NOW + DAY, validTo: NOW + 2 * DAY });
    const { data } = await load();
    expect(data).toEqual({ taken: false });
    for (const id of [code, chosen]) expect(await take(id)).toMatchObject({ status: 409 });
  });

  test('is a 503 when the database cannot be read', async () => {
    const failures = spyOn(console, 'error').mockImplementation(() => {});
    env.DB = undefined;
    await expect(load()).rejects.toMatchObject({ status: 503 });
    expect(await take('first-order')).toMatchObject({ status: 503 });
    failures.mockRestore();
  });
});

test('the card on the prerendered pages leads here and says nothing of the offer', async () => {
  const card = await Bun.file(new URL('../Sale.svelte', import.meta.url)).text();
  expect(card).toContain('PAGES.offer.route');
  expect(card).not.toContain('server/');
});
