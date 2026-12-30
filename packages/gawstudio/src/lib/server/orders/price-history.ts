// The lowest price of a service in the 30 days before a public discount: the figure to show beside a reduced price
// (Directive 98/6/EC, article 6a). Pure: the histories come from the database (`../db/discounts.ts`), and each past
// moment is priced by `quote` as it would have been priced then.
import { ANYONE, catalogueOf } from './catalogue.ts';
import type { Catalogue, RecordingKind, StudioRules } from './catalogue.ts';
import { canTakeFrom, isRunning } from './discounts.ts';
import type { Discount } from './discounts.ts';
import type { Currency } from './money.ts';
import { PREPARED, RENTAL } from './offers.ts';
import type { PagedService } from './offers.ts';
import type { PriceList, PriceRow } from './price-list.ts';
import { quote } from './quote.ts';
import type { QuoteRequest } from './quote.ts';

/**
 * A technician's price for one service and currency from `at` on; without an `amount` it was not offered. Of the
 * service `recording` the "technician" is what is booked, a `RecordingKind`: the studio itself sets those prices.
 */
export interface PriceChange {
  technician: string;
  service: string;
  at: number;
  amount?: number;
  withVat: boolean;
}

/** What a discount said from `at` on. */
export interface DiscountChange {
  at: number;
  discount: Discount;
}

/** Everything that was, in the order it changed. */
export interface Past {
  prices: readonly PriceChange[];
  discounts: ReadonlyMap<string, readonly DiscountChange[]>;
  rules: StudioRules;
}

export const LOOK_BACK = 30 * 24 * 3_600_000;

/**
 * A reduction announced to everybody: not a tier (a price for a quantity is no reduction), not by a code, for chosen
 * customers or for a first order only.
 */
export const isPublic = ({ value, application, audience, firstOrder }: Discount): boolean => value.kind !== 'tiers' && application !== 'code' && audience === 'everyone' && !firstOrder;

/** The last change at or before a moment, from changes in the order they were made. */
const lastAt = <T extends { at: number }>(changes: readonly T[], at: number): T | undefined => changes.findLast((change) => change.at <= at);

/**
 * When a discount that runs now began to, through every write that did not interrupt it; `undefined` when it does not
 * run. A version that does not `count` interrupts it as one switched off does.
 */
export function startedAt(changes: readonly DiscountChange[], now: number, counts: (discount: Discount) => boolean = () => true): number | undefined {
  let start: number | undefined;
  for (let moment = now; ; moment = start - 1) {
    const change = lastAt(changes, moment);
    if (!change || !isRunning(change.discount, moment) || !counts(change.discount)) return start;
    start = Math.max(change.at, change.discount.validFrom);
    if (start > change.at) return start;
  }
}

/** What an order came to at a moment, with these discounts taken; nothing when it could not be ordered. */
const totalOf = (catalogue: Catalogue, request: QuoteRequest, taken: readonly Discount[], now: number): number[] => {
  const result = quote(catalogue, request, { now, unlocked: taken.map(({ id }) => id) });
  return result.ok ? [result.quote.total] : [];
};

/**
 * The lowest price with VAT of one track, or of one session, in the 30 days before `start`, the public discounts of those days counted
 * in; `undefined` when it was not offered in them. A discount with a limit counts as if it had never run out: the
 * figure may only err to the low side.
 */
export function lowestBefore(
  { prices, discounts, rules }: Past,
  { technician, service, currency, start }: { technician: string; service: string; currency: Currency; start: number },
): number | undefined {
  const own = prices.filter((change) => change.technician === technician && change.service === service);
  const from = start - LOOK_BACK;
  // The price can only change at these moments.
  const moments = new Set([from, ...own.map(({ at }) => at)]);
  for (const changes of discounts.values()) for (const { at, discount } of changes) for (const moment of [at, discount.validFrom, discount.validTo]) if (moment !== undefined) moments.add(moment);
  const lowest = [...moments]
    .filter((moment) => moment >= from && moment < start)
    .flatMap((now) => {
      const price = lastAt(own, now);
      if (price?.amount === undefined) return [];
      const then = [...discounts.values()].flatMap((changes) => lastAt(changes, now)?.discount ?? []).filter(isPublic);
      if (service === 'recording') return totalOf(catalogueOf(rules, [], then, { prices: { [technician]: { [currency]: price.amount } }, ...(price.withVat ? { withVat: { [technician]: [currency] } } : {}) }), { currency, recording: [{ type: technician as Exclude<RecordingKind, 'hour'> }] }, then, now);
      const priced = { id: technician, name: technician, weeklyCapacity: 0, prices: { [service]: { [currency]: price.amount } }, ...(price.withVat ? { withVat: { [service]: [currency] } } : {}) };
      return totalOf(catalogueOf(rules, [priced], then), { currency, tracks: [{ service, technician, tracks: 1 }] }, then, now);
    });
  return lowest.length > 0 ? Math.min(...lowest) : undefined;
}

/**
 * An order page's prices with that figure (`lowest`) on each that a public discount has reduced: before the earliest
 * of its discounts began to be a public one for this service. For the price before a technician or a length is chosen it is the lowest of them all, for a rental of the rentals.
 */
export function withLowest(list: PriceList, name: PagedService, past: Past, now: number): PriceList {
  const starts = new Map(list.discounts.filter(isPublic).map(({ id }) => [id, startedAt(past.discounts.get(id) ?? [], now, (then) => isPublic(then) && canTakeFrom(then, name, list.currency))]));
  const known = new Map<string, number | undefined>();
  const before = (technician: string, service: string, start: number): number | undefined => {
    const key = `${technician} ${service} ${start}`;
    if (!known.has(key)) known.set(key, lowestBefore(past, { technician, service, currency: list.currency, start }));
    return known.get(key);
  };
  const marked = (rows: Record<string, PriceRow[]>, service: string | undefined): Record<string, PriceRow[]> => {
    const lowestOf = (id: string) => id === ANYONE || (service === 'recording' && id === RENTAL + ANYONE);
    const rented = (id: string) => service === 'recording' && id.startsWith(RENTAL);
    const technicians = Object.keys(rows).filter((id) => !lowestOf(id));
    return Object.fromEntries(
      Object.entries(rows).map(([id, own]) => [
        id,
        own.map((row) => {
          const start = Math.min(...row.discounts.flatMap((discount) => starts.get(discount.id) ?? []));
          if (service === undefined || !Number.isFinite(start)) return row;
          const lowest = Math.min(...(lowestOf(id) ? technicians.filter((each) => rented(each) === rented(id)) : [id]).flatMap((technician) => before(technician, service, start) ?? []));
          return Number.isFinite(lowest) ? { ...row, lowest } : row;
        }),
      ]),
    );
  };
  return { ...list, rows: marked(list.rows, name), prepared: marked(list.prepared, name === 'recording' ? undefined : PREPARED[name]) };
}
