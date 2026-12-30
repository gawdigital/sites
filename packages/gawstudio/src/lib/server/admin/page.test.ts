import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { ActionFailure } from '@sveltejs/kit';

import { ACCESS_HEADER } from '../auth/index.ts';
import { accessClaims, AUDIENCE, CERTS, signer, TEAM_DOMAIN } from '../auth/testing.ts';
import type { Signer } from '../auth/testing.ts';
import { CatalogueRepository } from '../db/index.ts';
import { memoryD1 } from '../db/testing.ts';
import type { MemoryD1 } from '../db/testing.ts';
import { quote, STUDIO_RULES } from '../orders/index.ts';
import en from '../../translations/admin/en.json';
import type { AdminData, AdminFailure } from './page.ts';

// The route itself, on the Worker's two modules: its bindings and its secrets.
const env: { DB?: unknown } = {};
mock.module('cloudflare:workers', () => ({ env, waitUntil: () => {} }));
/** Sets the two secrets: mocking a module again changes what those who imported it see. */
const secrets = (ACCESS_TEAM_DOMAIN: string | undefined, ACCESS_AUD: string | undefined) => void mock.module('$app/env/private', () => ({ ACCESS_TEAM_DOMAIN, ACCESS_AUD }));
secrets(undefined, undefined);
const route = await import('../../../routes/admin/+page.server.ts');

let key: Signer;
let rogue: Signer;
let certs: () => Response | Promise<Response>;
let reads: number;
let db: MemoryD1;
let catalogue: CatalogueRepository;

const warnings = spyOn(console, 'warn').mockImplementation(() => {});
const network = spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
  if (url !== CERTS) throw new Error(`unexpected request to ${url}`);
  return certs();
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
  catalogue = new CatalogueRepository(db);
  reads = 0;
  // The binding as the route sees it, counting what is asked of it.
  env.DB = { prepare: (sql: string) => (reads++, db.prepare(sql)), batch: (statements: never) => db.batch(statements) };
  secrets(TEAM_DOMAIN, AUDIENCE);
  certs = () => Response.json({ keys: [key.jwk] });
});

const token = (claims: Record<string, unknown> = {}, by = key) => by.sign({ ...accessClaims(Date.now()), ...claims });

function eventOf(path: string, jwt: string | undefined, fields?: Record<string, string>) {
  const url = new URL(path, 'https://studio.example');
  const headers: Record<string, string> = jwt === undefined ? {} : { [ACCESS_HEADER]: jwt };
  const body = fields && new URLSearchParams(fields);
  return { url, request: new Request(url, body ? { method: 'POST', headers, body } : { headers }) } as never;
}

type Action = keyof typeof route.actions;
const load = async (path = '/admin', jwt?: string) => (await route.load(eventOf(path, jwt ?? (await token())))) as AdminData;
const act = async (action: Action, fields: Record<string, string>, path = '/admin', jwt?: string) => route.actions[action]!(eventOf(path, jwt ?? (await token()), fields));
/** What an action throws: SvelteKit's redirect or error. */
const thrown = async (promise: Promise<unknown>) =>
  promise.then(
    (value) => {
      throw new Error(`nothing thrown, but ${JSON.stringify(value)}`);
    },
    (reason: unknown) => reason as { status: number; location?: string; body?: unknown },
  );
const refused = async (promise: Promise<unknown>) => (await promise) as ActionFailure<AdminFailure>;

const LIBOR = { name: 'Libor', capacity: '6', position: '1', revision: '0', 'price:mix:EUR': '200' };
const DANA = { id: 'dana', name: 'Dana', capacity: '4,5', position: '4', 'price:mix:EUR': '149.90', 'price:mix:CZK': '3 700' };

describe('who may come in', () => {
  const REFUSALS: [string, () => Promise<string | undefined>, (() => void)?][] = [
    ['no token', async () => undefined],
    ['another application’s token', () => token({ aud: ['b'.repeat(64)] })],
    ['another team’s token', () => token({ iss: 'https://other.cloudflareaccess.com' })],
    ['an expired token', () => token({ exp: Math.floor(Date.now() / 1000) - 60 })],
    ['a token signed by somebody else', () => token({}, rogue)],
    ['a token while no team is configured', () => token(), () => secrets(undefined, AUDIENCE)],
    ['a token while no audience is configured', () => token(), () => secrets(TEAM_DOMAIN, undefined)],
    ['a token while the keys cannot be had', () => token(), () => (certs = () => new Response('', { status: 500 }))],
    ['a token while the network is down', () => token(), () => (certs = () => Promise.reject(new TypeError('fetch failed')))],
  ];

  for (const [what, make, arrange] of REFUSALS) {
    test(`${what} is a 403 for the page and for every action, with the database untouched`, async () => {
      arrange?.();
      const jwt = await make();
      const before = await catalogue.technicians();
      const requests: [string, () => Promise<unknown>][] = [
        ['load', async () => route.load(eventOf('/admin', jwt))],
        ['load of a form', async () => route.load(eventOf('/admin?edit=libor', jwt))],
        ['add', async () => route.actions.add!(eventOf('/admin?/add', jwt, DANA))],
        ['save', async () => route.actions.save!(eventOf('/admin?edit=libor&/save', jwt, { ...LIBOR, name: 'Eve' }))],
        ['switch', async () => route.actions.switch!(eventOf('/admin?/switch', jwt, { id: 'libor', revision: '0', active: 'off' }))],
      ];
      // Every action there is, so that one added later cannot be forgotten here.
      expect(Object.keys(route.actions).sort()).toEqual(['add', 'save', 'switch']);
      for (const [name, request] of requests) {
        const answer = await thrown(request());
        expect([name, answer.status, answer.body]).toEqual([name, 403, { status: 403, message: 'Forbidden' }]);
      }
      expect(reads).toBe(0);
      expect(await catalogue.technicians()).toEqual(before);
      // The log says why, and never holds the token.
      expect(warnings).toHaveBeenCalledTimes(requests.length);
      if (jwt) expect(JSON.stringify(warnings.mock.calls)).not.toContain(jwt.split('.')[2]!);
    });
  }

  test('a token Access signed for the admin, and the page is never prerendered', async () => {
    expect((await load()).technicians.map((t) => t.id)).toEqual(['libor', 'nero', 'risto']);
    expect(route.prerender).toBe(false);
  });
});

describe('the page', () => {
  test('lists everyone, the switched-off ones too, in human units', async () => {
    await catalogue.setActive('risto', 0, false);
    const data = await load();
    expect(data.technicians[2]).toEqual({ id: 'risto', name: 'Risto', active: false, revision: 1, capacity: 6, prices: [{ item: 'mastering', amounts: [{ currency: 'EUR', net: 18_000, gross: 21_780, withVat: false }], missing: ['CZK'] }] });
    expect(data.editing).toBeUndefined();
    // The next one goes to the end of the list.
    expect(data.typed.values).toEqual({ position: '4' });
    expect(data.services.map((s) => s.item)).toEqual(['mix', 'mix-preprocess', 'mastering', 'ai-mix', 'ai-mastering']);
    // What the capacity's help says a mastering counts as is the rule the queue goes by.
    expect(data.masteringLoad).toBe(STUDIO_RULES.services.find((s) => s.id === 'mastering')!.load / 1000);
  });

  test('never suggests a place the form would refuse', async () => {
    await thrown(act('add', { ...DANA, position: '9999' }));
    expect((await load()).typed.values).toEqual({ position: '9999' });
  });

  test('opens the form of the one named, with what is stored', async () => {
    const data = await load('/admin?edit=libor');
    expect(data.editing).toEqual({ id: 'libor', name: 'Libor', revision: 0 });
    expect(data.typed.values).toMatchObject({ name: 'Libor', capacity: '6', position: '1', 'price:ai-mastering:EUR': '25', 'price:mix:CZK': '' });
    expect((await thrown(load('/admin?edit=guest'))).status).toBe(404);
  });

  test('says what was done, and nothing somebody put in the address', async () => {
    expect((await load('/admin?done=saved')).done).toBe('saved');
    expect((await load('/admin?done=hacked')).done).toBeUndefined();
  });

  test('fails when the database does', async () => {
    db.sqlite.run('DROP TABLE technician_prices');
    await expect(load()).rejects.toThrow(/no such table/);
  });
});

describe('the actions', () => {
  test('add a technician, and the order pages have them', async () => {
    const answer = await thrown(act('add', DANA));
    expect([answer.status, answer.location]).toEqual([303, '/admin?done=added']);
    const dana = (await catalogue.technicians()).at(-1)!;
    expect(dana).toEqual({ id: 'dana', name: 'Dana', weeklyCapacity: 4500, position: 4, active: true, revision: 0, prices: { mix: { EUR: 14_990, CZK: 370_000 } } });
    expect((await catalogue.read()).technicians.map((t) => t.id)).toContain('dana');
  });

  test('give a refused form back as it was typed, every field with its error', async () => {
    const answer = await refused(act('add', { ...DANA, id: 'libor', name: '', capacity: '-3', 'price:mix:EUR': '12.345' }));
    expect(answer.status).toBe(400);
    expect(answer.data).toMatchObject({
      form: 'technician',
      reason: 'invalid',
      typed: { values: { id: 'libor', name: '', capacity: '-3', 'price:mix:EUR': '12.345', 'price:mix:CZK': '3 700' } },
      errors: { id: 'id_taken', name: 'name_empty', capacity: 'capacity', 'price:mix:EUR': 'price' },
    });
    expect(await catalogue.technicians()).toHaveLength(3);
  });

  test('save the technician the address names, whatever id the form claims', async () => {
    const answer = await thrown(act('save', { ...LIBOR, id: 'nero', name: 'Libor K.', capacity: '5' }, '/admin?edit=libor&/save'));
    expect([answer.status, answer.location]).toEqual([303, '/admin?done=saved']);
    const [libor, nero] = await catalogue.technicians();
    expect(libor).toMatchObject({ id: 'libor', name: 'Libor K.', weeklyCapacity: 5000, revision: 1, prices: { mix: { EUR: 20_000 } } });
    expect(nero).toMatchObject({ name: 'Nèro', revision: 0 });
    expect((await thrown(act('save', LIBOR, '/admin?edit=guest&/save'))).status).toBe(404);
    expect((await thrown(act('save', LIBOR, '/admin?/save'))).status).toBe(404);
  });

  test('tell the second of two editors, keep what they typed, and let them save knowingly', async () => {
    await thrown(act('save', { ...LIBOR, name: 'First' }, '/admin?edit=libor&/save'));
    const second = { ...LIBOR, name: 'Second' };
    const answer = await refused(act('save', second, '/admin?edit=libor&/save'));
    expect(answer.status).toBe(409);
    expect(answer.data).toMatchObject({ form: 'technician', reason: 'conflict', typed: { values: { name: 'Second' } } });
    expect((await catalogue.technicians())[0]!.name).toBe('First');

    // The page that comes back has the stored revision, which their next save sends.
    const { editing } = await load('/admin?edit=libor&/save');
    await thrown(act('save', { ...second, revision: `${editing!.revision}` }, '/admin?edit=libor&/save'));
    expect((await catalogue.technicians())[0]).toMatchObject({ name: 'Second', revision: 2 });
  });

  test('a refused form keeps the revision it was made from, so correcting it overwrites nobody', async () => {
    const typo = { ...LIBOR, capacity: '6x' };
    await thrown(act('save', { ...LIBOR, name: 'First' }, '/admin?edit=libor&/save'));
    const invalid = await refused(act('save', typo, '/admin?edit=libor&/save'));
    expect(invalid.data).toMatchObject({ reason: 'invalid', revision: 0 });
    const corrected = await refused(act('save', { ...typo, capacity: '6', revision: `${invalid.data.revision}` }, '/admin?edit=libor&/save'));
    expect([corrected.status, corrected.data.reason]).toEqual([409, 'conflict']);
    // Told now: the next save goes by what is stored, which the page has.
    expect(corrected.data.revision).toBeUndefined();
    expect((await catalogue.technicians())[0]).toMatchObject({ name: 'First', revision: 1 });
  });

  test('without a readable revision write nothing', async () => {
    for (const revision of ['', '-1', '0.0', 'x']) expect((await refused(act('save', { ...LIBOR, name: 'Eve', revision }, '/admin?edit=libor&/save'))).status).toBe(409);
    expect((await catalogue.technicians())[0]).toMatchObject({ name: 'Libor', revision: 0 });
  });

  test('switch a technician off and on again', async () => {
    const off = await thrown(act('switch', { id: 'libor', revision: '0', active: 'off' }));
    expect([off.status, off.location]).toEqual([303, '/admin?done=off']);
    expect((await catalogue.read()).technicians.map((t) => t.id)).toEqual(['nero', 'risto']);
    // Pressed twice, or by two people: the second press is told.
    expect((await refused(act('switch', { id: 'libor', revision: '0', active: 'off' }))).status).toBe(409);
    expect((await thrown(act('switch', { id: 'libor', revision: '1', active: 'on' }))).location).toBe('/admin?done=on');
    expect((await catalogue.read()).technicians).toHaveLength(3);
    expect((await thrown(act('switch', { id: 'guest', revision: '0', active: 'off' }))).status).toBe(404);
    expect((await thrown(act('switch', { id: 'libor', revision: '2' }))).status).toBe(400);
  });
});

describe('prices with VAT', () => {
  const GROSS = { ...LIBOR, vat: 'on', 'price:mix:EUR': '250', 'price:mastering:EUR': '99.99' };

  test('stay exactly as typed, are shown both ways, and the customer pays just that', async () => {
    await thrown(act('save', GROSS, '/admin?edit=libor&/save'));
    const [libor] = (await load()).technicians;
    expect(libor!.prices).toEqual([
      { item: 'mix', amounts: [{ currency: 'EUR', net: 20_661, gross: 25_000, withVat: true }], missing: ['CZK'] },
      { item: 'mastering', amounts: [{ currency: 'EUR', net: 8_264, gross: 9_999, withVat: true }], missing: ['CZK'] },
    ]);
    const form = await load('/admin?edit=libor');
    expect(form.typed.values).toMatchObject({ vat: 'on', 'price:mix:EUR': '250', 'price:mastering:EUR': '99.99' });
    expect(form.typed.others).toEqual({ 'price:mix:EUR': 20_661, 'price:mastering:EUR': 8_264 });
    const order = { currency: 'EUR', tracks: [{ service: 'mix', technician: 'libor', tracks: 1 }] } as const;
    expect(quote(await catalogue.read(), order, { now: Date.now() })).toMatchObject({ ok: true, quote: { total: 25_000, vat: 4_339 } });
  });

  test('are without VAT unless the switch is on, and again once it is off', async () => {
    expect((await load('/admin?edit=libor')).typed.values).not.toHaveProperty('vat');
    expect((await load('/admin?edit=libor')).typed.others).toMatchObject({ 'price:mix:EUR': 24_200 });
    await thrown(act('save', GROSS, '/admin?edit=libor&/save'));
    await thrown(act('save', { ...LIBOR, revision: '1' }, '/admin?edit=libor&/save'));
    expect((await load()).technicians[0]!.prices).toEqual([{ item: 'mix', amounts: [{ currency: 'EUR', net: 20_000, gross: 24_200, withVat: false }], missing: ['CZK'] }]);
  });

  test('come back with a refused form, the switch and the other amounts too', async () => {
    const { data } = await refused(act('save', { ...GROSS, name: '', 'price:ai-mix:EUR': 'x' }, '/admin?edit=libor&/save'));
    expect(data).toMatchObject({ typed: { values: { vat: 'on', 'price:mix:EUR': '250' }, others: { 'price:mix:EUR': 20_661, 'price:mastering:EUR': 8_264 } } });
    expect(data.typed!.others).not.toHaveProperty('price:ai-mix:EUR');
  });

  test('stored both ways by hand are all shown with VAT', async () => {
    db.sqlite.run("UPDATE technician_prices SET includes_vat = 1, amount = 25000 WHERE technician_id = 'libor' AND service = 'mix' AND currency = 'EUR'");
    expect((await load('/admin?edit=libor')).typed.values).toMatchObject({ vat: 'on', 'price:mix:EUR': '250', 'price:ai-mastering:EUR': '30.25' });
  });
});

describe('the two price lists', () => {
  test('a service with a price in both misses nothing, and one in one is marked', async () => {
    await thrown(act('save', { ...LIBOR, 'price:mix:CZK': '4900', 'price:mastering:CZK': '2500' }, '/admin?edit=libor&/save'));
    expect((await load()).technicians[0]!.prices.map(({ item, missing }) => [item, missing])).toEqual([['mix', []], ['mastering', ['EUR']]]);
  });

  test('without the bank’s rate the page and the form work, and give no hint', async () => {
    const data = await load('/admin?edit=libor');
    expect(data).not.toHaveProperty('rate');
    expect(data.typed.hints).toEqual({});
  });
});

test('every error and every outcome has its words', async () => {
  const { errorsOf } = await import('./form.ts');
  const price = { field: 'price', service: 'mix', currency: 'EUR' } as const;
  const codes = [
    ...(['format', 'reserved', 'taken'] as const).map((code) => ({ field: 'id', code }) as const),
    ...(['empty', 'long'] as const).map((code) => ({ field: 'name', code }) as const),
    { field: 'weeklyCapacity', code: 'number' } as const,
    { field: 'position', code: 'number' } as const,
    ...(['number', 'unknown', 'twice', 'needs-mix'] as const).map((code) => ({ ...price, code })),
  ].flatMap((problem) => Object.values(errorsOf([problem])));
  for (const name of [...codes.map((code) => `error_${code}`), 'done_added', 'done_saved', 'done_on', 'done_off', ...STUDIO_RULES.services.map(({ id }) => `service_${id}`)]) expect(Object.keys(en)).toContain(name);
});
