// The calendars that block single services (migration 0008), as set in the admin. One form with one revision, written
// as in `recording.ts`: every statement of a write applies only while the revision is the one the caller read.
import { changesOf, rowsOf } from './d1.ts';
import type { D1Like, D1ResultLike, D1StatementLike } from './d1.ts';

/** What a calendar can block, each a column of `blocking_calendars`: times to book, or days that count into a delivery. */
export const BLOCKABLE = ['recording', 'rental', 'tour', 'mix', 'mastering'] as const;
export type Blockable = (typeof BLOCKABLE)[number];

export interface BlockingCalendar {
  /** The last part of its address in the studio's account. */
  id: string;
  name: string;
  /** Never empty: one that blocks nothing is not kept. */
  services: Blockable[];
}

/** Every one of them is read before a time is offered, so there cannot be many. */
export const MAX_BLOCKING = 5;

export type BlockingUpdate = { ok: true } | { ok: false; reason: 'many' | 'conflict' };

type Row = { id: string; name: string } & Record<Blockable, number>;

const calendarsOf = (result: D1ResultLike | undefined): BlockingCalendar[] =>
  rowsOf<Row>(result).map((row) => ({ id: row.id, name: row.name, services: BLOCKABLE.filter((service) => row[service] === 1) }));

const UNCHANGED = 'EXISTS (SELECT 1 FROM blocking_revision WHERE id = 1 AND revision = ?1)';

export class BlockingRepository {
  readonly #db: D1Like;

  constructor(db: D1Like) {
    this.#db = db;
  }

  #all(): D1StatementLike {
    return this.#db.prepare('SELECT * FROM blocking_calendars ORDER BY name, id');
  }

  async calendars(): Promise<BlockingCalendar[]> {
    return calendarsOf(await this.#all().all());
  }

  /** With their revision, for the admin. */
  async read(): Promise<{ calendars: BlockingCalendar[]; revision: number }> {
    const [calendars, revisions] = await this.#db.batch([this.#all(), this.#db.prepare('SELECT revision FROM blocking_revision WHERE id = 1')]);
    const revision = rowsOf<{ revision: number }>(revisions)[0]?.revision;
    if (revision === undefined) throw new RangeError('db: the blocking calendars have no revision');
    return { calendars: calendarsOf(calendars), revision };
  }

  /** Writes all of them back: one that is not among them, or blocks nothing, blocks nothing any more. */
  async update(revision: number, calendars: readonly BlockingCalendar[]): Promise<BlockingUpdate> {
    const kept = calendars.filter(({ services }) => services.length > 0);
    if (kept.length > MAX_BLOCKING) return { ok: false, reason: 'many' };
    const results = await this.#db.batch([
      this.#db.prepare(`DELETE FROM blocking_calendars WHERE ${UNCHANGED}`).bind(revision),
      ...kept.map(({ id, name, services }) =>
        this.#db
          .prepare(`INSERT INTO blocking_calendars (id, name, ${BLOCKABLE.join(', ')}) SELECT ?2, ?3, ${BLOCKABLE.map((_, i) => `?${i + 4}`).join(', ')} WHERE ${UNCHANGED}`)
          .bind(revision, id, name, ...BLOCKABLE.map((service) => (services.includes(service) ? 1 : 0))),
      ),
      this.#db.prepare('UPDATE blocking_revision SET revision = revision + 1 WHERE id = 1 AND revision = ?1').bind(revision),
    ]);
    return changesOf(results.at(-1)) === 1 ? { ok: true } : { ok: false, reason: 'conflict' };
  }
}
