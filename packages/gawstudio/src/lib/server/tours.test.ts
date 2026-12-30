import { afterAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test';

import type { Mail } from '@gaw/contact/form.ts';

import { at, busy } from './booking/testing.ts';
import type { Busy } from './booking/index.ts';
import { icloud } from './calendars/testing.ts';
import type { Tour } from './db/index.ts';
import { memoryD1 } from './db/testing.ts';
import type { MemoryD1 } from './db/testing.ts';
import { forgetCalendar } from './studio-calendar.ts';

const env: Record<string, unknown> = {};
const waited: Promise<unknown>[] = [];
mock.module('cloudflare:workers', () => ({ env, waitUntil: (work: Promise<unknown>) => void waited.push(work) }));
/** What the forms' mail and verification do: nothing leaves the tests. */
const mails: Mail[] = [];
let delivers = true;
let human = true;
const real = await import('@gaw/contact/endpoint.ts');
mock.module('@gaw/contact/endpoint.ts', () => ({
  ...real,
  deliver: async (mail: Mail) => {
    if (delivers) mails.push(mail);
    return delivers;
  },
  verified: async () => human,
}));
const { afterTours, decideTour, requestTour, tourAt, tourContext, tourDays, tourOf } = await import('./tours.ts');
const { askForTour, decision, decisionPage, tourPage } = await import('./tour-page.ts');

const NOW = at('2027-01-04', '08:00');
const DAY = '2027-01-06';
const TEN = tourAt(DAY, '10:00')!;
const WISH = { ...TEN, name: 'Jana {{link}}', email: 'jana@example.com', message: 'Chci nahrát demo.\nA kytary.', locale: 'cs' as const };
const ORIGIN = 'https://preview.example.com';

test('a half hour is one of the form on a real day, by the studio\'s clock', () => {
  expect(TEN).toEqual({ start: Date.parse('2027-01-06T09:00Z'), end: Date.parse('2027-01-06T09:30Z') });
  expect(tourAt('2027-07-06', '17:30')!.start).toBe(Date.parse('2027-07-06T15:30Z'));
  for (const [date, time] of [['2027-02-30', '10:00'], ['', '10:00'], [DAY, '10:15'], [DAY, '18:00'], [DAY, '8:30'], [DAY, '']]) expect(tourAt(date!, time!)).toBeUndefined();
});

describe('the half hours to choose from', () => {
  const taken = (...entries: Busy[]) => tourDays(entries, NOW).taken[DAY];

  test('begin a day ahead and need no time around them', () => {
    expect(tourDays([], NOW)).toEqual({ from: '2027-01-05', to: '2027-04-04', taken: {} });
    expect(tourDays([], at('2027-01-04', '09:10')).taken).toEqual({ '2027-01-05': { '09:00': 'taken' } });
    expect(taken(busy('calendar', DAY, '10:00', '11:00'))).toEqual({ '10:00': 'taken', '10:30': 'taken' });
    expect(taken(busy('calendar', DAY, '10:15', '10:45'))).toEqual({ '10:00': 'taken', '10:30': 'taken' });
  });

  test('wait for a confirmation while only what is not confirmed takes them', () => {
    expect(taken({ ...busy('calendar', DAY, '10:00', '11:00'), unconfirmed: true }, busy('session', DAY, '10:30', '11:00'))).toEqual({ '10:00': 'pending', '10:30': 'taken' });
    expect(taken(busy('hold', DAY, '09:00', '09:30'))).toEqual({ '09:00': 'pending' });
  });

  test('keep to the clock on the days it changes', () => {
    const [spring, now] = ['2027-03-28', at('2027-03-20', '08:00')];
    expect(tourDays([busy('calendar', spring, '09:00', '09:30')], now).taken).toEqual({ [spring]: { '09:00': 'taken' } });
  });
});

describe('a tour', () => {
  let db: MemoryD1;
  let account: ReturnType<typeof icloud>;
  let failing: ((method: string) => boolean) | undefined;
  const failures = spyOn(console, 'error').mockImplementation(() => {});
  const network = spyOn(globalThis, 'fetch');
  afterAll(() => {
    failures.mockRestore();
    network.mockRestore();
    setSystemTime();
    mock.module('@gaw/contact/endpoint.ts', () => real);
  });
  beforeEach(() => {
    setSystemTime(NOW);
    forgetCalendar();
    db = memoryD1();
    account = icloud([['Test', []]]);
    failing = undefined;
    network.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
      if (failing?.(init?.method ?? 'GET')) return new Response(null, { status: 503 });
      return account.fetch(input, init);
    }) as typeof fetch);
    mails.length = waited.length = 0;
    delivers = human = true;
    for (const name of Object.keys(env)) delete env[name];
    Object.assign(env, { DB: db, ICLOUD_USER: 'name@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop', STUDIO_CALENDAR: 'Test', MAIL_TO: 'studio@example.com' });
  });

  const context = (now = NOW) => tourContext(db, ORIGIN, { MAIL_TO: 'studio@example.com' }, {}, now);
  const rows = () => db.sqlite.query('SELECT status FROM tours').all().map((row) => (row as { status: string }).status);
  const event = () => [...account.written.values()].join();
  /** The token in the link of the studio's mail. */
  const token = () => /\/recording\/tour\/(\S+)/.exec(mails[0]!.text)![1]!;
  const ask = async () => {
    expect(await requestTour(WISH, await context())).toBe('sent');
    return (await tourOf(db, token()))!;
  };

  test('asked for is unconfirmed in the calendar, without a word about the visitor, and in a mail to the studio', async () => {
    const tour = await ask();
    expect(tour).toMatchObject({ ...WISH, status: 'pending' });
    expect(event()).toContain('STATUS:TENTATIVE');
    for (const word of ['Jana', 'jana@', 'demo', token()]) expect(event()).not.toContain(word);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBeUndefined();
    expect(mails[0]!.replyTo).toBe(WISH.email);
    for (const part of ['Jana {{link}}', WISH.message, 'středa 6. ledna 2027, 10:00–10:30', `${ORIGIN}/cs/recording/tour/`]) expect(mails[0]!.text).toContain(part);
    expect(await requestTour({ ...WISH, email: 'petr@example.com' }, await context())).toBe('taken');
  });

  test('two asked for at once: one has it', async () => {
    const both = await Promise.all([requestTour(WISH, await context()), requestTour({ ...WISH, email: 'petr@example.com' }, await context())]);
    expect(both.sort()).toEqual(['sent', 'taken']);
    expect(account.written.size).toBe(1);
  });

  test('that could not be written down or announced keeps no time', async () => {
    delivers = false;
    expect(await requestTour(WISH, await context())).toBe('failed');
    expect([rows(), account.written.size]).toEqual([[], 0]);
    delivers = true;
    failing = (method) => method === 'PUT';
    expect(await requestTour(WISH, await context())).toBe('failed');
    expect([rows(), mails]).toEqual([[], []]);
    failing = () => true;
    forgetCalendar();
    expect(await requestTour(WISH, await context())).toBe('failed');
    expect([rows(), mails]).toEqual([[], []]);
  });

  test('confirmed is confirmed in the calendar, and the visitor gets the address; then it is settled', async () => {
    const tour = await ask();
    expect(await decideTour(tour, 'confirmed', await context())).toBe('done');
    expect(event()).toContain('STATUS:CONFIRMED');
    expect(mails[1]).toMatchObject({ to: WISH.email, replyTo: 'studio@example.com' });
    expect(mails[1]!.text).toContain('Šimáčkova');
    for (const status of ['declined', 'confirmed'] as const) expect(await decideTour(tour, status, await context())).toBe('settled');
    expect(mails).toHaveLength(2);
    expect(event()).toContain('STATUS:CONFIRMED');
  });

  test('declined frees its time, and the visitor is asked to pick another', async () => {
    const tour = await ask();
    expect(await decideTour(tour, 'declined', await context())).toBe('done');
    expect(account.written.size).toBe(0);
    expect(mails[1]!.text).toContain(`${ORIGIN}/cs/recording/tour`);
    expect(mails[1]!.text).not.toContain(token());
    expect(await requestTour({ ...WISH, email: 'petr@example.com' }, await context())).toBe('sent');
  });

  test('a decision that did not get into the calendar can be made again; one whose mail failed says so', async () => {
    const tour = await ask();
    failing = (method) => method === 'PUT' || method === 'DELETE';
    for (const status of ['confirmed', 'declined'] as const) expect(await decideTour(tour, status, await context())).toBe('failed');
    expect(rows()).toEqual(['pending']);
    failing = undefined;
    delivers = false;
    expect(await decideTour(tour, 'confirmed', await context())).toBe('unsent');
    expect(rows()).toEqual(['confirmed']);
  });

  test('whose time has come is not decided any more', async () => {
    expect(await decideTour(await ask(), 'confirmed', await context(TEN.start))).toBe('settled');
    expect(rows()).toEqual(['pending']);
  });

  test('that is over is followed by one mail, unless it left the calendar', async () => {
    const tour = await ask();
    await decideTour(tour, 'confirmed', await context());
    mails.length = 0;
    await afterTours(await context(TEN.end - 1));
    expect(mails).toEqual([]);
    delivers = false;
    await afterTours(await context(TEN.end));
    delivers = true;
    for (let i = 0; i < 2; i++) await afterTours(await context(TEN.end));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain(`${ORIGIN}/cs/recording/book`);

    db.sqlite.run('UPDATE tours SET followed_up_at = NULL');
    account.written.clear();
    await afterTours(await context(TEN.end));
    expect(mails).toHaveLength(1);
    await afterTours(await context(TEN.end + 31 * 86_400_000));
    expect(rows()).toEqual([]);
  });

  /** The form as it is posted. */
  const post = (fields: Record<string, string> = {}, path = '/cs/recording/tour') => {
    const body = new URLSearchParams({ date: DAY, time: '10:00', name: ' Jana ', email: WISH.email, message: 'Ahoj', ...fields });
    const url = new URL(ORIGIN + path);
    return askForTour({ url, request: new Request(url, { method: 'POST', body }) }).catch((thrown) => thrown);
  };

  test('the form takes a time once, however many times it is sent, and lets the work finish', async () => {
    expect(await post()).toMatchObject({ status: 303, location: '/cs/recording/tour?sent#contact' });
    expect(waited).toHaveLength(1);
    human = false;
    expect(await post()).toMatchObject({ status: 303 });
    expect([mails.length, rows()]).toEqual([1, ['pending']]);
    human = true;
    expect(await post({ email: 'petr@example.com' })).toMatchObject({ status: 409, data: { code: 'taken', values: { name: ' Jana ', time: '10:00' } } });
  });

  test('the form refuses what is not filled in, not verified or sent too often', async () => {
    for (const bad of [{ date: '' }, { time: '10:10' }, { name: ' ' }, { name: 'x'.repeat(101) }, { email: 'jana' }, { email: 'a@example.com\nBcc: b@example.com' }, { message: 'x'.repeat(2001) }] as Record<string, string>[]) {
      expect(await post(bad)).toMatchObject({ status: 400, data: { code: 'invalid' } });
    }
    human = false;
    expect(await post()).toMatchObject({ status: 400, data: { code: 'verification' } });
    env.CONTACT_LIMITER = { limit: async () => ({ success: false }) };
    expect(await post()).toMatchObject({ status: 429, data: { code: 'rate' } });
    delete env.CONTACT_LIMITER;
    human = true;
    delete env.STUDIO_CALENDAR;
    expect(await post()).toMatchObject({ status: 502, data: { code: 'failed' } });
    expect([mails, rows()]).toEqual([[], []]);
  });

  test('the page offers the free times, none when they are not known, and thanks without looking', async () => {
    await ask();
    expect(await tourPage({ url: new URL(`${ORIGIN}/recording/tour`) })).toMatchObject({ sent: false, days: { taken: { [DAY]: { '10:00': 'pending' } } } });
    const asked = account.asked.length;
    expect(await tourPage({ url: new URL(`${ORIGIN}/recording/tour?sent`) })).toEqual({ sent: true });
    expect(account.asked.length).toBe(asked);
    failing = () => true;
    forgetCalendar();
    expect(await tourPage({ url: new URL(`${ORIGIN}/recording/tour`) })).toEqual({ sent: false });
  });

  test("the studio's page shows a request without deciding, and decides on a press", async () => {
    await ask();
    const params = { token: token() };
    const url = new URL(`${ORIGIN}/cs/recording/tour/${params.token}`);
    const headers: Record<string, string> = {};
    const setHeaders = (more: Record<string, string>) => void Object.assign(headers, more);
    expect(await decisionPage({ params, url, setHeaders })).toEqual({ when: 'středa 6. ledna 2027, 10:00–10:30', tour: { name: WISH.name, email: WISH.email, message: WISH.message, status: 'pending' }, over: false, note: undefined });
    expect(headers).toMatchObject({ 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'same-origin' });
    expect(rows()).toEqual(['pending']);
    const press = (status: 'confirmed' | 'declined', params_ = params) => decision(status)({ params: params_, url }).catch((thrown) => thrown);
    expect(await press('confirmed')).toMatchObject({ status: 303, location: url.pathname });
    expect(await press('declined')).toMatchObject({ status: 303, location: `${url.pathname}?settled` });
    expect(rows()).toEqual(['confirmed']);
    for (const bad of ['x', params.token.replace(/./g, 'A')]) {
      expect(await decisionPage({ params: { token: bad }, url, setHeaders }).catch((thrown) => thrown)).toMatchObject({ status: 404 });
      expect(await press('declined', { token: bad })).toMatchObject({ status: 404 });
    }
  });
});

test('the mails are complete in every language', async () => {
  const { visitorMail } = await import('./tour-mails.ts');
  for (const locale of ['cs', 'en', 'de'] as const) {
    for (const what of ['confirmed', 'declined', 'after'] as const) {
      const tour: Tour = { ...WISH, locale, id: 'tour-1', status: 'confirmed' };
      const { subject, text } = visitorMail(tour, what, ORIGIN, 'studio@example.com');
      expect(`${subject}${text}`).not.toMatch(/\{\{|undefined/);
      expect(subject).not.toContain('\n');
    }
  }
});
