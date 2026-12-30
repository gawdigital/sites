// The tours of the studio people asked for (migration 0006). The calendar says what is taken; these rows say whose it
// is, and make sure that a request is stored once and decided once.
import { isLocale } from '@gaw/i18n/locale.ts';
import type { Locale } from '@gaw/i18n/locale.ts';

import { changesOf, oneOf, rowsOf } from './d1.ts';
import type { D1Like } from './d1.ts';

export const TOUR_STATUSES = ['pending', 'confirmed', 'declined'] as const;
export type TourStatus = (typeof TOUR_STATUSES)[number];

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
}

/** How long a request alone keeps its time: until its event is surely in the calendar, which keeps it from then on. */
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
}

const COLUMNS = 'id, status, start_at, end_at, name, email, message, locale';

const tour = (row: Row): Tour => ({
  id: row.id,
  status: oneOf(TOUR_STATUSES, row.status, 'tours.status'),
  start: row.start_at,
  end: row.end_at,
  name: row.name,
  email: row.email,
  message: row.message,
  locale: isLocale(row.locale) ? row.locale : 'en',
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
  async request(asked: Omit<Tour, 'status'>, tokenHash: string, revision: number, now: number): Promise<boolean> {
    const unchanged = '(SELECT revision FROM booking_revision WHERE id = 1) = ?1';
    const results = await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO tours (id, token_hash, status, start_at, end_at, created_at, name, email, message, locale)
           SELECT ?2, ?3, 'pending', ?4, ?5, ?6, ?7, ?8, ?9, ?10 WHERE ${unchanged}
             AND NOT EXISTS (SELECT 1 FROM tours WHERE status <> 'declined' AND created_at > ?11 AND start_at < ?5 AND end_at > ?4)`,
        )
        .bind(revision, asked.id, tokenHash, asked.start, asked.end, now, asked.name, asked.email, asked.message, asked.locale, now - WRITING),
      this.#db.prepare('UPDATE booking_revision SET revision = revision + 1 WHERE id = 1 AND EXISTS (SELECT 1 FROM tours WHERE id = ?1)').bind(asked.id),
    ]);
    return changesOf(results[0]) === 1;
  }

  /** Whether the same visitor has just asked for the same time: the form sent twice is one request. */
  async justAsked(email: string, start: number, now: number): Promise<boolean> {
    const row = await this.#db
      .prepare(`SELECT 1 AS found FROM tours WHERE status <> 'declined' AND email = ? AND start_at = ? AND created_at > ?`)
      .bind(email, start, now - WRITING)
      .first();
    return row !== null;
  }

  async byToken(tokenHash: string): Promise<Tour | undefined> {
    const row = await this.#db.prepare(`SELECT ${COLUMNS} FROM tours WHERE token_hash = ?`).bind(tokenHash).first<Row>();
    return row ? tour(row) : undefined;
  }

  /** Decides a request that waits; `false` when it is decided already. */
  async decide(id: string, status: Exclude<TourStatus, 'pending'>, now: number): Promise<boolean> {
    const result = await this.#db.prepare(`UPDATE tours SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'`).bind(status, now, id).run();
    return changesOf(result) === 1;
  }

  /** Takes a decision back that could not be carried out. */
  async undecide(id: string): Promise<void> {
    await this.#db.prepare(`UPDATE tours SET status = 'pending', decided_at = NULL WHERE id = ?`).bind(id).run();
  }

  async remove(id: string): Promise<void> {
    await this.#db.prepare('DELETE FROM tours WHERE id = ?').bind(id).run();
  }

  /** The confirmed tours that are over and whose visitors have not been written to since, a few at a time. */
  async toFollowUp(now: number, limit = 10): Promise<Tour[]> {
    const result = await this.#db
      .prepare(`SELECT ${COLUMNS} FROM tours WHERE status = 'confirmed' AND followed_up_at IS NULL AND end_at <= ? AND end_at > ? ORDER BY end_at LIMIT ?`)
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
