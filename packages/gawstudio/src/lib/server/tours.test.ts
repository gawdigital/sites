import { afterAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test';

import type { Mail } from '@gaw/contact/form.ts';

import { at, busy } from './booking/testing.ts';
import type { Busy } from './booking/index.ts';
import { icloud } from './calendars/testing.ts';
import { BlockingRepository } from './db/index.ts';
import type { Tour } from './db/index.ts';
import { memoryD1 } from './db/testing.ts';
import type { MemoryD1 } from './db/testing.ts';
import { TOUR_TIMES } from '../tour-times.ts';
import { forgetCalendar } from './studio-calendar.ts';

const env: Record<string, unknown> = {};
const waited: Promise<unknown>[] = [];
mock.module('cloudflare:workers', () => ({ env, waitUntil: (work: Promise<unknown>) => void waited.push(work) }));
/** What leaves by the `send_email` binding; Turnstile's answer comes from the mocked network. */
const mails: (Mail & { from: string })[] = [];
let delivers = true;
let human = true;
const SEND_EMAIL = {
  send: async (mail: (typeof mails)[number]) => {
    if (!delivers) throw new Error('down');
    mails.push(mail);
  },
};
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

  test('end with the second tour of a day, by the studio\'s clock', () => {
    const all = (why: 'taken' | 'pending') => Object.fromEntries(TOUR_TIMES.map((time) => [time, why]));
    const [first, second] = [busy('tour', DAY, '09:00', '09:30'), busy('tour', DAY, '12:00', '12:30')];
    expect(taken(first)).toEqual({ '09:00': 'taken' });
    expect(taken(first, busy('session', DAY, '12:00', '12:30'))).toEqual({ '09:00': 'taken', '12:00': 'taken' });
    expect(taken(first, second)).toEqual(all('taken'));
    expect(taken(first, { ...second, unconfirmed: true })).toEqual({ ...all('pending'), '09:00': 'taken' });
    // Just after midnight here it is still the day before by UTC.
    expect(taken(first, busy('tour', '2027-01-07', '00:15', '00:45'))).toEqual({ '09:00': 'taken' });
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
  });
  beforeEach(() => {
    setSystemTime(NOW);
    forgetCalendar();
    db = memoryD1();
    account = icloud([['Test', []]]);
    failing = undefined;
    network.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('https://challenges.cloudflare.com/')) return Response.json({ success: human });
      if (failing?.(init?.method ?? 'GET')) return new Response(null, { status: 503 });
      return account.fetch(input, init);
    }) as typeof fetch);
    mails.length = waited.length = 0;
    delivers = human = true;
    for (const name of Object.keys(env)) delete env[name];
    Object.assign(env, { DB: db, ICLOUD_USER: 'name@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop', STUDIO_CALENDAR: 'Test', MAIL_TO: 'studio@example.com', SMTP_USER: 'site@example.com', TURNSTILE_SECRET_KEY: 'test', SEND_EMAIL });
  });

  const context = (now = NOW) => tourContext(db, ORIGIN, { MAIL_TO: 'studio@example.com', SMTP_USER: 'site@example.com' }, { SEND_EMAIL } as never, now);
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
    expect(mails[0]!.to).toBe('studio@example.com');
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

  /** Somebody at the studio changes an event in the calendar app. */
  const moveTo = (start: string, end: string) => {
    for (const [url, ics] of account.written) account.written.set(url, ics.replace(/(BEGIN:VEVENT.*?)DTSTART[^\r]*/s, `$1DTSTART:${start}`).replace(/DTEND[^\r]*/, `DTEND:${end}`));
  };
  const LATER = 10 * 60_000;

  test('is not confirmed at a time that became somebody else\'s after its event was deleted', async () => {
    const tour = await ask();
    account.written.clear();
    mails.length = 0;
    expect(await requestTour({ ...WISH, email: 'petr@example.com' }, await context(NOW + LATER))).toBe('sent');
    const other = (await tourOf(db, token()))!;
    expect(await decideTour(tour, 'confirmed', await context(NOW + LATER))).toBe('clash');
    expect(await decideTour(other, 'confirmed', await context(NOW + LATER))).toBe('done');
    expect([mails.length, account.written.size, rows().sort()]).toEqual([2, 1, ['confirmed', 'pending']]);
    expect(await decideTour(tour, 'declined', await context(NOW + LATER))).toBe('done');
    expect(account.written.size).toBe(1);
  });

  test('two confirmed at once for one time: one has it', async () => {
    const tour = await ask();
    account.written.clear();
    mails.length = 0;
    await requestTour({ ...WISH, email: 'petr@example.com' }, await context(NOW + LATER));
    const other = (await tourOf(db, token()))!;
    account.written.clear();
    mails.length = 0;
    const both = await Promise.all([tour, other].map(async (each) => decideTour(each, 'confirmed', await context(NOW + 2 * LATER))));
    expect(both.sort()).toEqual(['clash', 'done']);
    expect([mails.length, account.written.size]).toEqual([1, 1]);
  });

  test('whose event was only deleted is written again when it is confirmed', async () => {
    const tour = await ask();
    account.written.clear();
    expect(await decideTour(tour, 'confirmed', await context(NOW + LATER))).toBe('done');
    expect(event()).toContain('STATUS:CONFIRMED');
  });

  test('moved in the calendar is confirmed at its new time, once the studio has seen it', async () => {
    const tour = await ask();
    moveTo('20270107T140000Z', '20270107T143000Z');
    expect(await decideTour(tour, 'confirmed', await context())).toBe('moved');
    expect([mails.length, rows()]).toEqual([1, ['pending']]);
    const moved = (await tourOf(db, token()))!;
    expect(moved.start).toBe(Date.parse('2027-01-07T14:00Z'));
    expect(await decideTour(moved, 'confirmed', await context())).toBe('done');
    expect(mails[1]!.text).toContain('čtvrtek 7. ledna 2027, 15:00–15:30');
    expect(event()).toContain('DTSTART;TZID=Europe/Prague:20270107T150000\r\n');
  });

  test('moved after it was confirmed is followed by its mail when it is really over', async () => {
    await decideTour(await ask(), 'confirmed', await context());
    mails.length = 0;
    moveTo('20270107T140000Z', '20270107T143000Z');
    await afterTours(await context(TEN.end));
    await afterTours(await context(TEN.end));
    expect(mails).toHaveLength(0);
    await afterTours(await context(Date.parse('2027-01-07T14:30Z')));
    expect(mails).toHaveLength(1);
  });

  test('that could not be taken back leaves no time taken for good', async () => {
    delivers = false;
    failing = (method) => method === 'DELETE';
    expect(await requestTour(WISH, await context())).toBe('failed');
    expect([rows(), account.written.size]).toEqual([['pending'], 1]);
    failing = undefined;
    delivers = true;
    expect(await requestTour({ ...WISH, email: 'petr@example.com' }, await context())).toBe('sent');
    expect([rows(), account.written.size, mails.length]).toEqual([['pending'], 1, 1]);
  });

  test('cut short before the studio heard of it is removed by the hourly run', async () => {
    await ask();
    db.sqlite.run('UPDATE tours SET announced_at = NULL');
    await afterTours(await context(NOW + 60_000));
    expect(rows()).toEqual(['pending']);
    await afterTours(await context(NOW + LATER));
    expect([rows(), account.written.size]).toEqual([[], 0]);
  });

  test('a decision cut short, or without its mail, is finished by a press or by the hourly run', async () => {
    const tour = await ask();
    // The Worker stopped right after the row was decided.
    db.sqlite.run(`UPDATE tours SET status = 'confirmed', decided_at = ${NOW}`);
    expect(await decideTour(tour, 'confirmed', await context(NOW + 1000))).toBe('settled');
    delivers = false;
    expect(await decideTour(tour, 'confirmed', await context(NOW + LATER))).toBe('unsent');
    expect(event()).toContain('STATUS:CONFIRMED');
    expect((await tourOf(db, token()))!.told).toBe(false);
    delivers = true;
    await afterTours(await context(NOW + LATER + 1000));
    await afterTours(await context(NOW + 3 * LATER));
    expect(mails).toHaveLength(2);
    expect((await tourOf(db, token()))!.told).toBe(true);
  });

  /** The database refuses what matches, so many times. */
  const refusing = (what: RegExp, times: number) => {
    const real = db.prepare.bind(db);
    let left = times;
    return spyOn(db, 'prepare').mockImplementation((sql: string) => {
      if (what.test(sql) && left-- > 0) throw new Error('D1 is busy');
      return real(sql);
    });
  };

  test('confirmed once stays confirmed when the calendar fails the second time, and its visitor still hears of it', async () => {
    await ask();
    delivers = false;
    expect(await decideTour((await tourOf(db, token()))!, 'confirmed', await context())).toBe('unsent');
    delivers = true;
    failing = (method) => method === 'PUT';
    expect(await decideTour((await tourOf(db, token()))!, 'confirmed', await context())).toBe('failed');
    expect(rows()).toEqual(['confirmed']);
    failing = undefined;
    await afterTours(await context(NOW + LATER));
    expect([mails.length, (await tourOf(db, token()))!.told]).toEqual([2, true]);
  });

  test('nobody was told of is not followed by a mail about how it was', async () => {
    delivers = true;
    const tour = await ask();
    delivers = false;
    await decideTour(tour, 'confirmed', await context());
    delivers = true;
    mails.length = 0;
    await afterTours(await context(TEN.end));
    expect(mails).toEqual([]);
  });

  test('moved to a later time is still to be decided after the first one has passed', async () => {
    const tour = await ask();
    moveTo('20270107T140000Z', '20270107T143000Z');
    const later = TEN.end + LATER;
    expect(await decideTour(tour, 'confirmed', await context(later))).toBe('moved');
    expect(await decideTour((await tourOf(db, token()))!, 'confirmed', await context(later))).toBe('done');
    expect(mails[1]!.text).toContain('čtvrtek 7. ledna 2027, 15:00–15:30');
  });

  test('moved to a time that has passed is settled, not written back to the first one', async () => {
    const tour = await ask();
    moveTo('20270105T090000Z', '20270105T093000Z');
    expect(await decideTour(tour, 'confirmed', await context(Date.parse('2027-01-05T12:00Z')))).toBe('settled');
    expect([mails.length, rows()]).toEqual([1, ['pending']]);
    expect(event()).toContain('20270105T090000Z');
  });

  test('called off in the calendar before its visitor heard of it is not written again, and can be declined', async () => {
    await ask();
    delivers = false;
    await decideTour((await tourOf(db, token()))!, 'confirmed', await context());
    delivers = true;
    account.written.clear();
    const confirmed = (await tourOf(db, token()))!;
    expect(await decideTour(confirmed, 'confirmed', await context())).toBe('gone');
    expect([mails.length, account.written.size]).toEqual([1, 0]);
    expect(await decideTour(confirmed, 'declined', await context())).toBe('done');
    expect([mails.length, rows()]).toEqual([2, ['declined']]);
    expect(await decideTour((await tourOf(db, token()))!, 'confirmed', await context())).toBe('settled');
  });

  test('a database that fails for a moment changes nothing about what was sent', async () => {
    let prepare = refusing(/SET announced_at/, 2);
    const tour = await ask();
    prepare.mockRestore();
    prepare = refusing(/SET told_at/, 2);
    expect(await decideTour(tour, 'confirmed', await context())).toBe('done');
    prepare.mockRestore();
    expect((await tourOf(db, token()))!.told).toBe(true);
    await requestTour({ ...WISH, ...tourAt(DAY, '12:00')! }, await context());
    prepare = refusing(/SET told_at/, 99);
    mails.shift();
    mails.shift();
    expect(await decideTour((await tourOf(db, token()))!, 'confirmed', await context())).toBe('done');
    prepare.mockRestore();
  });

  test('two at once cannot both be the last one an address may have', async () => {
    expect(await requestTour(WISH, await context())).toBe('sent');
    const both = await Promise.all(['12:00', '13:00'].map(async (time) => requestTour({ ...WISH, ...tourAt(DAY, time)! }, await context())));
    expect(both.sort()).toEqual(['many', 'sent']);
  });

  test('is the last one of its day when it is the second, also while the first ones are being written', async () => {
    const other = async (time: string, email: string, day = DAY) => requestTour({ ...WISH, ...tourAt(day, time)!, email }, await context());
    expect(await other('10:00', 'a@example.com')).toBe('sent');
    const both = await Promise.all([other('12:00', 'b@example.com'), other('13:00', 'c@example.com')]);
    expect(both.sort()).toEqual(['sent', 'taken']);
    expect(await other('15:00', 'd@example.com')).toBe('taken');
    account.written.clear();
    expect(await other('15:00', 'd@example.com')).toBe('taken');
    expect(await other('15:00', 'd@example.com', '2027-01-07')).toBe('sent');
  });

  test('leaves its day to another once it is declined', async () => {
    const tour = await ask();
    expect(await requestTour({ ...WISH, ...tourAt(DAY, '12:00')!, email: 'b@example.com' }, await context())).toBe('sent');
    expect(await decideTour(tour, 'declined', await context())).toBe('done');
    expect(await requestTour({ ...WISH, ...tourAt(DAY, '13:00')!, email: 'c@example.com' }, await context())).toBe('sent');
  });

  test('is not offered where a calendar blocks tours, and one asked for before can still be confirmed', async () => {
    const tour = await ask();
    const day = [['UID:x', 'DTSTART;VALUE=DATE:20270106', 'DTEND;VALUE=DATE:20270107', 'SUMMARY:x']];
    const { written } = account;
    account = icloud([['Test', []], ['Holidays', day]]);
    for (const [url, ics] of written) account.written.set(url, ics);
    await new BlockingRepository(db).update(0, [{ id: '1', name: 'Holidays', services: ['tour'] }]);
    expect(await requestTour({ ...WISH, ...tourAt(DAY, '15:00')!, email: 'b@example.com' }, await context())).toBe('taken');
    expect(await decideTour(tour, 'confirmed', await context())).toBe('done');
  });

  test('is called taken while the event of whoever has the time is still being written', async () => {
    expect(await requestTour(WISH, await context())).toBe('sent');
    account.written.clear();
    expect(await requestTour({ ...WISH, email: 'petr@example.com' }, await context())).toBe('taken');
  });

  test('confirmed without its visitor knowing, and moved to a later time, is finished after the first one has passed', async () => {
    const tour = await ask();
    delivers = false;
    await decideTour(tour, 'confirmed', await context());
    delivers = true;
    moveTo('20270107T140000Z', '20270107T143000Z');
    const params = { token: token() };
    setSystemTime(TEN.end);
    expect(await decisionPage({ params, url: new URL(`${ORIGIN}/cs/recording/tour/${params.token}`), setHeaders: () => {} })).toMatchObject({ when: 'čtvrtek 7. ledna 2027, 15:00–15:30', over: false });
    setSystemTime(NOW);
    db.sqlite.run(`UPDATE tours SET start_at = ${TEN.start}, end_at = ${TEN.end}`);
    await afterTours(await context(TEN.end));
    await afterTours(await context(TEN.end + 1000));
    expect(mails).toHaveLength(2);
    expect(mails[1]!.text).toContain('čtvrtek 7. ledna 2027, 15:00–15:30');
  });

  test('moved to another year is not written back to its first time', async () => {
    const tour = await ask();
    for (const [start, end] of [['20260106T090000Z', '20260106T093000Z'], ['20280106T090000Z', '20280106T093000Z']] as const) {
      moveTo(start, end);
      expect(await decideTour(tour, 'confirmed', await context())).toBe('gone');
      expect(event()).toContain(start);
    }
    expect([mails.length, rows()]).toEqual([1, ['pending']]);
  });

  test('is not called taken when only the state kept changing', async () => {
    const prepare = spyOn(db, 'batch').mockImplementation(async () => [{ meta: { changes: 0 } }, { meta: { changes: 0 } }] as never);
    expect(await requestTour(WISH, await context())).toBe('failed');
    prepare.mockRestore();
  });

  test('cannot be asked for without end: two to come for an address, twenty that wait', async () => {
    const at = (i: number) => tourAt(`2027-01-${String(6 + Math.floor(i / 2)).padStart(2, '0')}`, i % 2 ? '10:30' : '10:00')!;
    expect(await requestTour({ ...WISH, ...at(0) }, await context())).toBe('sent');
    expect(await requestTour({ ...WISH, ...at(1) }, await context())).toBe('sent');
    expect(await requestTour({ ...WISH, ...at(2), email: WISH.email.toUpperCase() }, await context())).toBe('many');
    for (let i = 2; i < 20; i++) expect(await requestTour({ ...WISH, ...at(i), email: `v${i}@example.com` }, await context())).toBe('sent');
    expect(await requestTour({ ...WISH, ...at(20), email: 'petr@example.com' }, await context())).toBe('many');
  });

  /** The form as it is posted. */
  const post = (fields: Record<string, string> = {}, path = '/cs/recording/tour') => {
    const body = new URLSearchParams({ date: DAY, time: '10:00', name: ' Jana ', email: WISH.email, message: 'Ahoj', 'cf-turnstile-response': 'token', ...fields });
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

  test('the form sent again before the first one is through ends as that one does', async () => {
    let let_go = () => {};
    const held = new Promise<void>((resolve) => (let_go = resolve));
    const send = spyOn(SEND_EMAIL, 'send').mockImplementation(async () => {
      await held;
      throw new Error('down');
    });
    const first = post();
    while (rows().length === 0 || send.mock.calls.length === 0) await Bun.sleep(1);
    const second = post();
    await Bun.sleep(20);
    let_go();
    for (const each of [await first, await second]) expect(each).toMatchObject({ status: 502, data: { code: 'failed' } });
    expect([rows(), account.written.size]).toEqual([[], 0]);
    send.mockRestore();
  });

  test('the form whose verification the same form has just spent ends as that one does', async () => {
    // The first one is still looking at what is free when Turnstile refuses the second one.
    const real = network.getMockImplementation()!;
    let checks = 0;
    network.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('https://challenges.cloudflare.com/')) return Response.json({ success: ++checks === 1 });
      await Bun.sleep(50);
      return real(input, init);
    }) as typeof fetch);
    for (const each of await Promise.all([post(), post()])) expect(each).toMatchObject({ status: 303, location: '/cs/recording/tour?sent#contact' });
    expect([checks, mails.length]).toEqual([2, 1]);
    expect(rows()).toEqual(['pending']);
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
    expect(await decisionPage({ params, url, setHeaders })).toEqual({ when: 'středa 6. ledna 2027, 10:00–10:30', tour: { name: WISH.name, email: WISH.email, message: WISH.message, status: 'pending', told: false }, over: false, note: undefined });
    expect(headers).toMatchObject({ 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'same-origin' });
    expect(rows()).toEqual(['pending']);
    const press = (status: 'confirmed' | 'declined', params_ = params) => decision(status)({ params: params_, url }).catch((thrown) => thrown);
    expect(await press('confirmed')).toMatchObject({ status: 303, location: url.pathname });
    expect(await press('declined')).toMatchObject({ status: 303, location: `${url.pathname}?settled` });
    expect(rows()).toEqual(['confirmed']);
    // Moved in the calendar, and looked at after its first time: a request that waits shows the new one.
    db.sqlite.run("UPDATE tours SET status = 'pending', told_at = NULL");
    moveTo('20270107T140000Z', '20270107T143000Z');
    setSystemTime(TEN.end);
    expect(await decisionPage({ params, url, setHeaders })).toMatchObject({ when: 'čtvrtek 7. ledna 2027, 15:00–15:30', over: false });
    setSystemTime(NOW);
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
      const tour: Tour = { ...WISH, locale, id: 'tour-1', status: 'confirmed', told: false };
      const { subject, text } = visitorMail(tour, what, ORIGIN, 'studio@example.com');
      expect(`${subject}${text}`).not.toMatch(/\{\{|undefined/);
      expect(subject).not.toContain('\n');
    }
  }
});
