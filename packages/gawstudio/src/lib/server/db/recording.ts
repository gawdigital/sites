// The recording prices on D1: what a block, a day and an hour of a free window cost in each currency, as set in the
// admin. One list with one revision, written as in `catalogue.ts`: every statement of a write applies only while the
// list is at the revision the caller read, and the last moves it on. Every change adds a row to the history.
import { RECORDING_KINDS } from '../orders/catalogue.ts';
import type { RecordingAsked, RecordingKind } from '../orders/catalogue.ts';
import { CURRENCIES } from '../orders/money.ts';
import type { Currency, Prices } from '../orders/money.ts';
import { changesOf, oneOf, rowsOf } from './d1.ts';
import type { D1Like, D1ResultLike, D1StatementLike } from './d1.ts';

export interface RecordingEntry {
  kind: RecordingKind;
  currency: Currency;
  /** Minor units, as it was typed. */
  amount: number;
  /** Whether that is with VAT; without it, it is not. */
  withVat?: boolean;
}

/** The deposit of the rental in a currency, in minor units; none for a currency without one. */
export interface DepositEntry {
  currency: Currency;
  amount: number;
}

/** A price, or a deposit, that is none. */
export interface RecordingProblem {
  kind: RecordingKind | 'deposit';
  currency: Currency;
}
export type RecordingUpdate = { ok: true } | { ok: false; reason: 'invalid'; problems: RecordingProblem[] } | { ok: false; reason: 'conflict' };

// Far above anything real, as in `catalogue.ts`.
const MAX_AMOUNT = 100_000_000;

/** Applies only while the list is at the revision (`?1`) the caller read. */
const UNCHANGED = "EXISTS (SELECT 1 FROM price_lists WHERE name = 'recording' AND revision = ?1)";

/** The query of the prices, for a caller that reads something else in the same batch. */
export const recordingStatement = (db: D1Like): D1StatementLike => db.prepare('SELECT * FROM recording_prices');

/** The prices from the result of `recordingStatement`. */
export function recordingOf(result: D1ResultLike | undefined): RecordingAsked {
  const prices: Partial<Record<RecordingKind, Prices>> = {};
  const withVat: Partial<Record<RecordingKind, Currency[]>> = {};
  for (const row of rowsOf<{ kind: string; currency: string; amount: number; includes_vat: number }>(result)) {
    const kind = oneOf(RECORDING_KINDS, row.kind, 'recording_prices.kind');
    const currency = oneOf(CURRENCIES, row.currency, 'recording_prices.currency');
    prices[kind] = { ...prices[kind], [currency]: row.amount };
    if (row.includes_vat === 1) withVat[kind] = [...(withVat[kind] ?? []), currency];
  }
  return { prices, ...(Object.keys(withVat).length > 0 ? { withVat } : {}) };
}

const depositOf = (result: D1ResultLike | undefined): Prices =>
  Object.fromEntries(rowsOf<{ currency: string; amount: number }>(result).map(({ currency, amount }) => [oneOf(CURRENCIES, currency, 'rental_deposit.currency'), amount]));

export class RecordingRepository {
  readonly #db: D1Like;
  readonly #now: () => number;

  constructor(db: D1Like, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  /** What is held on the card of whoever rents the studio without our technician, in each currency there is a deposit in. */
  async deposit(): Promise<Prices> {
    return depositOf(await this.#deposit().all());
  }

  #deposit(): D1StatementLike {
    return this.#db.prepare('SELECT currency, amount FROM rental_deposit');
  }

  /** The prices and the deposit with their revision, for the admin. */
  async read(): Promise<RecordingAsked & { deposit: Prices; revision: number }> {
    const [prices, deposit, lists] = await this.#db.batch([recordingStatement(this.#db), this.#deposit(), this.#db.prepare("SELECT revision FROM price_lists WHERE name = 'recording'")]);
    const revision = rowsOf<{ revision: number }>(lists)[0]?.revision;
    if (revision === undefined) throw new RangeError('db: there is no list of the recording prices');
    return { ...recordingOf(prices), deposit: depositOf(deposit), revision };
  }

  /**
   * Writes every price back: one that is not among them is not sold any more. So it is with the
   * deposit, which stays as it is when none is given. `conflict`, with nothing changed, when
   * another write came first.
   */
  async update(revision: number, entries: readonly RecordingEntry[], deposit?: readonly DepositEntry[]): Promise<RecordingUpdate> {
    const problems = [...entries, ...(deposit ?? []).map((entry) => ({ kind: 'deposit' as const, ...entry }))]
      .filter(({ amount }) => !Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT)
      .map(({ kind, currency }) => ({ kind, currency }));
    if (problems.length > 0) return { ok: false, reason: 'invalid', problems };
    const now = this.#now();
    const results = await this.#db.batch([
      // The history first: it compares the new prices with those they replace.
      ...entries.map(({ kind, currency, amount, withVat = false }) =>
        this.#db
          .prepare(
            `INSERT INTO recording_price_history (kind, currency, amount, includes_vat, at) SELECT ?2, ?3, ?4, ?5, ?6
             WHERE ${UNCHANGED} AND NOT EXISTS (SELECT 1 FROM recording_prices WHERE kind = ?2 AND currency = ?3 AND amount = ?4 AND includes_vat = ?5)`,
          )
          .bind(revision, kind, currency, amount, withVat ? 1 : 0, now),
      ),
      this.#db
        .prepare(
          `INSERT INTO recording_price_history (kind, currency, amount, includes_vat, at) SELECT kind, currency, NULL, includes_vat, ?3 FROM recording_prices
           WHERE ${UNCHANGED} AND kind || ' ' || currency NOT IN (SELECT value FROM json_each(?2))`,
        )
        .bind(revision, JSON.stringify(entries.map(({ kind, currency }) => `${kind} ${currency}`)), now),
      this.#db.prepare(`DELETE FROM recording_prices WHERE ${UNCHANGED}`).bind(revision),
      ...entries.map(({ kind, currency, amount, withVat = false }) =>
        this.#db.prepare(`INSERT INTO recording_prices (kind, currency, amount, includes_vat) SELECT ?2, ?3, ?4, ?5 WHERE ${UNCHANGED}`).bind(revision, kind, currency, amount, withVat ? 1 : 0),
      ),
      ...(deposit
        ? [
            this.#db.prepare(`DELETE FROM rental_deposit WHERE ${UNCHANGED}`).bind(revision),
            ...deposit.map(({ currency, amount }) => this.#db.prepare(`INSERT INTO rental_deposit (currency, amount) SELECT ?2, ?3 WHERE ${UNCHANGED}`).bind(revision, currency, amount)),
          ]
        : []),
      this.#db.prepare("UPDATE price_lists SET revision = revision + 1 WHERE name = 'recording' AND revision = ?1").bind(revision),
    ]);
    return changesOf(results.at(-1)) === 1 ? { ok: true } : { ok: false, reason: 'conflict' };
  }
}
