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
    // Its link counts once the studio has it.
    expect(await tours.byToken('hash')).toBeUndefined();
    await tours.announce('tour-1', NOW);
    expect(await tours.byToken('hash')).toEqual({ ...asked, status: 'pending', told: false });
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
    expect(await tours.justAsked(asked.email, START, NOW + 1000)).toBe('writing');
    await tours.announce('tour-1', NOW);
    expect(await tours.justAsked(asked.email, START, NOW + 1000)).toBe('announced');
    expect(await tours.justAsked('other@example.com', START, NOW + 1000)).toBeUndefined();
    expect(await tours.justAsked(asked.email, START + 1, NOW + 1000)).toBeUndefined();
    expect(await tours.justAsked(asked.email, START, NOW + HOUR)).toBeUndefined();
  });

  test('the studio was never told of is found once its time is up, or at once when it was given up', async () => {
    await tours.request(asked, 'hash', await revision(), NOW);
    expect(await tours.unannounced(NOW + 1000)).toEqual([]);
    expect(await tours.unannounced(NOW + 5 * 60_000)).toEqual(['tour-1']);
    await tours.abandon('tour-1');
    expect(await tours.unannounced(NOW)).toEqual(['tour-1']);
    expect(await tours.justAsked(asked.email, START, NOW)).toBeUndefined();
    await tours.announce('tour-1', NOW);
    expect(await tours.unannounced(NOW + DAY)).toEqual([]);
  });

  test('counts among the open ones until it is declined or over', async () => {
    await tours.request(asked, 'hash', await revision(), NOW);
    expect(await tours.open('NAME@example.com', NOW)).toEqual({ own: 1, waiting: 1 });
    expect(await tours.open('other@example.com', NOW)).toEqual({ own: 0, waiting: 1 });
    expect(await tours.open(asked.email, START)).toEqual({ own: 0, waiting: 0 });
    await tours.decide('tour-1', 'confirmed', NOW);
    expect(await tours.open(asked.email, NOW)).toEqual({ own: 1, waiting: 0 });
    await tours.undecide('tour-1');
    await tours.decide('tour-1', 'declined', NOW);
    expect(await tours.open(asked.email, NOW)).toEqual({ own: 0, waiting: 0 });
  });
});

test('is decided once, and can be taken back', async () => {
  await tours.request(asked, 'hash', await revision(), NOW);
  await tours.announce('tour-1', NOW);
  const both = await Promise.all([tours.decide('tour-1', 'confirmed', NOW), tours.decide('tour-1', 'declined', NOW)]);
  expect(both).toEqual([true, false]);
  expect((await tours.byToken('hash'))?.status).toBe('confirmed');
  await tours.undecide('tour-1');
  expect(await tours.decide('tour-1', 'declined', NOW)).toBe(true);
  await tours.remove('tour-1');
  expect(await tours.byToken('hash')).toBeUndefined();
});

test('is confirmed only at the revision its time was found free at, and alone at that time', async () => {
  await tours.request(asked, 'hash', await revision(), NOW);
  const later = NOW + HOUR;
  const seen = await revision();
  expect(await tours.decide('tour-1', 'confirmed', later, seen - 1)).toBe(false);
  // Its event was deleted, and somebody else has just asked for the time.
  expect(await tours.request({ ...asked, id: 'tour-2' }, 'hash-2', seen, later)).toBe(true);
  expect(await tours.decide('tour-1', 'confirmed', later, await revision())).toBe(false);
  await tours.remove('tour-2');
  const before = await revision();
  expect(await tours.decide('tour-1', 'confirmed', later, before)).toBe(true);
  expect(await revision()).toBe(before + 1);
  // Its event may not be written yet: the row keeps the time.
  expect(await tours.request({ ...asked, id: 'tour-3' }, 'hash-3', before + 1, later)).toBe(false);
});

test('a decision its visitor does not know of can be made again, or declined after all', async () => {
  await tours.request(asked, 'hash', await revision(), NOW);
  await tours.decide('tour-1', 'confirmed', NOW);
  const can = async (now: number) => [await tours.decidable('tour-1', 'confirmed', now), await tours.decidable('tour-1', 'declined', now), (await tours.unfinished(now)).length];
  expect(await can(NOW + 1000)).toEqual([false, false, 0]);
  expect(await can(NOW + 5 * 60_000)).toEqual([true, true, 1]);
  await tours.untold('tour-1');
  expect(await can(NOW + 1000)).toEqual([true, true, 1]);
  await tours.tell('tour-1', NOW);
  expect(await can(NOW + DAY)).toEqual([false, false, 0]);
  await tours.undecide('tour-1');
  expect(await can(NOW + DAY)).toEqual([false, false, 0]);
});

test('the visitor is written to once, after a confirmed tour, and within two days', async () => {
  await tours.request(asked, 'hash', await revision(), NOW);
  const ids = async (now: number) => (await tours.toFollowUp(now)).map(({ id }) => id);
  expect(await ids(asked.end)).toEqual([]);
  await tours.decide('tour-1', 'confirmed', NOW);
  expect(await ids(asked.end)).toEqual([]);
  await tours.tell('tour-1', NOW);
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
