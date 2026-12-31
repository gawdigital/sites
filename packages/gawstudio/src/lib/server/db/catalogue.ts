// The technicians on D1: who works for the studio, how much they get through in a week and what they ask per track.
// Read as a `Catalogue` (active technicians only, with the recording prices of `recording.ts` and the discounts of `discounts.ts`) for the order pages and the
// checkout, and as whole records for the admin, which writes them back. The rest of the catalogue is code
// (`../orders/rules.ts`). A change of a price also adds a row to its history, which is never rewritten.
//
// A technician and their prices are one record with one revision: a write names the revision it read, every
// statement of its batch applies only while the row still has it, and the last one moves it on. So of two people
// editing the same technician the second is told, and never overwrites what they have not seen.
import { ANYONE, catalogueOf } from '../orders/catalogue.ts';
import type { Catalogue, PricedTechnician, StudioRules } from '../orders/catalogue.ts';
import { CURRENCIES, isCurrency } from '../orders/money.ts';
import type { Currency, Prices } from '../orders/money.ts';
import { STUDIO_RULES } from '../orders/rules.ts';
import { changesOf, oneOf, rowsOf } from './d1.ts';
import type { D1Like, D1ResultLike, D1StatementLike } from './d1.ts';
import { termsOf, termsStatements } from './discounts.ts';
import { recordingOf, recordingStatement } from './recording.ts';

/** A technician as stored, a switched-off one included. Fits the queue's `QueueTechnician`. */
export interface TechnicianRecord extends PricedTechnician {
  /** The place in every list; ties go by id. */
  position: number;
  /** Whether orders are taken for them. Nobody is deleted: orders and sessions refer to the id. */
  active: boolean;
  /** How many times the technician has been written since they were added. */
  revision: number;
}

export interface PriceEntry {
  service: string;
  currency: string;
  /** Per track, minor units, as it was typed. */
  amount: number;
  /** Whether that is with VAT; without it, it is not. */
  withVat?: boolean;
}

/** What the admin sets. A price that is not listed is not asked: the service is not offered in that currency. */
export interface TechnicianDetails {
  name: string;
  /** Load units. */
  weeklyCapacity: number;
  position: number;
  prices: readonly PriceEntry[];
}

export type TechnicianProblem =
  | { field: 'id'; code: 'format' | 'reserved' | 'taken' }
  | { field: 'name'; code: 'empty' | 'long' }
  | { field: 'weeklyCapacity' | 'position'; code: 'number' }
  | { field: 'price'; service: string; currency: string; code: 'number' | 'unknown' | 'twice' | 'needs-mix' };

export type AddResult = { ok: true } | { ok: false; problems: TechnicianProblem[] };
export type UpdateResult = { ok: true } | { ok: false; reason: 'invalid'; problems: TechnicianProblem[] } | { ok: false; reason: 'conflict' | 'not-found' };
export type SwitchResult = { ok: true } | { ok: false; reason: 'conflict' | 'not-found' };

export const NAME_LENGTH = 60;
/** Lowercase letters, digits and single hyphens, starting with a letter: it is in form fields, orders and queues. */
export const TECHNICIAN_ID = /^(?=.{1,32}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

// Far above anything real, and low enough that no sum of an order leaves the safe integers.
const MAX_AMOUNT = 100_000_000;
const MAX_CAPACITY = 1_000_000;
export const MAX_POSITION = 9999;

const between = (n: unknown, min: number, max: number): boolean => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;

/** What is wrong with the details, every field's problem and not only the first; empty when they can be stored. */
export function detailProblems(details: TechnicianDetails, rules: StudioRules = STUDIO_RULES): TechnicianProblem[] {
  const problems: TechnicianProblem[] = [];
  const name = details.name.trim();
  if (name === '' || /\p{Cc}/u.test(name)) problems.push({ field: 'name', code: 'empty' });
  else if (name.length > NAME_LENGTH) problems.push({ field: 'name', code: 'long' });
  if (!between(details.weeklyCapacity, 0, MAX_CAPACITY)) problems.push({ field: 'weeklyCapacity', code: 'number' });
  if (!between(details.position, 0, MAX_POSITION)) problems.push({ field: 'position', code: 'number' });

  const known = new Set(rules.services.map((service) => service.id));
  const seen = new Set<string>();
  const asks = (service: string, currency: string) => details.prices.some((p) => p.service === service && p.currency === currency);
  for (const { service, currency, amount } of details.prices) {
    const fail = (code: 'number' | 'unknown' | 'twice' | 'needs-mix') => void problems.push({ field: 'price', service, currency, code });
    const key = `${service} ${currency}`;
    if (!known.has(service) || !isCurrency(currency)) fail('unknown');
    else if (seen.has(key)) fail('twice');
    else if (!between(amount, 1, MAX_AMOUNT)) fail('number');
    // The mix page offers the preparation as an addition to the mix, so it cannot be had alone.
    else if (service === 'mix-preprocess' && !asks('mix', currency)) fail('needs-mix');
    seen.add(key);
  }
  return problems;
}

interface TechnicianRow {
  id: string;
  name: string;
  weekly_capacity: number;
  position: number;
  active: number;
  revision: number;
}

interface PriceRow {
  technician_id: string;
  service: string;
  currency: string;
  amount: number;
  includes_vat: number;
}

/** Applies only while the technician (`?1`) is at the revision (`?2`) the caller read. */
const UNCHANGED = 'EXISTS (SELECT 1 FROM technicians WHERE id = ?1 AND revision = ?2)';

export class CatalogueRepository {
  readonly #db: D1Like;
  readonly #rules: StudioRules;
  readonly #now: () => number;

  constructor(db: D1Like, rules: StudioRules = STUDIO_RULES, now: () => number = Date.now) {
    this.#db = db;
    this.#rules = rules;
    this.#now = now;
  }

  /**
   * The catalogue the pages show and the server charges by: the active technicians, in their order, the recording
   * prices and every discount, of which `quote` applies those open to its buyer. A switched-off technician is in no list and no price.
   * Throws when the database cannot be read: there is nothing to fall back on.
   */
  async read(): Promise<Catalogue> {
    const results = await this.#db.batch([...this.#statements(), recordingStatement(this.#db), ...termsStatements(this.#db)]);
    const discounts = termsOf(results.slice(3)).map(({ revision: _, ...discount }) => discount);
    return catalogueOf(this.#rules, this.#records(results).filter((technician) => technician.active), discounts, recordingOf(results[2]));
  }

  /** Every technician, the switched-off ones too: for the admin, and to name and schedule what they still have. */
  async technicians(): Promise<TechnicianRecord[]> {
    return this.#records(await this.#db.batch(this.#statements()));
  }

  /** Always read in one batch, which is one transaction, so a technician never comes with the prices of another revision. */
  #statements(): D1StatementLike[] {
    return [this.#db.prepare('SELECT * FROM technicians ORDER BY position, id'), this.#db.prepare('SELECT * FROM technician_prices')];
  }

  #records([technicians, prices]: readonly D1ResultLike[]): TechnicianRecord[] {
    const priced = new Map<string, Record<string, Prices>>();
    const gross = new Map<string, Record<string, Currency[]>>();
    for (const row of rowsOf<PriceRow>(prices)) {
      const own = priced.get(row.technician_id) ?? {};
      priced.set(row.technician_id, own);
      const currency = oneOf(CURRENCIES, row.currency, 'technician_prices.currency');
      own[row.service] = { ...own[row.service], [currency]: row.amount };
      if (row.includes_vat !== 1) continue;
      const withVat = gross.get(row.technician_id) ?? {};
      gross.set(row.technician_id, withVat);
      withVat[row.service] = [...(withVat[row.service] ?? []), currency];
    }
    return rowsOf<TechnicianRow>(technicians).map((row) => ({
      id: row.id,
      name: row.name,
      weeklyCapacity: row.weekly_capacity,
      position: row.position,
      active: row.active === 1,
      revision: row.revision,
      prices: priced.get(row.id) ?? {},
      ...(gross.has(row.id) ? { withVat: gross.get(row.id)! } : {}),
    }));
  }

  /** Adds a technician, active, at revision 0. An id that was ever used, by a switched-off one too, is `taken`. */
  async add(id: string, details: TechnicianDetails): Promise<AddResult> {
    const problems = detailProblems(details, this.#rules);
    if (!TECHNICIAN_ID.test(id)) problems.unshift({ field: 'id', code: 'format' });
    // The customer's "anyone" stands where an id does.
    else if (id === ANYONE) problems.unshift({ field: 'id', code: 'reserved' });
    else if (await this.#exists(id)) problems.unshift({ field: 'id', code: 'taken' });
    if (problems.length > 0) return { ok: false, problems };
    try {
      await this.#db.batch([
        this.#db.prepare('INSERT INTO technicians (id, name, weekly_capacity, position) VALUES (?, ?, ?, ?)').bind(id, details.name.trim(), details.weeklyCapacity, details.position),
        ...this.#history(id, 0, details.prices),
        ...this.#prices(id, 0, details.prices),
      ]);
    } catch (error) {
      // Two requests adding the same id: the batch of the second is rolled back whole.
      if (await this.#exists(id)) return { ok: false, problems: [{ field: 'id', code: 'taken' }] };
      throw error;
    }
    return { ok: true };
  }

  /** Writes a technician's details and prices back; `conflict`, with nothing changed, when another write came first. */
  async update(id: string, revision: number, details: TechnicianDetails): Promise<UpdateResult> {
    const problems = detailProblems(details, this.#rules);
    if (problems.length > 0) return { ok: false, reason: 'invalid', problems };
    const results = await this.#db.batch([
      // Before the prices are replaced: it compares the new ones with them.
      ...this.#history(id, revision, details.prices),
      this.#db.prepare(`DELETE FROM technician_prices WHERE technician_id = ?1 AND ${UNCHANGED}`).bind(id, revision),
      ...this.#prices(id, revision, details.prices),
      this.#db
        .prepare('UPDATE technicians SET revision = revision + 1, name = ?3, weekly_capacity = ?4, position = ?5 WHERE id = ?1 AND revision = ?2')
        .bind(id, revision, details.name.trim(), details.weeklyCapacity, details.position),
    ]);
    return changesOf(results.at(-1)) === 1 ? { ok: true } : { ok: false, reason: await this.#refusal(id) };
  }

  /** Switches a technician off or on again. The row and the prices stay either way. */
  async setActive(id: string, revision: number, active: boolean): Promise<SwitchResult> {
    const result = await this.#db
      .prepare('UPDATE technicians SET revision = revision + 1, active = ?3 WHERE id = ?1 AND revision = ?2')
      .bind(id, revision, active ? 1 : 0)
      .run();
    return changesOf(result) === 1 ? { ok: true } : { ok: false, reason: await this.#refusal(id) };
  }

  #prices(id: string, revision: number, prices: readonly PriceEntry[]): D1StatementLike[] {
    return prices.map(({ service, currency, amount, withVat = false }) =>
      this.#db
        .prepare(`INSERT INTO technician_prices (technician_id, service, currency, amount, includes_vat) SELECT ?1, ?3, ?4, ?5, ?6 WHERE ${UNCHANGED}`)
        .bind(id, revision, service, currency, amount, withVat ? 1 : 0),
    );
  }

  /** What changes of the technician's prices, as rows of their history: a new or another price, and one that ends. */
  #history(id: string, revision: number, prices: readonly PriceEntry[]): D1StatementLike[] {
    const now = this.#now();
    return [
      ...prices.map(({ service, currency, amount, withVat = false }) =>
        this.#db
          .prepare(
            `INSERT INTO price_history (technician_id, service, currency, amount, includes_vat, at) SELECT ?1, ?3, ?4, ?5, ?6, ?7
             WHERE ${UNCHANGED} AND NOT EXISTS (SELECT 1 FROM technician_prices WHERE technician_id = ?1 AND service = ?3 AND currency = ?4 AND amount = ?5 AND includes_vat = ?6)`,
          )
          .bind(id, revision, service, currency, amount, withVat ? 1 : 0, now),
      ),
      this.#db
        .prepare(
          `INSERT INTO price_history (technician_id, service, currency, amount, includes_vat, at) SELECT technician_id, service, currency, NULL, includes_vat, ?4 FROM technician_prices
           WHERE technician_id = ?1 AND ${UNCHANGED} AND service || ' ' || currency NOT IN (SELECT value FROM json_each(?3))`,
        )
        .bind(id, revision, JSON.stringify(prices.map(({ service, currency }) => `${service} ${currency}`)), now),
    ];
  }

  async #refusal(id: string): Promise<'conflict' | 'not-found'> {
    return (await this.#exists(id)) ? 'conflict' : 'not-found';
  }

  async #exists(id: string): Promise<boolean> {
    return (await this.#db.prepare('SELECT 1 AS found FROM technicians WHERE id = ?').bind(id).first()) !== null;
  }
}
