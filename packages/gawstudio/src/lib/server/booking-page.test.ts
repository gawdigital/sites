import { afterAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test';

import { DEFAULT_SETTINGS } from './booking/index.ts';
import type { Busy } from './booking/index.ts';
import { at, between, busy } from './booking/testing.ts';
import { icloud } from './calendars/testing.ts';
import { memoryD1 } from './db/testing.ts';
import type { MemoryD1 } from './db/testing.ts';
import { forgetCalendar } from './studio-calendar.ts';

const env: Record<string, unknown> = {};
mock.module('cloudflare:workers', () => ({ env, waitUntil: () => {} }));
const { bookableDays } = await import('./booking-page.ts');
const route = await import('../../routes/[[lang=locale]]/recording/book/+page.server.ts');

const NOW = at('2027-01-04', '08:00');
const DAY = '2027-01-06';
const days = (...taken: Busy[]) => bookableDays(taken, DEFAULT_SETTINGS, NOW);

describe('the days to choose from', () => {
  test('with an empty calendar: from a day ahead to the horizon, nothing taken', () => {
    expect(days()).toEqual({ from: '2027-01-05', to: '2027-04-04', taken: {} });
  });

  test('less than a day ahead is not offered', () => {
    expect(bookableDays([], DEFAULT_SETTINGS, at('2027-01-04', '10:00'))).toMatchObject({ from: '2027-01-05', taken: { '2027-01-05': { morning: 'taken', day: 'taken' } } });
  });

  test('an entry takes the block it touches, the distance around it included, and the whole day', () => {
    expect(days(busy('calendar', DAY, '10:00', '11:00')).taken).toEqual({ [DAY]: { morning: 'taken', day: 'taken' } });
    expect(days(busy('calendar', DAY, '18:15', '22:00')).taken).toEqual({ [DAY]: { afternoon: 'taken', day: 'taken' } });
    expect(days(busy('calendar', DAY, '18:30', '22:00')).taken).toEqual({});
    expect(days(busy('calendar', DAY, '12:00', '15:00')).taken).toEqual({ [DAY]: { morning: 'taken', afternoon: 'taken', day: 'taken' } });
  });

  test('a session and a slot somebody is paying for take theirs', () => {
    expect(days(busy('session', DAY, '09:00', '13:00')).taken).toEqual({ [DAY]: { morning: 'taken', day: 'taken' } });
    expect(days(busy('hold', DAY, '14:00', '18:00')).taken).toEqual({ [DAY]: { afternoon: 'pending', day: 'pending' } });
  });

  test('a time is pending while only what is not confirmed takes it, and taken once anything confirmed does', () => {
    const tentative: Busy = { ...busy('calendar', DAY, '10:00', '11:00'), unconfirmed: true };
    expect(days(tentative).taken).toEqual({ [DAY]: { morning: 'pending', day: 'pending' } });
    expect(days(tentative, busy('calendar', DAY, '15:00', '16:00')).taken).toEqual({ [DAY]: { morning: 'pending', afternoon: 'taken', day: 'taken' } });
    expect(days(tentative, busy('calendar', DAY, '09:00', '10:00')).taken).toEqual({ [DAY]: { morning: 'taken', day: 'taken' } });
  });

  test('the range begins and ends with a day that has something free or pending; with none there is no range', () => {
    const until = (day: string, more: Partial<Busy> = {}): Busy => ({ kind: 'calendar', start: NOW, end: at(day, '00:00'), ...more });
    expect(days(until('2027-01-08', { unconfirmed: true }))).toMatchObject({ from: '2027-01-05', taken: { '2027-01-05': { morning: 'pending', afternoon: 'pending', day: 'pending' } } });
    expect(days(until('2028-01-01', { unconfirmed: true }))).toMatchObject({ from: '2027-01-05', to: '2027-04-04' });
    expect(days({ kind: 'calendar', start: NOW, end: at('2027-01-08', '00:00') }).from).toBe('2027-01-08');
    expect(days({ kind: 'calendar', start: NOW, end: at('2028-01-01', '00:00') })).toEqual({ taken: {} });
  });
});

describe('the page', () => {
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
    db = memoryD1();
    Object.assign(env, { DB: db, ICLOUD_USER: 'name@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop', STUDIO_CALENDAR: 'Test' });
    network.mockImplementation(icloud([['Test', [['UID:a', 'STATUS:TENTATIVE', 'DTSTART;TZID=Europe/Prague:20270106T100000', 'DTEND;TZID=Europe/Prague:20270106T110000', 'SUMMARY:Secret']]]]).fetch);
  });
  const load = async () => (await route.load({ cookies: { get: () => undefined }, url: new URL('https://studio.example/recording/book'), setHeaders: () => {} } as never)) as Awaited<ReturnType<typeof import('./booking-page.ts').bookingPage>>;
  const row = (table: 'booking_holds' | 'booking_sessions', day: string, more: number) => {
    const { start, end } = between(day, '14:00', '18:00');
    const columns = table === 'booking_holds' ? 'id, start_at, end_at, created_at, expires_at' : 'id, start_at, end_at, confirmed_at, technician_id';
    db.sqlite.run(`INSERT INTO ${table} (${columns}) VALUES (?, ?, ?, ?, ?)`, table === 'booking_holds' ? [day, start, end, NOW - 1, more] : [day, start, end, more, 'libor']);
  };

  test('puts together the calendar, the sessions and the slots being paid for', async () => {
    row('booking_holds', '2027-01-07', NOW + 60_000);
    row('booking_holds', '2027-01-08', NOW);
    row('booking_sessions', '2027-01-09', NOW);
    const page = await load();
    expect(page.days?.taken).toEqual({ '2027-01-06': { morning: 'pending', day: 'pending' }, '2027-01-07': { afternoon: 'pending', day: 'pending' }, '2027-01-09': { afternoon: 'taken', day: 'taken' } });
    expect(JSON.stringify(page)).not.toContain('Secret');
  });

  test('without the calendar or the bookings offers no day at all, and still names the prices', async () => {
    const prices = (await load()).lists;
    env.STUDIO_CALENDAR = undefined;
    expect(await load()).toMatchObject({ lists: prices, days: undefined });
    env.STUDIO_CALENDAR = 'Another';
    expect((await load()).days).toBeUndefined();
    env.STUDIO_CALENDAR = 'Test';
    db.sqlite.run('DROP TABLE booking_holds');
    expect((await load()).days).toBeUndefined();
  });
});
