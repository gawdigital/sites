// The discounts on D1. Two readers: a price is computed from `Discount`s, which carry neither a code nor a customer's
// address, and the admin edits whole `DiscountRecord`s. What a buyer is entitled to beyond the discount's own terms
// (their earlier orders, invitations and uses) is `history`, asked by address.
//
// A discount and the rows that belong to it are one record with one revision, written as in `catalogue.ts`: every
// statement of a write applies only while the row is at the revision the caller read, and the last moves it on. A use
// is a row beside its order (`usesOf`, written by the checkout's store in the order's own batch) and counts while the
// order is neither cancelled nor refunded, so nothing has to give one back.
import { normaliseEmail, randomToken } from '../auth/index.ts';
import { APPLICATIONS, AUDIENCES, DISCOUNTED_SERVICES, ORDERED_TOGETHER } from '../orders/discounts.ts';
import type { Discount, DiscountedService, DiscountHistory, DiscountTier, DiscountValue } from '../orders/discounts.ts';
import { BASIS_POINTS, CURRENCIES } from '../orders/money.ts';
import type { DiscountChange, PriceChange } from '../orders/price-history.ts';
import { MOST_TRACKS } from '../orders/price-list.ts';
import type { Currency } from '../orders/money.ts';
import { changesOf, oneOf, rowsOf } from './d1.ts';
import type { D1Like, D1ResultLike, D1StatementLike } from './d1.ts';

/** What the admin sets: a discount's terms, its code and its chosen customers. */
export interface DiscountDetails extends Omit<Discount, 'id' | 'active'> {
  /** For `application: 'code'`, as `normaliseCode` writes it. */
  code?: string;
  /** For `audience: 'customers'`, normalised addresses. */
  customers: readonly string[];
}

export interface DiscountRecord extends DiscountDetails {
  id: string;
  active: boolean;
  /** How many orders have it, cancelled ones too: from the first on it cannot be deleted. */
  used: number;
  /** How many of them count towards its limit. */
  inUse: number;
  revision: number;
}

export type DiscountField = 'names' | 'rate' | 'tiers' | 'amount' | 'application' | 'code' | 'customers' | 'validFrom' | 'validTo' | 'services' | 'requires' | 'firstOrder' | 'minTracks' | 'minAmount' | 'customerLimit' | 'totalLimit';
export interface DiscountProblem {
  field: DiscountField;
  code: 'empty' | 'long' | 'number' | 'format' | 'taken' | 'order' | 'fixed' | 'automatic' | 'never';
  /** The language of a name, the currency of an amount or a least amount, or an address that is none. */
  at?: string;
}

export type AddedDiscount = { ok: true; id: string } | { ok: false; problems: DiscountProblem[] };
export type DiscountUpdate = { ok: true } | { ok: false; reason: 'invalid'; problems: DiscountProblem[] } | { ok: false; reason: 'conflict' | 'not-found' };
export type DiscountSwitch = { ok: true } | { ok: false; reason: 'conflict' | 'not-found' };
export type DiscountRemoval = { ok: true } | { ok: false; reason: 'conflict' | 'not-found' | 'used' };

export const DISCOUNT_NAME_LENGTH = 80;
export const CODE_LENGTH = 40;
const MAX_AMOUNT = 100_000_000;
const MAX_COUNT = 1_000_000;
const MAX_CUSTOMERS = 1_000;

/** A code as it is stored and compared: capitals, without the spaces a person may type or paste. */
export const normaliseCode = (typed: string): string => typed.normalize('NFKC').replace(/\s+/gu, '').toUpperCase();

/** At least six letters, digits and hyphens: long enough that the rate limit on trying makes guessing hopeless. */
export const CODE = /^[A-Z0-9](?:[A-Z0-9-]{4,38})[A-Z0-9]$/;

const between = (n: unknown, min: number, max: number): boolean => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;

/** What is wrong with the details, every field's problem and not only the first; empty when they can be stored. */
export function discountProblems(details: DiscountDetails): DiscountProblem[] {
  const problems: DiscountProblem[] = [];
  const bad = (field: DiscountField, code: DiscountProblem['code'], at?: string) => void problems.push({ field, code, ...(at === undefined ? {} : { at }) });
  for (const [language, name] of Object.entries(details.names)) {
    if (name.trim() === '' || /\p{Cc}/u.test(name)) bad('names', 'empty', language);
    else if (name.trim().length > DISCOUNT_NAME_LENGTH) bad('names', 'long', language);
  }
  const { value } = details;
  if (value.kind === 'percent' && !between(value.rateBp, 1, BASIS_POINTS)) bad('rate', 'number');
  if (value.kind === 'amount') {
    const amounts = Object.entries(value.amounts);
    if (amounts.length === 0) bad('amount', 'empty');
    for (const [currency, amount] of amounts) if (!between(amount, 1, MAX_AMOUNT)) bad('amount', 'number', currency);
  }
  if (value.kind === 'tiers') {
    if (value.tiers.length === 0) bad('tiers', 'empty');
    else if (!value.tiers.every((tier) => between(tier.minTracks, 1, MOST_TRACKS) && between(tier.rateBp, 1, BASIS_POINTS))) bad('tiers', 'number');
    else if (new Set(value.tiers.map((tier) => tier.minTracks)).size !== value.tiers.length) bad('tiers', 'number');
  }
  if (details.application === 'code' && !CODE.test(details.code ?? '')) bad('code', 'format');
  if (details.audience === 'customers') {
    if (details.customers.length === 0) bad('customers', 'empty');
    else if (details.customers.length > MAX_CUSTOMERS) bad('customers', 'long');
    for (const email of details.customers) if (normaliseEmail(email) !== email) bad('customers', 'format', email);
  }
  if (!between(details.validFrom, 0, Number.MAX_SAFE_INTEGER)) bad('validFrom', 'format');
  if (details.validTo !== undefined) {
    if (!between(details.validTo, 0, Number.MAX_SAFE_INTEGER)) bad('validTo', 'format');
    else if (details.validTo <= details.validFrom) bad('validTo', 'order');
  }
  if (details.services.length === 0) bad('services', 'empty');
  if (details.minTracks !== undefined && !between(details.minTracks, 1, MAX_COUNT)) bad('minTracks', 'number');
  for (const [currency, amount] of Object.entries(details.minAmount ?? {})) if (!between(amount, 1, MAX_AMOUNT)) bad('minAmount', 'number', currency);
  if (details.customerLimit !== undefined && !between(details.customerLimit, 1, MAX_COUNT)) bad('customerLimit', 'number');
  if (details.totalLimit !== undefined && !between(details.totalLimit, 1, MAX_COUNT)) bad('totalLimit', 'number');
  // What would never apply, or would be promised and not given.
  // A page does not know whose order it is, so one that applies by itself could not be shown in a price; one the visitor takes can.
  // The offer page does not know who is looking, so it shows only what everyone can have.
  if (details.audience === 'customers' && details.application === 'offer') bad('application', 'never');
  if (details.firstOrder && details.application === 'automatic') bad('firstOrder', 'automatic');
  const orders = ORDERED_TOGETHER.filter((order) => details.requires.every((service) => order.includes(service)) && order.some((service) => details.services.includes(service)));
  if (details.services.length > 0 && orders.length === 0) bad('requires', 'never');
  // A recording has no tracks to count.
  if (orders.length > 0 && orders.every((order) => order.includes('recording'))) {
    if (details.minTracks !== undefined) bad('minTracks', 'never');
    if (value.kind === 'tiers') bad('tiers', 'never');
  }
  // With a least amount in some currency, an order in one without is out: the amount set in it would never come off.
  if (value.kind === 'amount' && details.minAmount) for (const currency of CURRENCIES) if (value.amounts[currency] !== undefined && details.minAmount[currency] === undefined) bad('minAmount', 'never', currency);
  return problems;
}

interface DiscountRow {
  id: string;
  name_en: string;
  name_de: string;
  name_cs: string;
  kind: string;
  rate_bp: number | null;
  amount_czk: number | null;
  amount_eur: number | null;
  application: string;
  code: string | null;
  audience: string;
  valid_from: number;
  valid_to: number | null;
  min_tracks: number | null;
  min_czk: number | null;
  min_eur: number | null;
  first_order: number;
  customer_limit: number | null;
  total_limit: number | null;
  stackable: number;
  active: number;
  revision: number;
}

/** The columns of a discount but its code: what a price is computed from. */
const TERMS =
  'id, name_en, name_de, name_cs, kind, rate_bp, amount_czk, amount_eur, application, audience, valid_from, valid_to, min_tracks, min_czk, min_eur, first_order, customer_limit, total_limit, stackable, active, revision';

/** An order whose uses do not count: it was never paid, or its money went back. */
const ENDED = "('cancelled', 'refunded')";

/** Applies only while the discount (`?1`) is at the revision (`?2`) the caller read. */
const UNCHANGED = 'EXISTS (SELECT 1 FROM discounts WHERE id = ?1 AND revision = ?2)';

/** The queries of every discount's terms, for a caller that reads something else in the same batch. In the order added. */
export const termsStatements = (db: D1Like): D1StatementLike[] => [
  db.prepare(`SELECT ${TERMS} FROM discounts ORDER BY rowid`),
  db.prepare('SELECT * FROM discount_tiers ORDER BY discount_id, min_tracks'),
  db.prepare('SELECT * FROM discount_services ORDER BY rowid'),
];

/** The amounts of a row's two columns, by currency. */
const perCurrency = (czk: number | null, eur: number | null): Partial<Record<Currency, number>> => ({ ...(czk === null ? {} : { CZK: czk }), ...(eur === null ? {} : { EUR: eur }) });

function valueOf(row: DiscountRow, tiers: DiscountTier[]): DiscountValue {
  const kind = oneOf(['percent', 'tiers', 'amount'], row.kind, 'discounts.kind');
  if (kind === 'tiers') return { kind, tiers };
  if (kind === 'percent' && row.rate_bp !== null) return { kind, rateBp: row.rate_bp };
  if (kind === 'amount' && (row.amount_czk !== null || row.amount_eur !== null)) return { kind, amounts: perCurrency(row.amount_czk, row.amount_eur) };
  throw new RangeError(`db: the discount ${JSON.stringify(row.id)} is a ${kind} without a value`);
}

/** The discounts from the results of `termsStatements`. */
export function termsOf(results: readonly D1ResultLike[]): (Discount & { revision: number })[] {
  const tiers = rowsOf<{ discount_id: string; min_tracks: number; rate_bp: number }>(results[1]);
  const services = rowsOf<{ discount_id: string; role: string; service: string }>(results[2]);
  return rowsOf<DiscountRow>(results[0]).map((row) => {
    const inRole = (role: string): DiscountedService[] =>
      services.filter((each) => each.discount_id === row.id && oneOf(['discounted', 'required'], each.role, 'discount_services.role') === role).map((each) => oneOf(DISCOUNTED_SERVICES, each.service, 'discount_services.service'));
    const minAmount = perCurrency(row.min_czk, row.min_eur);
    return {
      id: row.id,
      names: { en: row.name_en, de: row.name_de, cs: row.name_cs },
      value: valueOf(row, tiers.filter((tier) => tier.discount_id === row.id).map((tier) => ({ minTracks: tier.min_tracks, rateBp: tier.rate_bp }))),
      application: oneOf(APPLICATIONS, row.application, 'discounts.application'),
      audience: oneOf(AUDIENCES, row.audience, 'discounts.audience'),
      validFrom: row.valid_from,
      ...(row.valid_to === null ? {} : { validTo: row.valid_to }),
      services: inRole('discounted'),
      ...(row.min_tracks === null ? {} : { minTracks: row.min_tracks }),
      ...(Object.keys(minAmount).length > 0 ? { minAmount } : {}),
      requires: inRole('required'),
      firstOrder: row.first_order === 1,
      ...(row.customer_limit === null ? {} : { customerLimit: row.customer_limit }),
      ...(row.total_limit === null ? {} : { totalLimit: row.total_limit }),
      stackable: row.stackable === 1,
      active: row.active === 1,
      revision: row.revision,
    };
  });
}

/** What a use must still be within when it is written: the limits its price was computed under. */
export type DiscountClaim = Pick<Discount, 'id' | 'firstOrder' | 'customerLimit' | 'totalLimit'>;

const counted = (whose: string): string => `(SELECT COUNT(*) FROM discount_uses AS u JOIN orders AS o ON o.id = u.order_id WHERE u.discount_id = ?2 AND o.state NOT IN ${ENDED}${whose})`;

/**
 * The statements that add an order's uses, to go into the batch that stores the order, after it. One past its limit
 * computes NULL for a NOT NULL column, which fails and rolls the whole batch back: of two orders at once for the last
 * use, one is stored and the other is not there at all. `isSpent` then says whether that was the reason.
 */
export function useStatements(db: D1Like, orderId: string, email: string, claims: readonly DiscountClaim[], now: number): D1StatementLike[] {
  return claims.map(({ id, firstOrder, customerLimit, totalLimit }) =>
    db
      .prepare(
        `INSERT INTO discount_uses (order_id, discount_id, used_at) SELECT ?1, ?2, CASE WHEN
           (?5 IS NULL OR ${counted('')} < ?5)
           AND (?6 IS NULL OR ${counted(' AND o.email = ?4')} < ?6)
           AND (?7 = 0 OR NOT EXISTS (SELECT 1 FROM orders WHERE email = ?4 AND id <> ?1 AND state NOT IN ${ENDED}))
         THEN ?3 END`,
      )
      .bind(orderId, id, now, email, totalLimit ?? null, customerLimit ?? null, firstOrder ? 1 : 0),
  );
}

export class DiscountRepository {
  readonly #db: D1Like;
  readonly #now: () => number;

  constructor(db: D1Like, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  /** Every discount as the admin edits it, in the order added. */
  async all(): Promise<DiscountRecord[]> {
    const [codes, customers, uses, ...terms] = await this.#db.batch([
      this.#db.prepare('SELECT id, code FROM discounts WHERE code IS NOT NULL'),
      this.#db.prepare('SELECT * FROM discount_customers ORDER BY discount_id, email'),
      this.#db.prepare(`SELECT u.discount_id AS id, COUNT(*) AS used, SUM(o.state NOT IN ${ENDED}) AS in_use FROM discount_uses AS u JOIN orders AS o ON o.id = u.order_id GROUP BY u.discount_id`),
      ...termsStatements(this.#db),
    ]);
    const codeOf = new Map(rowsOf<{ id: string; code: string }>(codes).map((row) => [row.id, row.code]));
    const useOf = new Map(rowsOf<{ id: string; used: number; in_use: number }>(uses).map((row) => [row.id, row]));
    const invited = rowsOf<{ discount_id: string; email: string }>(customers);
    return termsOf(terms).map((discount) => {
      const code = codeOf.get(discount.id);
      const use = useOf.get(discount.id);
      return {
        ...discount,
        ...(code === undefined ? {} : { code }),
        customers: invited.filter((row) => row.discount_id === discount.id).map((row) => row.email),
        used: use?.used ?? 0,
        inUse: use?.in_use ?? 0,
      };
    });
  }

  /** Adds a discount, switched on, under a random id. */
  async add(details: DiscountDetails): Promise<AddedDiscount> {
    const problems = [...discountProblems(details), ...(await this.#taken(details))];
    if (problems.length > 0) return { ok: false, problems };
    const id = randomToken();
    const now = this.#now();
    const columns = this.#columns(details);
    const names = Object.keys(columns);
    try {
      await this.#db.batch([
        this.#db
          .prepare(`INSERT INTO discounts (id, created_at, ${names.join(', ')}) VALUES (?, ?, ${names.map(() => '?').join(', ')})`)
          .bind(id, now, ...Object.values(columns)),
        ...this.#children(id, 0, details),
        this.#history(id, 0, { ...termsIn(details), id, active: true }, now),
      ]);
    } catch (error) {
      // Two people adding the same code: the batch of the second is rolled back whole.
      const taken = await this.#taken(details);
      if (taken.length > 0) return { ok: false, problems: taken };
      throw error;
    }
    return { ok: true, id };
  }

  /**
   * Writes a discount back; `conflict`, with nothing changed, when another write came first. One that was open to
   * everybody cannot be put behind a code: its id is in the cookies of those who took it, and that of a seeded one
   * is known. Orders already placed keep their price.
   */
  async update(id: string, revision: number, details: DiscountDetails): Promise<DiscountUpdate> {
    const stored = await this.#db.prepare('SELECT application, active FROM discounts WHERE id = ?').bind(id).first<{ application: string; active: number }>();
    if (!stored) return { ok: false, reason: 'not-found' };
    const problems = [...discountProblems(details), ...(await this.#taken(details, id))];
    if (details.application === 'code' && stored.application !== 'code') problems.push({ field: 'application', code: 'fixed' });
    if (problems.length > 0) return { ok: false, reason: 'invalid', problems };
    const columns = this.#columns(details);
    const results = await this.#db.batch([
      ...['discount_tiers', 'discount_services', 'discount_customers'].map((table) => this.#db.prepare(`DELETE FROM ${table} WHERE discount_id = ?1 AND ${UNCHANGED}`).bind(id, revision)),
      ...this.#children(id, revision, details),
      this.#history(id, revision, { ...termsIn(details), id, active: stored.active === 1 }, this.#now()),
      this.#db
        .prepare(`UPDATE discounts SET revision = revision + 1, ${Object.keys(columns).map((name, i) => `${name} = ?${i + 3}`).join(', ')} WHERE id = ?1 AND revision = ?2`)
        .bind(id, revision, ...Object.values(columns)),
    ]);
    return changesOf(results.at(-1)) === 1 ? { ok: true } : { ok: false, reason: await this.#refusal(id) };
  }

  /** Switches a discount off or on again. */
  async setActive(id: string, revision: number, active: boolean): Promise<DiscountSwitch> {
    const results = await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO discount_history (discount_id, data, at)
           SELECT discount_id, json_set(data, '$.active', json(?3)), ?4 FROM discount_history WHERE discount_id = ?1 AND ${UNCHANGED} ORDER BY at DESC, rowid DESC LIMIT 1`,
        )
        .bind(id, revision, active ? 'true' : 'false', this.#now()),
      this.#db.prepare('UPDATE discounts SET revision = revision + 1, active = ?3 WHERE id = ?1 AND revision = ?2').bind(id, revision, active ? 1 : 0),
    ]);
    return changesOf(results.at(-1)) === 1 ? { ok: true } : { ok: false, reason: await this.#refusal(id) };
  }

  /** Deletes a discount no order has ever had. Its history stays, switched off: it may have been public. */
  async remove(id: string, revision: number): Promise<DiscountRemoval> {
    const used = async () => (await this.#db.prepare('SELECT 1 AS used FROM discount_uses WHERE discount_id = ?').bind(id).first()) !== null;
    if (await used()) return { ok: false, reason: 'used' };
    try {
      const results = await this.#db.batch([
        this.#db
          .prepare(
            `INSERT INTO discount_history (discount_id, data, at)
             SELECT discount_id, json_set(data, '$.active', json('false')), ?3 FROM discount_history WHERE discount_id = ?1 AND ${UNCHANGED} ORDER BY at DESC, rowid DESC LIMIT 1`,
          )
          .bind(id, revision, this.#now()),
        this.#db.prepare('DELETE FROM discounts WHERE id = ?1 AND revision = ?2').bind(id, revision),
      ]);
      if (changesOf(results.at(-1)) > 0) return { ok: true };
    } catch (error) {
      // An order took it in between: the foreign key refuses, and the batch is rolled back.
      if (await used()) return { ok: false, reason: 'used' };
      throw error;
    }
    return { ok: false, reason: await this.#refusal(id) };
  }

  /** The id of the discount a typed code stands for; `undefined` when there is none. Whether it is open is `isOpenTo`'s. */
  async byCode(typed: string): Promise<string | undefined> {
    const code = normaliseCode(typed);
    if (!CODE.test(code)) return undefined;
    return (await this.#db.prepare("SELECT id FROM discounts WHERE code = ? AND application = 'code'").bind(code).first<{ id: string }>())?.id;
  }

  /** What is known of a customer by their normalised address; without one, only how often each discount is in use. */
  async history(email?: string): Promise<DiscountHistory> {
    const [uses, invited, orders] = await this.#db.batch([
      this.#db
        .prepare(`SELECT u.discount_id AS id, COUNT(*) AS total, SUM(o.email IS ?1) AS own FROM discount_uses AS u JOIN orders AS o ON o.id = u.order_id WHERE o.state NOT IN ${ENDED} GROUP BY u.discount_id`)
        .bind(email ?? null),
      this.#db.prepare('SELECT discount_id AS id FROM discount_customers WHERE email = ?').bind(email ?? null),
      this.#db.prepare(`SELECT 1 AS ordered FROM orders WHERE email = ? AND state NOT IN ${ENDED} LIMIT 1`).bind(email ?? null),
    ]);
    return {
      uses: Object.fromEntries(rowsOf<{ id: string; total: number; own: number }>(uses).map((row) => [row.id, { total: row.total, ...(email === undefined ? {} : { customer: row.own }) }])),
      ...(email === undefined ? {} : { invited: rowsOf<{ id: string }>(invited).map((row) => row.id), ordered: rowsOf(orders).length > 0 }),
    };
  }

  /** Whether an order with these uses would pass a limit now, or name a discount deleted since: why storing one has failed. */
  async isSpent(email: string, claims: readonly DiscountClaim[]): Promise<boolean> {
    const { uses, ordered = false } = await this.history(email);
    const there = new Set(rowsOf<{ id: string }>(await this.#db.prepare('SELECT id FROM discounts').all()).map((row) => row.id));
    if (!claims.every(({ id }) => there.has(id))) return true;
    return claims.some(({ id, firstOrder, customerLimit = Infinity, totalLimit = Infinity }) => {
      const { total, customer = 0 } = uses[id] ?? { total: 0 };
      return total >= totalLimit || customer >= customerLimit || (firstOrder && ordered);
    });
  }

  /** What prices in a currency and discounts were, in the order they changed: what `lowestBefore` works from. */
  async past(currency: Currency): Promise<{ prices: PriceChange[]; discounts: Map<string, DiscountChange[]> }> {
    const [prices, sessions, writes] = await this.#db.batch([
      this.#db.prepare('SELECT * FROM price_history WHERE currency = ? ORDER BY at, rowid').bind(oneOf(CURRENCIES, currency, 'the currency asked for')),
      this.#db.prepare("SELECT kind AS technician_id, 'recording' AS service, amount, includes_vat, at FROM recording_price_history WHERE currency = ? ORDER BY at, rowid").bind(currency),
      this.#db.prepare('SELECT * FROM discount_history ORDER BY at, rowid'),
    ]);
    const discounts = new Map<string, DiscountChange[]>();
    for (const { discount_id, data, at } of rowsOf<{ discount_id: string; data: string; at: number }>(writes))
      discounts.set(discount_id, [...(discounts.get(discount_id) ?? []), { at, discount: writtenAs(data) }]);
    return {
      prices: [prices, sessions].flatMap((rows) => rowsOf<{ technician_id: string; service: string; amount: number | null; includes_vat: number; at: number }>(rows)).map((row) => ({
        technician: row.technician_id,
        service: row.service,
        at: row.at,
        ...(row.amount === null ? {} : { amount: row.amount }),
        withVat: row.includes_vat === 1,
      })),
      discounts,
    };
  }

  #columns({ names, value, application, code, audience, validFrom, validTo, minTracks, minAmount, firstOrder, customerLimit, totalLimit, stackable }: DiscountDetails) {
    return {
      name_en: names.en.trim(),
      name_de: names.de.trim(),
      name_cs: names.cs.trim(),
      kind: value.kind,
      rate_bp: value.kind === 'percent' ? value.rateBp : null,
      amount_czk: value.kind === 'amount' ? (value.amounts.CZK ?? null) : null,
      amount_eur: value.kind === 'amount' ? (value.amounts.EUR ?? null) : null,
      application,
      code: application === 'code' ? (code ?? null) : null,
      audience,
      valid_from: validFrom,
      valid_to: validTo ?? null,
      min_tracks: minTracks ?? null,
      min_czk: minAmount?.CZK ?? null,
      min_eur: minAmount?.EUR ?? null,
      first_order: firstOrder ? 1 : 0,
      customer_limit: customerLimit ?? null,
      total_limit: totalLimit ?? null,
      stackable: stackable ? 1 : 0,
    };
  }

  /** The rows that belong to a discount. A list goes as one JSON parameter, so its length meets no limit of D1's. */
  #children(id: string, revision: number, { value, services, requires, audience, customers }: DiscountDetails): D1StatementLike[] {
    const list = (sql: string, ...params: string[]) => this.#db.prepare(`${sql} WHERE ${UNCHANGED}`).bind(id, revision, ...params);
    return [
      list(
        "INSERT INTO discount_tiers (discount_id, min_tracks, rate_bp) SELECT ?1, json_extract(value, '$.minTracks'), json_extract(value, '$.rateBp') FROM json_each(?3)",
        JSON.stringify(value.kind === 'tiers' ? value.tiers : []),
      ),
      ...([['discounted', services], ['required', requires]] as const).map(([role, own]) => list('INSERT INTO discount_services (discount_id, role, service) SELECT ?1, ?3, value FROM json_each(?4)', role, JSON.stringify([...new Set(own)]))),
      list('INSERT INTO discount_customers (discount_id, email) SELECT ?1, value FROM json_each(?3)', JSON.stringify(audience === 'customers' ? [...new Set(customers)] : [])),
    ];
  }

  #history(id: string, revision: number, discount: Discount, now: number): D1StatementLike {
    return this.#db.prepare(`INSERT INTO discount_history (discount_id, data, at) SELECT ?1, ?3, ?4 WHERE ${UNCHANGED}`).bind(id, revision, JSON.stringify(discount), now);
  }

  /** The problem of a code another discount has, a switched-off one too. */
  async #taken({ application, code }: DiscountDetails, id = ''): Promise<DiscountProblem[]> {
    if (application !== 'code' || code === undefined) return [];
    return (await this.#db.prepare('SELECT 1 AS found FROM discounts WHERE code = ? AND id <> ?').bind(code, id).first()) === null ? [] : [{ field: 'code', code: 'taken' }];
  }

  async #refusal(id: string): Promise<'conflict' | 'not-found'> {
    return (await this.#db.prepare('SELECT 1 AS found FROM discounts WHERE id = ?').bind(id).first()) === null ? 'not-found' : 'conflict';
  }
}

/** A discount from its history. A fixed amount from before migration 0005 is one number, in crowns. */
function writtenAs(data: string): Discount {
  const discount = JSON.parse(data) as Omit<Discount, 'value'> & { value: DiscountValue | { kind: 'amount'; amount: number } };
  const { value } = discount;
  return { ...discount, value: 'amount' in value ? { kind: 'amount', amounts: { CZK: value.amount } } : value };
}

/** The terms among the details: neither the code nor the customers. */
function termsIn({ code: _, customers: __, ...terms }: DiscountDetails): Omit<Discount, 'id' | 'active'> {
  return terms;
}
