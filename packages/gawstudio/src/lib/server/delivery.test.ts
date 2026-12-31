import { afterAll, beforeEach, expect, mock, setSystemTime, spyOn, test } from 'bun:test';

import { DEFAULT_SETTINGS } from './booking/index.ts';
import { at, busy } from './booking/testing.ts';
import { icloud } from './calendars/testing.ts';
import { BlockingRepository } from './db/index.ts';
import type { Blockable } from './db/index.ts';
import { memoryD1 } from './db/testing.ts';
import type { MemoryD1 } from './db/testing.ts';
import type { OrderPageData } from './order-page.ts';
import { forgetCalendar } from './studio-calendar.ts';

const env: Record<string, unknown> = {};
mock.module('cloudflare:workers', () => ({ env, waitUntil: () => {} }));
const { deliveryDate, laterDelivery } = await import('./delivery.ts');
const { everythingTaken } = await import('./taken.ts');
const mix = await import('../../routes/[[lang=locale]]/mix/order/+page.server.ts');

// A Monday.
const NOW = at('2027-01-04', '10:00');
let db: MemoryD1;
const failures = spyOn(console, 'error').mockImplementation(() => {});
const network = spyOn(globalThis, 'fetch');
afterAll(() => {
  failures.mockRestore();
  network.mockRestore();
  setSystemTime();
});
beforeEach(() => {
  setSystemTime(NOW);
  forgetCalendar();
  failures.mockClear();
  db = memoryD1();
  Object.assign(env, { DB: db, ICLOUD_USER: 'name@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop', STUDIO_CALENDAR: 'Test' });
});

test('is the fifth working day after the sources arrive, by the day in Prague', () => {
  expect(deliveryDate(NOW)).toBe('2027-01-11');
  expect(deliveryDate(at('2027-01-09', '12:00'))).toBe('2027-01-15');
  expect(deliveryDate(at('2027-01-05', '00:30'))).toBe('2027-01-12');
});

test('a day counts unless the entries together leave nothing of its working hours', () => {
  const day = '2027-01-06';
  expect(deliveryDate(NOW, [busy('blocked', day, '09:00', '18:00')])).toBe('2027-01-12');
  expect(deliveryDate(NOW, [busy('blocked', day, '13:00', '20:00'), busy('blocked', day, '08:00', '13:00')])).toBe('2027-01-12');
  expect(deliveryDate(NOW, [busy('blocked', day, '09:00', '17:30')])).toBe('2027-01-11');
  expect(deliveryDate(NOW, [busy('blocked', day, '09:00', '12:00'), busy('blocked', day, '13:00', '18:00')])).toBe('2027-01-11');
  // The day they arrive and a weekend do not count anyway.
  expect(deliveryDate(NOW, [busy('blocked', '2027-01-04', '00:00', '23:59'), busy('blocked', '2027-01-09', '00:00', '23:59')])).toBe('2027-01-11');
  expect(deliveryDate(NOW, [{ kind: 'blocked', start: at('2027-01-05', '00:00'), end: at('2027-01-19', '00:00') } as never])).toBe('2027-01-25');
});

test('the order page names the date only when a calendar moves it, and goes without it when that cannot be read', async () => {
  const { fetch, asked } = icloud([['Test', []], ['Holidays', [['UID:b', 'DTSTART;VALUE=DATE:20270106', 'DTEND;VALUE=DATE:20270108', 'SUMMARY:Secret']]]]);
  network.mockImplementation(fetch);
  const load = async () => (await mix.load({ cookies: { get: () => undefined }, url: new URL('https://studio.example/mix/order'), setHeaders: () => {} } as never)) as OrderPageData;
  let revision = 0;
  const set = (id: string, ...services: Blockable[]) => new BlockingRepository(db).update(revision++, [{ id, name: 'Holidays', services }]);

  expect(await load()).not.toHaveProperty('delivery');
  await set('1', 'mastering', 'recording');
  expect(await load()).not.toHaveProperty('delivery');
  expect(asked).toEqual([]);
  await set('1', 'mix');
  expect((await load()).delivery).toBe('2027-01-13');
  await set('7', 'mix');
  expect(await load()).not.toHaveProperty('delivery');
  expect((await load()).lists.length).toBeGreaterThan(0);
  expect(failures).toHaveBeenCalled();
});

test('an entry without an end in sight counts to the last day that can be booked', async () => {
  network.mockImplementation(icloud([['Test', []], ['Holidays', [['UID:b', 'DTSTART;VALUE=DATE:20270101', 'DTEND;VALUE=DATE:21000101']]]]).fetch);
  await new BlockingRepository(db).update(0, [{ id: '1', name: 'Holidays', services: ['mix'] }]);
  expect((await laterDelivery(db, 'mix', NOW))! < '2027-04-20').toBe(true);
});

test('the page does not wait long for the note, and the booking asks for itself afterwards', async () => {
  await new BlockingRepository(db).update(0, [{ id: '1', name: 'Holidays', services: ['mix', 'rental'] }]);
  network.mockImplementation(((_: unknown, init: RequestInit) => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as never);
  const start = performance.now();
  expect(await laterDelivery(db, 'mix', NOW)).toBeUndefined();
  expect(performance.now() - start).toBeLessThan(3_500);
  network.mockImplementation(icloud([['Test', []], ['Holidays', []]]).fetch);
  expect((await everythingTaken(db, DEFAULT_SETTINGS, NOW, ['rental'])).busy.rental).toEqual([]);
});
