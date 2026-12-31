import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { ActionFailure } from '@sveltejs/kit';

import en from '../../translations/admin/en.json';
import { ACCESS_HEADER } from '../auth/index.ts';
import { accessClaims, AUDIENCE, CERTS, signer, TEAM_DOMAIN } from '../auth/testing.ts';
import type { Signer } from '../auth/testing.ts';
import { CatalogueRepository, RecordingRepository } from '../db/index.ts';
import { memoryD1 } from '../db/testing.ts';
import type { MemoryD1 } from '../db/testing.ts';
import { quote, RECORDING_KINDS } from '../orders/index.ts';
import { CNB_DAILY } from './cnb.ts';
import type { RecordingData, RecordingFailure } from './recording.ts';

// The route itself, as in `page.test.ts`; here the bank answers.
const env: { DB?: unknown } = {};
mock.module('cloudflare:workers', () => ({ env, waitUntil: () => {} }));
mock.module('$app/env/private', () => ({ ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUDIENCE }));
const route = await import('../../../routes/admin/recording/+page.server.ts');

let key: Signer;
let db: MemoryD1;
let recording: RecordingRepository;
let asked: string[];
const warnings = spyOn(console, 'warn').mockImplementation(() => {});
const network = spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
  asked.push(url);
  if (url === CERTS) return Response.json({ keys: [key.jwk] });
  if (url === CNB_DAILY) return Response.json({ rates: [{ currencyCode: 'EUR', amount: 1, rate: 25, validFor: '2026-12-29' }] });
  throw new Error(`unexpected request to ${url}`);
}) as never);
afterAll(() => {
  warnings.mockRestore();
  network.mockRestore();
});
beforeAll(async () => {
  key = await signer('key-1');
});
beforeEach(() => {
  asked = [];
  db = memoryD1();
  recording = new RecordingRepository(db);
  env.DB = db;
  mock.module('$app/env/private', () => ({ ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUDIENCE }));
});

const eventOf = async (path: string, fields?: Record<string, string>, jwt?: string) => {
  const url = new URL(path, 'https://studio.example');
  const headers = { [ACCESS_HEADER]: jwt ?? (await key.sign(accessClaims(Date.now()))) };
  return { url, request: new Request(url, fields ? { method: 'POST', headers, body: new URLSearchParams(fields) } : { headers }) } as never;
};
const load = async (path = '/admin/recording') => (await route.load(await eventOf(path))) as RecordingData;
/** What `save` gives back, or throws: its redirect. */
const save = async (fields: Record<string, string>, jwt?: string) => {
  const event = await eventOf('/admin/recording?/save', fields, jwt);
  return Promise.resolve(route.actions.save!(event)).then(
    (value) => value as unknown as ActionFailure<RecordingFailure> & { location?: string },
    (thrown: unknown) => thrown as ActionFailure<RecordingFailure> & { location?: string },
  );
};
const STORED = { 'price:block:CZK': '3200', 'price:day:CZK': '6400', 'price:hour:CZK': '800' };

test('nobody without a token comes in, the database and the bank untouched', async () => {
  expect(Object.keys(route.actions)).toEqual(['save']);
  expect(route.prerender).toBe(false);
  const before = await recording.read();
  const bad = await key.sign({ ...accessClaims(Date.now()), aud: ['b'.repeat(64)] });
  for (const jwt of ['', bad]) {
    expect(await save({ ...STORED, 'price:block:CZK': '1', revision: '0' }, jwt)).toMatchObject({ status: 403 });
    const event = await eventOf('/admin/recording', undefined, jwt);
    await expect(Promise.resolve(route.load(event))).rejects.toMatchObject({ status: 403 });
  }
  expect(asked).not.toContain(CNB_DAILY);
  expect(await recording.read()).toEqual(before);
});

test('shows what is stored, what is missing, and the hint in the other list', async () => {
  const data = await load();
  expect(data.prices[0]).toEqual({ item: 'block', amounts: [{ currency: 'CZK', net: 320_000, gross: 387_200, withVat: false }], missing: ['EUR'] });
  expect(data.kinds.map(({ item }) => item)).toEqual([...RECORDING_KINDS]);
  expect(data.typed.values).toMatchObject({ 'price:block:CZK': '3200', 'price:block:EUR': '' });
  expect(data.typed.hints).toEqual({ 'price:block:EUR': { price: 320_000, here: 12_800 }, 'price:day:EUR': { price: 640_000, here: 25_600 }, 'price:hour:EUR': { price: 80_000, here: 3_200 } });
  expect(data).toMatchObject({ revision: 0, rate: { rate: 25_000, day: '2026-12-29' }, done: false });
});

test('saves both lists, and the quote goes by them, exactly as typed with VAT', async () => {
  expect(await save({ ...STORED, vat: 'on', 'price:block:EUR': '149.90', revision: '0' })).toMatchObject({ status: 303, location: '/admin/recording?done' });
  const data = await load('/admin/recording?done');
  expect(data).toMatchObject({ revision: 1, done: true, typed: { values: { vat: 'on', 'price:block:EUR': '149.90' } } });
  expect(data.prices[0]!.missing).toEqual([]);
  const catalogue = await new CatalogueRepository(db).read();
  expect(quote(catalogue, { currency: 'EUR', recording: [{ type: 'block' }] }, { now: 0 })).toMatchObject({ ok: true, quote: { total: 14_990 } });
  expect(quote(catalogue, { currency: 'CZK', recording: [{ type: 'block' }] }, { now: 0 })).toMatchObject({ ok: true, quote: { total: 320_000 } });
});

test('gives a refused form back as typed, with its own revision, and writes nothing', async () => {
  const answer = await save({ ...STORED, 'price:day:EUR': '12.345', 'price:hour:EUR': '0', revision: '0' });
  expect(answer).toMatchObject({ status: 400, data: { reason: 'invalid', revision: 0, typed: { values: { 'price:day:EUR': '12.345' } }, errors: { 'price:day:EUR': 'price', 'price:hour:EUR': 'price' } } });
  expect((await recording.read()).revision).toBe(0);
});

test('tells the second of two editors, and one without a readable revision', async () => {
  await save({ ...STORED, 'price:day:CZK': '7000', revision: '0' });
  for (const revision of ['0', '', 'x', '-1']) expect(await save({ ...STORED, revision })).toMatchObject({ status: 409, data: { reason: 'conflict', typed: { values: STORED } } });
  expect((await recording.read()).prices.day).toEqual({ CZK: 700_000 });
});

test('saves the deposit of the rental with the prices, without VAT; empty takes none', async () => {
  expect(await load()).toMatchObject({ deposit: { CZK: 1_000_000, EUR: 40_000 }, typed: { values: { 'deposit:CZK': '10000', 'deposit:EUR': '400' } } });
  expect(await save({ ...STORED, vat: 'on', 'deposit:CZK': '12 500,50', 'deposit:EUR': '', revision: '0' })).toMatchObject({ status: 303 });
  expect((await recording.read()).deposit).toEqual({ CZK: 1_250_050 });
  expect(await save({ ...STORED, 'deposit:CZK': '0', 'deposit:EUR': 'x', revision: '1' })).toMatchObject({ status: 400, data: { errors: { 'deposit:CZK': 'price', 'deposit:EUR': 'price' }, typed: { values: { 'deposit:EUR': 'x' } } } });
  expect(await recording.read()).toMatchObject({ deposit: { CZK: 1_250_050 }, revision: 1 });
});

test('a form from before the deposit leaves it as it is', async () => {
  expect(await save({ ...STORED, revision: '0' })).toMatchObject({ status: 303 });
  expect(await recording.read()).toMatchObject({ deposit: { CZK: 1_000_000, EUR: 40_000 }, revision: 1 });
  // Refused, it comes back with the one that is stored, so that saving it again does not take it away either.
  const kept = { typed: { values: { 'deposit:CZK': '10000', 'deposit:EUR': '400' } } };
  expect(await save({ ...STORED, revision: '0' })).toMatchObject({ status: 409, data: kept });
  expect(await save({ ...STORED, 'price:block:CZK': 'x', revision: '1' })).toMatchObject({ status: 400, data: kept });
});

test('every kind has its words', () => {
  for (const kind of RECORDING_KINDS) expect(Object.keys(en)).toContain(`kind_${kind}`);
});
