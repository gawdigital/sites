import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { ActionFailure } from '@sveltejs/kit';

import en from '../../translations/admin/en.json';
import { ACCESS_HEADER } from '../auth/index.ts';
import { accessClaims, AUDIENCE, CERTS, signer, TEAM_DOMAIN } from '../auth/testing.ts';
import type { Signer } from '../auth/testing.ts';
import { icloud } from '../calendars/testing.ts';
import { BLOCKABLE, BlockingRepository, MAX_BLOCKING } from '../db/index.ts';
import { memoryD1 } from '../db/testing.ts';
import type { MemoryD1 } from '../db/testing.ts';
import { forgetCalendar, STUDIO_CALENDARS } from '../studio-calendar.ts';
import type { CalendarsData, CalendarsFailure } from './calendars.ts';

// The route itself, as in `recording.test.ts`.
const env: Record<string, unknown> = {};
mock.module('cloudflare:workers', () => ({ env, waitUntil: () => {} }));
mock.module('$app/env/private', () => ({ ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUDIENCE }));
const route = await import('../../../routes/admin/calendars/+page.server.ts');

let key: Signer;
let db: MemoryD1;
let blocking: BlockingRepository;
let account: ReturnType<typeof icloud>;
let down: boolean;
const quiet = [spyOn(console, 'warn').mockImplementation(() => {}), spyOn(console, 'error').mockImplementation(() => {})];
const network = spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init?: RequestInit) => {
  if (url === CERTS) return Response.json({ keys: [key.jwk] });
  return down ? new Response(null, { status: 503 }) : account.fetch(url, init);
}) as never);
afterAll(() => {
  for (const each of [...quiet, network]) each.mockRestore();
});
beforeAll(async () => {
  key = await signer('key-1');
});
beforeEach(() => {
  forgetCalendar();
  down = false;
  account = icloud([['Test', []], ['Holidays', []], ['Vacation', []]]);
  db = memoryD1();
  blocking = new BlockingRepository(db);
  Object.assign(env, { DB: db, ICLOUD_USER: 'name@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop', STUDIO_CALENDAR: 'Test' });
  mock.module('$app/env/private', () => ({ ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUDIENCE }));
});

const eventOf = async (path: string, fields?: Record<string, string>, jwt?: string) => {
  const url = new URL(path, 'https://studio.example');
  const headers = { [ACCESS_HEADER]: jwt ?? (await key.sign(accessClaims(Date.now()))) };
  return { url, request: new Request(url, fields ? { method: 'POST', headers, body: new URLSearchParams(fields) } : { headers }) } as never;
};
const load = async (path = '/admin/calendars') => (await route.load(await eventOf(path))) as CalendarsData;
type Answer = ActionFailure<CalendarsFailure> & { location?: string };
const save = async (fields: Record<string, string>, jwt?: string) =>
  Promise.resolve(route.actions.save!(await eventOf('/admin/calendars?/save', fields, jwt))).then(
    (value) => value as unknown as Answer,
    (thrown: unknown) => thrown as Answer,
  );
const HOLIDAYS = { id: '1', name: 'Holidays', services: ['rental' as const, 'mix' as const] };

test('nobody without a token comes in, and iCloud is not asked', async () => {
  expect(Object.keys(route.actions)).toEqual(['save']);
  expect(route.prerender).toBe(false);
  expect(await save({ revision: '0', 'block:1:mix': 'on' }, '')).toMatchObject({ status: 403 });
  await expect(Promise.resolve(route.load(await eventOf('/admin/calendars', undefined, '')))).rejects.toMatchObject({ status: 403 });
  expect(account.asked).toEqual([]);
  expect(await blocking.read()).toEqual({ calendars: [], revision: 0 });
});

test('offers the account\'s other calendars, and saves what each blocks', async () => {
  expect(await load()).toMatchObject({ studio: 'Test', listing: 'listed', blocking: [], calendars: [{ id: '1', name: 'Holidays', services: [], gone: false }, { id: '2', name: 'Vacation' }], revision: 0, done: false });
  expect(await save({ revision: '0', 'block:1:rental': 'on', 'block:1:mix': 'on', 'block:1:nothing': 'on', other: 'x' })).toMatchObject({ status: 303, location: '/admin/calendars?done' });
  expect(await load('/admin/calendars?done')).toMatchObject({ blocking: [HOLIDAYS], calendars: [HOLIDAYS, { services: [] }], revision: 1, done: true });
  // Nothing ticked: nothing blocks.
  expect(await save({ revision: '1' })).toMatchObject({ status: 303 });
  expect(await blocking.calendars()).toEqual([]);
});

test('offers neither of the studio\'s own calendars, whichever this environment uses', async () => {
  account = icloud([['Test', []], ...STUDIO_CALENDARS.map((name) => [name, []] as [string, string[][]]), ['Holidays', []]]);
  expect((await load()).calendars.map(({ name }) => name)).toEqual(['Holidays']);
  expect(await save({ revision: '0', 'block:1:mix': 'on' })).toMatchObject({ status: 400, data: { reason: 'unknown' } });
});

test('takes the name a calendar has now', async () => {
  await blocking.update(0, [{ ...HOLIDAYS, name: 'Before' }]);
  await save({ revision: '1', 'block:1:rental': 'on', 'block:1:mix': 'on' });
  expect(await blocking.calendars()).toEqual([HOLIDAYS]);
});

test('refuses a calendar that is not the account\'s, the studio\'s own, and too many', async () => {
  for (const id of ['9', '0', '../1']) expect(await save({ revision: '0', [`block:${id}:mix`]: 'on' })).toMatchObject({ status: 400, data: { reason: 'unknown', typed: [`block:${id}:mix`], revision: 0 } });
  const many = Object.fromEntries(Array.from({ length: MAX_BLOCKING + 1 }, (_, i) => [`block:${i + 1}:mix`, 'on']));
  expect(await save({ revision: '0', ...many })).toMatchObject({ status: 400, data: { reason: 'many' } });
  expect(await blocking.read()).toEqual({ calendars: [], revision: 0 });
});

test('says which calendar is gone, and lets it be unticked or kept', async () => {
  await blocking.update(0, [{ id: '7', name: 'Gone', services: ['tour'] }]);
  expect((await load()).calendars.map(({ name, gone }) => [name, gone])).toEqual([['Gone', true], ['Holidays', false], ['Vacation', false]]);
  expect(await save({ revision: '1', 'block:7:tour': 'on', 'block:7:mix': 'on' })).toMatchObject({ status: 303 });
  expect(await save({ revision: '2' })).toMatchObject({ status: 303 });
  expect(await blocking.calendars()).toEqual([]);
});

test('while iCloud does not answer only what blocks already can be changed; without a calendar there is nothing to choose from', async () => {
  await blocking.update(0, [HOLIDAYS]);
  down = true;
  expect(await load()).toMatchObject({ studio: 'Test', listing: 'failed', calendars: [{ ...HOLIDAYS, gone: false }] });
  expect(await save({ revision: '1', 'block:2:mix': 'on' })).toMatchObject({ status: 400, data: { reason: 'unknown' } });
  expect(await save({ revision: '1', 'block:1:mix': 'on' })).toMatchObject({ status: 303 });
  expect(await blocking.calendars()).toEqual([{ ...HOLIDAYS, services: ['mix'] }]);
  env.STUDIO_CALENDAR = undefined;
  const data = await load();
  expect(data).toMatchObject({ listing: 'unset', calendars: [{ id: '1', gone: false }] });
  expect(data).not.toHaveProperty('studio');
});

test('tells the second of two editors', async () => {
  await save({ revision: '0', 'block:1:mix': 'on' });
  for (const revision of ['0', '', 'x']) {
    const answer = await save({ revision, 'block:2:tour': 'on' });
    expect(answer).toMatchObject({ status: 409, data: { reason: 'conflict', typed: ['block:2:tour'] } });
    expect(answer.data).not.toHaveProperty('revision');
  }
  expect((await blocking.calendars()).map(({ id }) => id)).toEqual(['1']);
});

test('every service has its words', () => {
  for (const service of BLOCKABLE) expect(Object.keys(en)).toContain(`blocks_${service}`);
});
