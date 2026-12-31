import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { ActionFailure } from '@sveltejs/kit';

import { ACCESS_HEADER } from '../auth/index.ts';
import { accessClaims, AUDIENCE, CERTS, signer, TEAM_DOMAIN } from '../auth/testing.ts';
import type { Signer } from '../auth/testing.ts';
import { CatalogueRepository, discountProblems, DiscountRepository } from '../db/index.ts';
import type { DiscountProblem, DiscountRecord } from '../db/index.ts';
import { memoryD1 } from '../db/testing.ts';
import type { MemoryD1 } from '../db/testing.ts';
import { APPLICATIONS, AUDIENCES, quote } from '../orders/index.ts';
import en from '../../translations/discounts/en.json';
import { discountDetailsOf, discountValuesFrom, fieldProblemsOf, KINDS, momentOf, wallClockOf } from './discount-form.ts';
import type { DiscountsData, DiscountsFailure } from './discounts.ts';
import { randomCode, templateOf, TEMPLATES } from './templates.ts';

// The route itself, as in `page.test.ts`.
const env: { DB?: unknown } = {};
mock.module('cloudflare:workers', () => ({ env, waitUntil: () => {} }));
const secrets = (ACCESS_TEAM_DOMAIN: string | undefined, ACCESS_AUD: string | undefined) => void mock.module('$app/env/private', () => ({ ACCESS_TEAM_DOMAIN, ACCESS_AUD }));
secrets(undefined, undefined);
const route = await import('../../../routes/admin/discounts/+page.server.ts');

const NOW = Date.now();
const DAY = 24 * 3_600_000;
let key: Signer;
let rogue: Signer;
let reads: number;
let db: MemoryD1;
let discounts: DiscountRepository;

const warnings = spyOn(console, 'warn').mockImplementation(() => {});
const network = spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
  if (url !== CERTS) throw new Error(`unexpected request to ${url}`);
  return Response.json({ keys: [key.jwk] });
}) as never);
afterAll(() => {
  warnings.mockRestore();
  network.mockRestore();
});
beforeAll(async () => {
  [key, rogue] = await Promise.all([signer('key-1'), signer('key-1')]);
});
beforeEach(() => {
  warnings.mockClear();
  db = memoryD1();
  discounts = new DiscountRepository(db);
  reads = 0;
  env.DB = { prepare: (sql: string) => (reads++, db.prepare(sql)), batch: (statements: never) => db.batch(statements) };
  secrets(TEAM_DOMAIN, AUDIENCE);
});

const token = (claims: Record<string, unknown> = {}, by = key) => by.sign({ ...accessClaims(Date.now()), ...claims });
function eventOf(path: string, jwt: string | undefined, fields?: Record<string, string>) {
  const url = new URL(path, 'https://studio.example');
  const headers: Record<string, string> = jwt === undefined ? {} : { [ACCESS_HEADER]: jwt };
  const body = fields && new URLSearchParams(fields);
  return { url, request: new Request(url, body ? { method: 'POST', headers, body } : { headers }) } as never;
}
const load = async (query = '') => (await route.load(eventOf(`/admin/discounts${query}`, await token()))) as DiscountsData;
const act = async (action: keyof typeof route.actions, fields: Record<string, string>, query = `?/${action}`) => route.actions[action]!(eventOf(`/admin/discounts${query}`, await token(), fields));
const thrown = async (promise: Promise<unknown>) =>
  promise.then(
    (value) => {
      throw new Error(`nothing thrown, but ${JSON.stringify(value)}`);
    },
    (reason: unknown) => reason as { status: number; location?: string; body?: unknown },
  );
const refused = async (promise: Promise<unknown>) => (await promise) as ActionFailure<DiscountsFailure>;

/** A form as the browser sends it. */
const SALE = { name_cs: 'Akce', name_en: 'Sale', name_de: 'Aktion', kind: 'percent', rate: '20', application: 'automatic', audience: 'everyone', 'service:mix': 'on', stackable: 'on' };
const added = async (fields: Record<string, string> = SALE): Promise<DiscountRecord> => {
  const before = (await discounts.all()).map(({ id }) => id);
  expect(await thrown(act('add', fields))).toMatchObject({ status: 303, location: '/admin/discounts?done=added' });
  return (await discounts.all()).find(({ id }) => !before.includes(id))!;
};
describe('who may come in', () => {
  for (const [what, make] of [
    ['no token', async () => undefined],
    ['another application’s token', () => token({ aud: ['b'.repeat(64)] })],
    ['a token signed by somebody else', () => token({}, rogue)],
  ] as [string, () => Promise<string | undefined>][]) {
    test(`${what} is a 403 for the page and for every action, with the database untouched`, async () => {
      const jwt = await make();
      const before = await discounts.all();
      const first = { id: 'first-order', revision: '0' };
      const requests: Record<string, () => Promise<unknown>> = {
        load: async () => route.load(eventOf('/admin/discounts', jwt)),
        add: async () => route.actions.add!(eventOf('/admin/discounts?/add', jwt, SALE)),
        save: async () => route.actions.save!(eventOf('/admin/discounts?edit=first-order&/save', jwt, { ...SALE, revision: '0' })),
        switch: async () => route.actions.switch!(eventOf('/admin/discounts?/switch', jwt, { ...first, active: 'off' })),
        remove: async () => route.actions.remove!(eventOf('/admin/discounts?/remove', jwt, first)),
      };
      expect(Object.keys(requests).sort()).toEqual([...Object.keys(route.actions), 'load'].sort());
      for (const request of Object.values(requests)) expect(await thrown(request())).toMatchObject({ status: 403, body: { message: 'Forbidden' } });
      expect(reads).toBe(0);
      expect(await discounts.all()).toEqual(before);
    });
  }

  test('the page is never prerendered', () => expect(route.prerender).toBe(false));
});

describe('the page', () => {
  test('lists every discount with its state, and which is on the offer page', async () => {
    const [ended, planned] = [await added({ ...SALE, from: '2026-01-01T00:00', to: '2026-02-01T00:00' }), await added({ ...SALE, from: wallClockOf(NOW + DAY) })];
    await thrown(act('switch', { id: planned.id, revision: '0', active: 'off' }));
    await thrown(act('switch', { id: planned.id, revision: '1', active: 'on' }));
    await thrown(act('switch', { id: 'quantity-5', revision: '0', active: 'off' }));
    const { discounts: list } = await load();
    expect(list.map(({ id, state, offered }) => [id, state, offered])).toEqual([
      ['quantity-5', 'off', false],
      ['first-order', 'running', true],
      [ended.id, 'ended', false],
      [planned.id, 'planned', false],
    ]);
    // A timed one takes the offer page over.
    const timed = await added({ ...SALE, to: wallClockOf(NOW + DAY) });
    expect((await load()).discounts.filter(({ offered }) => offered).map(({ id }) => id)).toEqual([timed.id]);
  });

  test('tells how many the customers are, never who', async () => {
    await added({ ...SALE, audience: 'customers', customers: 'name@example.com\nother@example.com' });
    const data = await load();
    expect(data.discounts.at(-1)!.customers).toBe(2);
    expect(JSON.stringify(data)).not.toContain('@example.com');
  });

  test('opens the form of the one named with what is stored, and refuses an unknown one', async () => {
    const data = await load('?edit=first-order');
    expect(data.editing).toEqual({ id: 'first-order', revision: 0, active: true, used: 0 });
    expect(data.values).toMatchObject({ name_cs: 'Sleva na první objednávku', kind: 'percent', rate: '10', application: 'offer', first_order: 'on', customer_limit: '1', from: '2026-01-01T00:00', to: '' });
    // It was open to everybody, so there is no way to a code.
    expect(data.choices.applications).toEqual(['automatic', 'offer']);
    expect((await thrown(load('?edit=nobody'))).status).toBe(404);
  });

  test('starts a new one from the template named', async () => {
    expect((await load()).values).toMatchObject({ kind: 'percent', application: 'automatic', audience: 'everyone' });
    expect(await load('?new=personal')).toMatchObject({ template: 'personal', values: { application: 'code', audience: 'customers', customer_limit: '1', total_limit: '1' } });
    expect(await load('?new=nonsense')).not.toHaveProperty('template');
  });
});

describe('the templates', () => {
  test.each([...TEMPLATES])('%p can be added as it is, but for the customers only the owner knows', async (template) => {
    const { values } = await load(`?new=${template}`);
    const missing = ['personal', 'customer'].includes(template);
    if (missing) expect((await refused(act('add', values))).data.problems).toEqual({ customers: { error: 'customers_empty' } });
    const stored = await added(missing ? { ...values, customers: 'Name@Example.com' } : values);
    expect(stored).toMatchObject({ active: true, customers: missing ? ['name@example.com'] : [] });
    // Its code is random every time.
    if (values.code) expect((await load(`?new=${template}`)).values.code).not.toBe(values.code);
  });

  test('a campaign ends at midnight, two weeks after today', () => {
    const { validTo } = templateOf('campaign', Date.parse('2027-03-20T15:30:00+01:00'));
    // Over the change to summer time.
    expect(new Date(validTo!).toISOString()).toBe('2027-04-03T22:00:00.000Z');
  });

  test('a random code is one the form takes', () => {
    for (let i = 0; i < 200; i++) expect(randomCode()).toMatch(/^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/);
  });
});

describe('the actions', () => {
  test('add a discount from its fields, and prices follow', async () => {
    const stored = await added({ ...SALE, min_tracks: '2', min_czk: '1 000', min_eur: '40,50', 'requires:mastering': 'on', application: 'offer', first_order: 'on', customer_limit: '1', total_limit: '50', from: '2026-01-01T00:00', to: wallClockOf(NOW + DAY) });
    expect(stored).toMatchObject({
      names: { cs: 'Akce', en: 'Sale', de: 'Aktion' },
      value: { kind: 'percent', rateBp: 2000 },
      services: ['mix'],
      requires: ['mastering'],
      minTracks: 2,
      minAmount: { CZK: 100_000, EUR: 4_050 },
      firstOrder: true,
      customerLimit: 1,
      totalLimit: 50,
      stackable: true,
      validFrom: Date.parse('2026-01-01T00:00:00+01:00'),
    });
    await added();
    const result = quote(await new CatalogueRepository(db).read(), { currency: 'EUR', tracks: [{ service: 'mix', technician: 'libor', tracks: 1 }] }, { now: NOW });
    expect(result).toMatchObject({ ok: true, quote: { total: 19_360 } });
  });

  test('leave out what the chosen kind does not have', async () => {
    const stored = await added({ ...SALE, kind: 'tiers', 'tier:3': '3', 'tier:10': '7,5', amount: 'nonsense', code: 'IGNORED-1', customers: 'nobody' });
    expect(stored.value).toEqual({ kind: 'tiers', tiers: [{ minTracks: 3, rateBp: 300 }, { minTracks: 10, rateBp: 750 }] });
    expect(stored).not.toHaveProperty('code');
    expect(stored.customers).toEqual([]);
  });

  test('give a refused form back as it was typed, every field with its problem', async () => {
    await added({ ...SALE, application: 'code', code: 'spring-26' });
    const fields = { name_en: 'Sale', kind: 'percent', rate: '120', application: 'code', code: 'Spring-26', audience: 'customers', customers: 'name@example.com, nobody', from: '2027-02-01T00:00', to: '2027-01-01T00:00', min_eur: 'x', total_limit: '0' };
    const { status, data } = await refused(act('add', fields));
    expect(status).toBe(400);
    expect(data).toMatchObject({ form: 'discount', reason: 'invalid', values: fields });
    expect(data.problems).toEqual({
      name_cs: { error: 'name_empty' },
      name_de: { error: 'name_empty' },
      rate: { error: 'rate' },
      code: { error: 'code_taken' },
      customers: { error: 'customers_format', at: 'nobody' },
      to: { error: 'order' },
      services: { error: 'services' },
      min_eur: { error: 'amount' },
      total_limit: { error: 'count' },
    });
    expect(await discounts.all()).toHaveLength(3);
  });

  test('refuse a discount no order could ever have, each at the field to change', async () => {
    const problems = async (fields: Record<string, string>) => (await refused(act('add', { ...SALE, ...fields }))).data.problems;
    expect(await problems({ first_order: 'on' })).toEqual({ first_order: { error: 'first_automatic' } });
    expect(await problems({ 'requires:recording': 'on', 'requires:mix': 'on' })).toEqual({ requires: { error: 'requires_never' } });
    expect(await problems({ 'service:mix': '', 'service:recording': 'on', min_tracks: '2' })).toEqual({ min_tracks: { error: 'songs_never' } });
    expect(await problems({ 'service:mix': '', 'service:recording': 'on', kind: 'tiers', 'tier:3': '5' })).toEqual({ tiers: { error: 'songs_never' } });
    expect(await problems({ kind: 'amount', amount_czk: '500', min_eur: '50' })).toEqual({ min_czk: { error: 'min_missing' } });
    expect(await problems({ kind: 'amount', amount_czk: '500', amount_eur: '20', min_czk: '1000' })).toEqual({ min_eur: { error: 'min_missing' } });
    expect(await problems({ kind: 'amount', amount_czk: '500', amount_eur: 'x' })).toEqual({ amount_eur: { error: 'amount' } });
    expect(await problems({ kind: 'amount' })).toEqual({ amount_czk: { error: 'amount' } });
    expect(await discounts.all()).toHaveLength(2);
  });

  test('refuse a choice the form does not give', async () => {
    for (const field of ['kind', 'application', 'audience']) expect((await thrown(act('add', { ...SALE, [field]: 'free' }))).status).toBe(400);
  });

  test('save the one the address names, and tell the second of two editors', async () => {
    const { id } = await added();
    const save = (fields: Record<string, string>) => act('save', { ...SALE, ...fields }, `?edit=${id}&/save`);
    expect(await thrown(save({ rate: '25', revision: '0' }))).toMatchObject({ status: 303, location: '/admin/discounts?done=saved' });
    const second = await refused(save({ rate: '30', revision: '0' }));
    expect(second).toMatchObject({ status: 409, data: { form: 'discount', reason: 'conflict', values: { rate: '30' } } });
    expect(second.data).not.toHaveProperty('revision');
    expect((await refused(save({ rate: '', revision: '0' }))).data).toMatchObject({ reason: 'invalid', revision: 0 });
    expect((await refused(save({ rate: '30' }))).status).toBe(409);
    expect((await discounts.all()).at(-1)).toMatchObject({ value: { rateBp: 2500 }, revision: 1 });
    expect((await thrown(act('save', { ...SALE, revision: '0' }, '?edit=nobody&/save'))).status).toBe(404);
  });

  test('never put an open discount behind a code', async () => {
    const { data } = await refused(act('save', { ...SALE, application: 'code', code: 'SPRING-26', revision: '0' }, '?edit=first-order&/save'));
    expect(data.problems).toEqual({ application: { error: 'application_fixed' } });
  });

  test('switch one off and on, and delete it only while no order has it', async () => {
    const { id } = await added();
    expect((await thrown(act('switch', { id, revision: '0', active: 'off' }))).location).toBe('/admin/discounts?done=off');
    expect(await refused(act('switch', { id, revision: '0', active: 'on' }))).toMatchObject({ status: 409, data: { form: 'switch', reason: 'conflict' } });
    expect(await refused(act('remove', { id, revision: '0' }))).toMatchObject({ status: 409, data: { form: 'remove', reason: 'conflict' } });
    expect((await thrown(act('remove', { id, revision: '1' }))).location).toBe('/admin/discounts?done=removed');
    expect((await discounts.all()).map((each) => each.id)).toEqual(['quantity-5', 'first-order']);
    for (const action of ['switch', 'remove'] as const) expect((await thrown(act(action, { id, revision: '1', active: 'on' }))).status).toBe(404);

    db.sqlite.run('PRAGMA foreign_keys = OFF');
    db.sqlite.run("INSERT INTO discount_uses (order_id, discount_id, used_at) VALUES ('order', 'first-order', 1)");
    expect(await refused(act('remove', { id: 'first-order', revision: '0' }))).toMatchObject({ status: 409, data: { form: 'remove', reason: 'used' } });
  });
});

describe('the form', () => {
  test('reads back exactly what it shows', async () => {
    const all = [...(await discounts.all()), ...TEMPLATES.map((template) => templateOf(template, Math.floor(NOW / 60_000) * 60_000)), { ...templateOf('coupon', 0), value: { kind: 'amount', amounts: { EUR: 19_950 } } as const, minTracks: 3, minAmount: { EUR: 1 }, totalLimit: 9 }, { ...templateOf('coupon', 0), value: { kind: 'amount', amounts: { CZK: 50_000, EUR: 2_000 } } as const }];
    for (const { id: _, active: _a, used: _u, inUse: _i, revision: _r, ...details } of all as DiscountRecord[]) expect(discountDetailsOf(discountValuesFrom(details as DiscountRecord))).toEqual(details);
  });

  test('has the studio’s clock, in summer and in winter', () => {
    expect(momentOf('2027-02-01T00:00')).toBe(Date.parse('2027-01-31T23:00:00Z'));
    expect(momentOf('2027-07-01T12:30:00')).toBe(Date.parse('2027-07-01T10:30:00Z'));
    expect(wallClockOf(Date.parse('2027-07-01T10:30:00Z'))).toBe('2027-07-01T12:30');
    for (const text of ['', 'x', '2027-02-30T00:00', '2027-02-01', '2027-02-01T25:00', '2027-02-01T00:00Z', '2027-02-01T00:00T']) expect(momentOf(text)).toBeNaN();
  });
});

test('every problem, choice, state and outcome has its words', () => {
  const every: DiscountProblem[] = [
    ...(['empty', 'long'] as const).flatMap((code) => [{ field: 'names', code, at: 'cs' } as const, { field: 'customers', code } as const]),
    { field: 'customers', code: 'format', at: 'nobody' },
    ...(['rate', 'tiers', 'amount', 'minTracks', 'customerLimit', 'totalLimit'] as const).map((field) => ({ field, code: 'number' }) as const),
    { field: 'minAmount', code: 'number', at: 'CZK' },
    { field: 'tiers', code: 'empty' },
    { field: 'amount', code: 'empty' },
    { field: 'services', code: 'empty' },
    { field: 'firstOrder', code: 'automatic' },
    ...(['requires', 'minTracks', 'tiers'] as const).map((field) => ({ field, code: 'never' }) as const),
    { field: 'minAmount', code: 'never', at: 'CZK' },
    ...(['format', 'taken'] as const).map((code) => ({ field: 'code', code }) as const),
    ...(['fixed', 'never'] as const).map((code) => ({ field: 'application', code }) as const),
    ...(['validFrom', 'validTo'] as const).map((field) => ({ field, code: 'format' }) as const),
    { field: 'validTo', code: 'order' },
  ];
  const names = [
    ...every.flatMap((problem) => Object.values(fieldProblemsOf([problem])).map(({ error }) => `error_${error}`)),
    ...KINDS.map((kind) => `kind_${kind}`),
    ...APPLICATIONS.map((application) => `application_${application}`),
    ...AUDIENCES.map((audience) => `audience_${audience}`),
    ...TEMPLATES.flatMap((template) => [`template_${template}`, `about_${template}`]),
    ...['off', 'planned', 'running', 'ended', 'spent'].map((state) => `state_${state}`),
    ...['added', 'saved', 'on', 'off', 'removed'].map((what) => `done_${what}`),
  ];
  for (const name of names) expect(Object.keys(en)).toContain(name);
  // No text of an error that cannot come up.
  for (const name of Object.keys(en).filter((key) => key.startsWith('error_'))) expect(names).toContain(name);
  expect(discountProblems(templateOf('campaign', NOW))).toEqual([]);
});
