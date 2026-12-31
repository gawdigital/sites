import { beforeEach, describe, expect, test } from 'bun:test';

import { at, span } from './booking/testing.ts';
import { icloud, strict } from './calendars/testing.ts';
import { uidForBooking } from './calendars/index.ts';
import { calendarReader, forgetCalendar, studioBusy, studioCalendar } from './studio-calendar.ts';

const binding = { username: 'name@example.com', password: 'abcd-efgh-ijkl-mnop', name: 'Studio - Test' };
const NOW = at('2027-01-04', '10:00');
const TO = at('2027-02-01', '00:00');
const event = (start: string, end: string, ...more: string[]) => [`UID:${start}`, `DTSTART;TZID=Europe/Prague:20270105T${start}00`, `DTEND;TZID=Europe/Prague:20270105T${end}00`, 'SUMMARY:Secret rehearsal', ...more];
const read = (events: string[][], now = NOW) => studioBusy(binding, NOW, TO, now, icloud([['Studio - Test', events]]).fetch);

beforeEach(forgetCalendar);

describe('the studio’s calendar', () => {
  test('every entry takes its time, a tentative, an unanswered and a “free” one too; a cancelled one does not', async () => {
    const busy = await read([
      event('0900', '1000'),
      event('1000', '1100', 'STATUS:TENTATIVE'),
      event('1100', '1200', 'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:name@example.com'),
      event('1200', '1300', 'TRANSP:TRANSPARENT'),
      event('1300', '1400', 'STATUS:CANCELLED'),
    ]);
    expect(busy.map(span)).toEqual(['09:00-10:00', '10:00-11:00', '11:00-12:00', '12:00-13:00']);
    expect(busy.map(({ unconfirmed }) => unconfirmed ?? false)).toEqual([false, true, true, false]);
    expect(new Set(busy.map(({ kind }) => kind))).toEqual(new Set(['calendar']));
  });

  test('an invitation is agreed once everybody invited has answered; whoever invites need not', async () => {
    const who = (name: string, answer = '') => `ATTENDEE${answer && `;PARTSTAT=${answer}`}:mailto:${name}@example.com`;
    const busy = await read([
      event('0900', '1000', 'ORGANIZER:mailto:a@example.com', who('a'), who('b', 'ACCEPTED'), who('c', 'DECLINED')),
      event('1000', '1100', 'ORGANIZER:mailto:a@example.com', who('b', 'ACCEPTED'), who('c')),
      event('1100', '1200', who('b', 'TENTATIVE')),
    ]);
    expect(busy.map(({ unconfirmed }) => unconfirmed ?? false)).toEqual([false, true, true]);
  });

  test('gives times only, never what an entry says', async () => {
    expect(JSON.stringify(await read([event('0900', '1000')]))).not.toContain('Secret');
  });

  test('a session the site wrote is a session, not a rehearsal', async () => {
    expect(await read([[`UID:${uidForBooking('order-1')}`, ...event('0900', '1300').slice(1)]])).toMatchObject([{ kind: 'session' }]);
  });

  test('reads only the calendar with exactly that name', async () => {
    const { fetch, asked } = icloud([['Studio', [event('0900', '1300')]], ['Studio - Test', []]]);
    expect(await studioBusy(binding, NOW, TO, NOW, strict(fetch))).toEqual([]);
    expect(asked.filter((request) => request.startsWith('REPORT'))).toEqual(['REPORT https://p01-caldav.icloud.com/1/calendars/1/']);
  });

  test('no calendar of that name, or two, is an error, and nothing is read', async () => {
    for (const calendars of [[['Studio', []]], [['Studio - Test', []], ['Studio - Test', []]]] as Parameters<typeof icloud>[0][]) {
      const { fetch, asked } = icloud(calendars);
      await expect(studioBusy(binding, NOW, TO, NOW, fetch)).rejects.toThrow('STUDIO_CALENDAR');
      expect(asked.some((request) => request.startsWith('REPORT'))).toBe(false);
    }
  });

  test('an entry that cannot be read fails the reading: the calendar cannot vouch for a free time', async () => {
    await expect(read([event('0900', '1000'), ['UID:x', 'SUMMARY:No start']])).rejects.toThrow('not read whole');
  });

  test('a silent server fails it once the patience is over', async () => {
    const silent = ((_: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    await expect(studioBusy(binding, NOW, TO, NOW, silent, { patience: 5 })).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  test('refused credentials fail it, and are not tried again for ten minutes', async () => {
    let asked = 0;
    const refused = (async () => (asked++, new Response(null, { status: 401 }))) as unknown as typeof fetch;
    for (const later of [0, 599_000]) await expect(studioBusy(binding, NOW, TO, NOW + later, refused)).rejects.toMatchObject({ kind: 'auth' });
    expect(asked).toBe(1);
    await expect(studioBusy(binding, NOW, TO, NOW + 600_000, refused)).rejects.toMatchObject({ kind: 'auth' });
    expect(asked).toBe(2);
  });

  test('any other failure stands for half a minute, and says nothing of the account’s address', async () => {
    await read([]);
    let asked = 0;
    const down = (async () => (asked++, new Response(null, { status: 503 }))) as unknown as typeof fetch;
    const failed = (later: number) => studioBusy(binding, NOW, TO, NOW + 60_000 + later, down).catch((cause: Error) => cause.message);
    expect(await failed(0)).toBe('REPORT: HTTP 503');
    const once = asked;
    await failed(29_000);
    expect(asked).toBe(once);
    // The address is still good: only the events are asked for again.
    const { fetch, asked: requests } = icloud([['Studio - Test', []]]);
    await studioBusy(binding, NOW, TO, NOW + 90_000, fetch);
    expect(requests).toHaveLength(1);
  });

  test('a room and somebody only told of it need not answer', async () => {
    const busy = await read([event('0900', '1000', 'ATTENDEE;CUTYPE=ROOM:mailto:room@example.com', 'ATTENDEE;ROLE=NON-PARTICIPANT:mailto:name@example.com')]);
    expect(busy).toMatchObject([{ kind: 'calendar' }]);
    expect(busy[0]!.unconfirmed).toBeUndefined();
  });

  test('is asked once a minute, and its address is looked up once', async () => {
    const { fetch, asked } = icloud([['Studio - Test', []]]);
    const again = (later: number) => studioBusy(binding, NOW, TO, NOW + later, fetch);
    await again(0);
    expect(asked).toHaveLength(4);
    await again(59_000);
    expect(asked).toHaveLength(4);
    await again(60_000);
    expect(asked.slice(4)).toEqual(['REPORT https://p01-caldav.icloud.com/1/calendars/0/']);
  });

  test('a longer range, or another calendar, is not answered from the last reading', async () => {
    const { fetch, asked } = icloud([['Studio - Test', []], ['Studio', []]]);
    await studioBusy(binding, NOW, TO, NOW, fetch);
    await studioBusy(binding, NOW, TO + 1, NOW, fetch);
    await studioBusy({ ...binding, name: 'Studio' }, NOW, TO, NOW, fetch);
    expect(asked.filter((request) => request.startsWith('REPORT'))).toHaveLength(3);
  });

  test('after a failure the calendar is looked for again', async () => {
    await read([]);
    const gone = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
    await expect(studioBusy(binding, NOW, TO, NOW + 60_000, gone)).rejects.toMatchObject({ kind: 'not-found' });
    const { fetch, asked } = icloud([['Studio - Test', []]]);
    await studioBusy(binding, NOW, TO, NOW + 90_000, fetch);
    expect(asked).toHaveLength(4);
  });

  test('taking a time asks iCloud whatever is remembered, a failure too', async () => {
    const down = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
    await expect(studioBusy(binding, NOW, TO, NOW, down)).rejects.toThrow('503');
    const { fetch, asked } = icloud([['Studio - Test', [event('0900', '1000')]]]);
    expect(await studioBusy(binding, NOW, TO, NOW + 1, fetch, { fresh: true })).toHaveLength(1);
    await studioBusy(binding, NOW, TO, NOW + 2, fetch, { fresh: true });
    expect(asked.filter((request) => request.startsWith('REPORT'))).toHaveLength(2);
  });
});

describe('an event of ours', () => {
  const tour = { bookingId: 'tour-1', start: at('2027-01-05', '10:00'), end: at('2027-01-05', '10:30'), summary: 'Tour' };

  test('is written, read back as what it is, confirmed and removed; every page after it sees it', async () => {
    const { fetch } = icloud([['Studio - Test', []]]);
    const seen = () => studioBusy(binding, NOW, TO, NOW, fetch);
    expect(await seen()).toEqual([]);
    const calendar = studioCalendar(binding, NOW, fetch);
    await calendar.write({ ...tour, tentative: true });
    expect(await seen()).toEqual([{ start: tour.start, end: tour.end, kind: 'tour', unconfirmed: true, booking: 'tour-1' }]);
    await calendar.write(tour);
    expect(await seen()).toEqual([{ start: tour.start, end: tour.end, kind: 'tour', booking: 'tour-1' }]);
    expect(await calendar.read(NOW, TO)).toEqual(await seen());
    await calendar.write({ ...tour, bookingId: 'order-1' });
    expect((await seen()).map(({ kind }) => kind)).toEqual(['tour', 'session']);
    await calendar.remove('tour-1');
    await calendar.remove('tour-1');
    expect((await seen()).map(({ kind }) => kind)).toEqual(['session']);
  });

  test('is removed from the calendar made again under the same name', async () => {
    const before = icloud([['Studio - Test', []]]);
    await studioBusy(binding, NOW, TO, NOW, before.fetch);
    const after = icloud([['Studio - Test', []], ['Studio - Test', []]], { gone: [0] });
    // Listed once, at its new address.
    const calendars = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await after.fetch(input, init);
      return String(input).endsWith('/calendars/') && response.ok ? new Response((await response.text()).replace(/<response><href>[^<]*\/0\/<\/href>.*?<\/response>/, ''), { status: 207 }) : response;
    }) as typeof fetch;
    const fresh = studioCalendar({ ...binding }, NOW, calendars);
    const url = 'https://p01-caldav.icloud.com/1/calendars/1/';
    forgetCalendar();
    await fresh.write(tour);
    expect([...after.written.keys()][0]).toStartWith(url);
    // An instance that still remembers the old address.
    forgetCalendar();
    await studioBusy(binding, NOW, TO, NOW, before.fetch);
    await fresh.remove('tour-1');
    expect(after.written.size).toBe(0);
  });

  test('goes to the calendar with that name only', async () => {
    const { fetch, asked } = icloud([['Studio', []], ['Studio - Test', []]]);
    await studioCalendar(binding, NOW, fetch).write(tour);
    expect(asked.filter((request) => request.startsWith('PUT')).every((request) => request.includes('/calendars/1/'))).toBe(true);
    await expect(studioCalendar({ ...binding, name: 'Other' }, NOW, fetch).write(tour)).rejects.toMatchObject({ kind: 'not-found' });
  });

  test('a calendar that moved is looked up again', async () => {
    await studioBusy(binding, NOW, TO, NOW, icloud([['Studio - Test', []]]).fetch);
    const { fetch, asked } = icloud([[ 'Studio', []], ['Studio - Test', []]], { gone: [0] });
    await studioCalendar(binding, NOW, fetch).write(tour);
    expect(asked.at(-1)).toContain('PUT https://p01-caldav.icloud.com/1/calendars/1/');
  });
});

test('an entry of a calendar that blocks services is taken for good, a tentative one too: nobody confirms it', async () => {
  const { fetch } = icloud([['Test', []], ['Holidays', [['UID:b', 'STATUS:TENTATIVE', 'DTSTART;TZID=Europe/Prague:20270106T100000', 'DTEND;TZID=Europe/Prague:20270106T110000']]]]);
  const read = await calendarReader(binding, NOW, fetch).blocking('1', NOW, TO);
  expect(read).toEqual([{ kind: 'blocked', start: Date.parse('2027-01-06T09:00Z'), end: Date.parse('2027-01-06T10:00Z') }]);
});
