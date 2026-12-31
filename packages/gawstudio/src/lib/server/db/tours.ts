// The tours of the studio people asked for (migration 0006). The calendar says what is taken; these rows say whose it
// is, and make sure that a request is stored once and decided once.
import { isLocale } from '@gaw/i18n/locale.ts';
import type { Locale } from '@gaw/i18n/locale.ts';

import { changesOf, oneOf, rowsOf } from './d1.ts';
import type { D1Like } from './d1.ts';

export const TOUR_STATUSES = ['pending', 'confirmed', 'declined'] as const;
export type TourStatus = (typeof TOUR_STATUSES)[number];

/** How a request can be decided. */
export type Decision = Exclude<TourStatus, 'pending'>;

export interface Tour {
  /** Also the booking id of its event in the calendar. */
  id: string;
  status: TourStatus;
  start: number;
  end: number;
  name: string;
  email: string;
  message: string;
  locale: Locale;
  /** Whether the visitor has been told how it was decided. */
  told: boolean;
}

/** How long asking and deciding may take at most. Until then the row alone keeps its time, and after it the calendar does; what is not finished by then never will be by itself. */
const WRITING = 5 * 60_000;
/** How long after a tour its row, with the visitor's name and address in it, stays. */
export const TOUR_KEPT = 30 * 86_400_000;
/** How long after a tour the mail about it still makes sense: no longer, should the schedule have stood still. */
const FOLLOW_UP_WITHIN = 2 * 86_400_000;

interface Row {
  id: string;
  status: string;
  start_at: number;
  end_at: number;
  name: string;
  email: string;
  message: string;
  locale: string;
  told_at: number | null;
}

const COLUMNS = 'id, status, start_at, end_at, name, email, message, locale, told_at';
/** Whether a row was asked for or decided since `?`, so that its event may not be in the calendar yet. */
const RECENT = 'MAX(created_at, COALESCE(decided_at, 0)) >';
/** See `decidable`: `?2` is the decision, `?3` since when one may still be under way. */
const DECIDABLE = `(status = 'pending' OR (told_at IS NULL AND decided_at <= ?3 AND (status = ?2 OR ?2 = 'declined')))`;
const UNCHANGED = '(SELECT revision FROM booking_revision WHERE id = 1) = ?1';

const tour = (row: Row): Tour => ({
  id: row.id,
  status: oneOf(TOUR_STATUSES, row.status, 'tours.status'),
  start: row.start_at,
  end: row.end_at,
  name: row.name,
  email: row.email,
  message: row.message,
  locale: isLocale(row.locale) ? row.locale : 'en',
  told: row.told_at !== null,
});

export class TourRepository {
  readonly #db: D1Like;

  constructor(db: D1Like) {
    this.#db = db;
  }

  /**
   * Stores a request, whose time the caller found free at `revision` of the booking state (`BookingRepository.load`).
   * `false` when a hold, a session or another request came in between: the caller looks again at what is free.
   */
  async request(asked: Omit<Tour, 'status' | 'told'>, tokenHash: string, revision: number, now: number): Promise<boolean> {
    const results = await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO tours (id, token_hash, status, start_at, end_at, created_at, name, email, message, locale)
           SELECT ?2, ?3, 'pending', ?4, ?5, ?6, ?7, ?8, ?9, ?10 WHERE ${UNCHANGED}
             AND NOT EXISTS (SELECT 1 FROM tours WHERE status <> 'declined' AND ${RECENT} ?11 AND start_at < ?5 AND end_at > ?4)`,
        )
        .bind(revision, asked.id, tokenHash, asked.start, asked.end, now, asked.name, asked.email, asked.message, asked.locale, now - WRITING),
      this.#db.prepare('UPDATE booking_revision SET revision = revision + 1 WHERE id = 1 AND EXISTS (SELECT 1 FROM tours WHERE id = ?1)').bind(asked.id),
    ]);
    return changesOf(results[0]) === 1;
  }

  /** Whether another request has just taken a time in `[start, end)`, which the calendar may not show yet. */
  async justTaken({ start, end }: Pick<Tour, 'start' | 'end'>, now: number): Promise<boolean> {
    return (await this.#db.prepare(`SELECT 1 AS found FROM tours WHERE status <> 'declined' AND ${RECENT} ? AND start_at < ? AND end_at > ?`).bind(now - WRITING, end, start).first()) !== null;
  }

  /** The tours in `[start, end)` that were just asked for or decided, which the calendar may not show yet. */
  async recentIn({ start, end }: Pick<Tour, 'start' | 'end'>, now: number): Promise<string[]> {
    const result = await this.#db.prepare(`SELECT id FROM tours WHERE status <> 'declined' AND ${RECENT} ? AND start_at >= ? AND start_at < ?`).bind(now - WRITING, start, end).all<{ id: string }>();
    return rowsOf<{ id: string }>(result).map(({ id }) => id);
  }

  /** How far the same visitor's request for the same time got, if there was one just now: the form sent twice is one request. */
  async justAsked(email: string, start: number, now: number): Promise<'announced' | 'writing' | undefined> {
    const row = await this.#db
      .prepare(`SELECT announced_at FROM tours WHERE status <> 'declined' AND email = ? AND start_at = ? AND created_at > ?`)
      .bind(email, start, now - WRITING)
      .first<{ announced_at: number | null }>();
    return row ? (row.announced_at === null ? 'writing' : 'announced') : undefined;
  }

  /** The tours still to come: how many this address has, and how many wait for the studio's decision. */
  async open(email: string, now: number): Promise<{ own: number; waiting: number }> {
    const row = await this.#db
      .prepare(`SELECT COUNT(CASE WHEN LOWER(email) = LOWER(?1) THEN 1 END) AS own, COUNT(CASE WHEN status = 'pending' THEN 1 END) AS waiting FROM tours WHERE status <> 'declined' AND start_at > ?2`)
      .bind(email, now)
      .first<{ own: number; waiting: number }>();
    return { own: row?.own ?? 0, waiting: row?.waiting ?? 0 };
  }

  /** Notes that the studio has the mail with the link. */
  async announce(id: string, now: number): Promise<void> {
    await this.#db.prepare('UPDATE tours SET announced_at = ? WHERE id = ?').bind(now, id).run();
  }

  /** Gives a request up whose event could not be removed: it is `unannounced` at once. */
  async abandon(id: string): Promise<void> {
    await this.#db.prepare('UPDATE tours SET created_at = 0 WHERE id = ?').bind(id).run();
  }

  /** The requests the studio was never told of, and never will be: their events are to be removed, then they. */
  async unannounced(now: number, limit = 5): Promise<string[]> {
    const result = await this.#db.prepare('SELECT id FROM tours WHERE announced_at IS NULL AND created_at <= ? LIMIT ?').bind(now - WRITING, limit).all<{ id: string }>();
    return rowsOf<{ id: string }>(result).map(({ id }) => id);
  }

  async byToken(tokenHash: string): Promise<Tour | undefined> {
    const row = await this.#db.prepare(`SELECT ${COLUMNS} FROM tours WHERE token_hash = ? AND announced_at IS NOT NULL`).bind(tokenHash).first<Row>();
    return row ? tour(row) : undefined;
  }

  /** Whether a request can be decided so: it waits, or it was decided so and that was not carried through. While the visitor does not know of a confirmation, it can still be declined. */
  async decidable(id: string, status: Decision, now: number): Promise<boolean> {
    return (await this.#db.prepare(`SELECT 1 AS found FROM tours WHERE id = ?1 AND ${DECIDABLE}`).bind(id, status, now - WRITING).first()) !== null;
  }

  /**
   * Decides a request that is `decidable`; `false` when it is not any more. With `revision`, also when the booking state
   * is not what it was when the caller found the time free, or another tour has just taken it.
   */
  async decide(id: string, status: Decision, now: number, revision?: number): Promise<boolean> {
    const set = `UPDATE tours SET status = ?2, decided_at = ?4 WHERE id = ?1 AND ${DECIDABLE}`;
    if (revision === undefined) return changesOf(await this.#db.prepare(set).bind(id, status, now - WRITING, now).run()) === 1;
    const results = await this.#db.batch([
      this.#db
        .prepare(
          `${set} AND (SELECT revision FROM booking_revision WHERE id = 1) = ?5
             AND NOT EXISTS (SELECT 1 FROM tours AS other WHERE other.id <> ?1 AND other.status <> 'declined' AND MAX(other.created_at, COALESCE(other.decided_at, 0)) > ?3
               AND other.start_at < tours.end_at AND other.end_at > tours.start_at)`,
        )
        .bind(id, status, now - WRITING, now, revision),
      // Whoever looked at what is free before this has to look again.
      this.#db.prepare('UPDATE booking_revision SET revision = revision + 1 WHERE id = 1 AND EXISTS (SELECT 1 FROM tours WHERE id = ?1 AND decided_at = ?2)').bind(id, now),
    ]);
    return changesOf(results[0]) === 1;
  }

  /** Takes a decision back that did not get into the calendar. */
  async undecide(id: string): Promise<void> {
    await this.#db.prepare(`UPDATE tours SET status = 'pending', decided_at = NULL WHERE id = ? AND told_at IS NULL`).bind(id).run();
  }

  /** Notes that the visitor knows. */
  async tell(id: string, now: number): Promise<void> {
    await this.#db.prepare('UPDATE tours SET told_at = ? WHERE id = ?').bind(now, id).run();
  }

  /** The decision was not carried through to the visitor: it stands, and can be made again at once. */
  async untold(id: string): Promise<void> {
    await this.#db.prepare('UPDATE tours SET decided_at = 0 WHERE id = ? AND told_at IS NULL').bind(id).run();
  }

  /**
   * The tours still to come that were decided without their visitors knowing. The confirmed ones also when their time
   * passed after `since`: the calendar may have them later.
   */
  async unfinished(now: number, since = now, limit = 10): Promise<Tour[]> {
    const result = await this.#db
      .prepare(`SELECT ${COLUMNS} FROM tours WHERE status <> 'pending' AND told_at IS NULL AND decided_at <= ?1 AND (start_at > ?2 OR (status = 'confirmed' AND start_at > ?3)) ORDER BY start_at <= ?2, start_at LIMIT ?4`)
      .bind(now - WRITING, now, since, limit)
      .all<Row>();
    return rowsOf<Row>(result).map(tour);
  }

  /** Takes over the time somebody gave the event in the calendar. */
  async move(id: string, { start, end }: Pick<Tour, 'start' | 'end'>): Promise<void> {
    await this.#db.prepare('UPDATE tours SET start_at = ?, end_at = ? WHERE id = ?').bind(start, end, id).run();
  }

  async remove(id: string): Promise<void> {
    await this.#db.prepare('DELETE FROM tours WHERE id = ?').bind(id).run();
  }

  /** The tours that are over, whose visitors knew they were confirmed and have not been written to since, a few at a time. */
  async toFollowUp(now: number, limit = 10): Promise<Tour[]> {
    const result = await this.#db
      .prepare(`SELECT ${COLUMNS} FROM tours WHERE status = 'confirmed' AND told_at IS NOT NULL AND followed_up_at IS NULL AND end_at <= ? AND end_at > ? ORDER BY end_at LIMIT ?`)
      .bind(now, now - FOLLOW_UP_WITHIN, limit)
      .all<Row>();
    return rowsOf<Row>(result).map(tour);
  }

  /** Takes a tour's follow-up on, before it is sent, so that it is never sent twice; `false` when somebody else has. */
  async claimFollowUp(id: string, now: number): Promise<boolean> {
    return changesOf(await this.#db.prepare('UPDATE tours SET followed_up_at = ? WHERE id = ? AND followed_up_at IS NULL').bind(now, id).run()) === 1;
  }

  async releaseFollowUp(id: string): Promise<void> {
    await this.#db.prepare('UPDATE tours SET followed_up_at = NULL WHERE id = ?').bind(id).run();
  }

  /** Deletes the tours of more than 30 days ago; how many. */
  async purge(now: number): Promise<number> {
    return changesOf(await this.#db.prepare('DELETE FROM tours WHERE end_at <= ?').bind(now - TOUR_KEPT).run());
  }
}
