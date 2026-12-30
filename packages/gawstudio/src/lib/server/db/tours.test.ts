import { beforeEach, describe, expect, test } from 'bun:test';

import { BookingRepository, TourRepository } from './index.ts';
import type { D1Like } from './index.ts';
import { memoryD1 } from './testing.ts';

const NOW = Date.parse('2027-01-04T09:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = NOW + 2 * DAY;
const asked = { id: 'tour-1', start: START, end: START + HOUR / 2, name: 'Jana', email: 'name@example.com', message: '', locale: 'cs' } as const;

let db: D1Like;
let tours: TourRepository;
const revision = async () => (await new BookingRepository(db).load(NOW)).revision;

beforeEach(() => {
  db = memoryD1();
  tours = new TourRepository(db);
});

describe('a request', () => {
  test('is stored, found by its token and counts as a change of what is booked', async () => {
    const before = await revision();
    expect(await tours.request(asked, 'hash', before, NOW)).toBe(true);
    expect(await tours.byToken('hash')).toEqual({ ...asked, status: 'pending' });
    expect(await tours.byToken('other')).toBeUndefined();
    expect(await revision()).toBe(before + 1);
  });

  test('is not stored when the booking changed since the caller looked', async () => {
    const before = await revision();
    await tours.request(asked, 'hash', before, NOW);
    const later = { ...asked, id: 'tour-2', start: START + HOUR, end: START + 1.5 * HOUR };
    expect(await tours.request(later, 'hash-2', before, NOW)).toBe(false);
    expect(await revision()).toBe(before + 1);
    expect(await tours.request(later, 'hash-2', before + 1, NOW)).toBe(true);
  });

  test('keeps its time to itself until the calendar does, unless it is declined', async () => {
    await tours.request(asked, 'hash', await revision(), NOW);
    const again = async (now: number, id: string) => tours.request({ ...asked, id }, id, await revision(), now);
    expect(await again(NOW + 1000, 'tour-2')).toBe(false);
    expect(await again(NOW + 6 * 60_000, 'tour-3')).toBe(true);
    await tours.decide('tour-3', 'declined', NOW);
    expect(await again(NOW + 7 * 60_000, 'tour-4')).toBe(true);
  });

  test('sent twice is told from a new one', async () => {
    await tours.request(asked, 'hash', await revision(), NOW);
    expect(await tours.justAsked(asked.email, START, NOW + 1000)).toBe(true);
    expect(await tours.justAsked('other@example.com', START, NOW + 1000)).toBe(false);
    expect(await tours.justAsked(asked.email, START + 1, NOW + 1000)).toBe(false);
    expect(await tours.justAsked(asked.email, START, NOW + HOUR)).toBe(false);
  });
});

test('is decided once, and can be taken back', async () => {
  await tours.request(asked, 'hash', await revision(), NOW);
  const both = await Promise.all([tours.decide('tour-1', 'confirmed', NOW), tours.decide('tour-1', 'declined', NOW)]);
  expect(both).toEqual([true, false]);
  expect((await tours.byToken('hash'))?.status).toBe('confirmed');
  await tours.undecide('tour-1');
  expect(await tours.decide('tour-1', 'declined', NOW)).toBe(true);
  await tours.remove('tour-1');
  expect(await tours.byToken('hash')).toBeUndefined();
});

test('the visitor is written to once, after a confirmed tour, and within two days', async () => {
  await tours.request(asked, 'hash', await revision(), NOW);
  const ids = async (now: number) => (await tours.toFollowUp(now)).map(({ id }) => id);
  expect(await ids(asked.end)).toEqual([]);
  await tours.decide('tour-1', 'confirmed', NOW);
  expect(await ids(asked.end - 1)).toEqual([]);
  expect(await ids(asked.end)).toEqual(['tour-1']);
  expect(await ids(asked.end + 2 * DAY)).toEqual([]);
  expect(await tours.claimFollowUp('tour-1', asked.end)).toBe(true);
  expect(await tours.claimFollowUp('tour-1', asked.end)).toBe(false);
  expect(await ids(asked.end)).toEqual([]);
  await tours.releaseFollowUp('tour-1');
  expect(await ids(asked.end)).toEqual(['tour-1']);
});

test('is deleted 30 days after it was', async () => {
  await tours.request(asked, 'hash', await revision(), NOW);
  expect(await tours.purge(asked.end + 30 * DAY - 1)).toBe(0);
  expect(await tours.purge(asked.end + 30 * DAY)).toBe(1);
});
