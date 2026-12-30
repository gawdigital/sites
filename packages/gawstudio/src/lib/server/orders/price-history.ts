// The lowest price of a service in the 30 days before a public discount: the figure to show beside a reduced price
// (Directive 98/6/EC, article 6a). Pure: the histories come from the database (`../db/discounts.ts`), and each past
// moment is priced by `quote` as it would have been priced then.
import { catalogueOf } from './catalogue.ts';
import type { StudioRules } from './catalogue.ts';
import { isRunning } from './discounts.ts';
import type { Discount } from './discounts.ts';
import type { Currency } from './money.ts';
import { quote } from './quote.ts';

/** A technician's price for one service and currency from `at` on; without an `amount` it was not offered. */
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

export const LOOK_BACK = 30 * 24 * 3_600_000;

/**
 * A reduction announced to everybody: not a tier (a price for a quantity is no reduction), not by a code, for chosen
 * customers or for a first order only.
 */
export const isPublic = ({ value, application, audience, firstOrder }: Discount): boolean => value.kind !== 'tiers' && application !== 'code' && audience === 'everyone' && !firstOrder;

/** The last change at or before a moment, from changes in the order they were made. */
const lastAt = <T extends { at: number }>(changes: readonly T[], at: number): T | undefined => changes.findLast((change) => change.at <= at);

/** When a discount that runs now began to, through every write that did not interrupt it; `undefined` when it does not run. */
export function startedAt(changes: readonly DiscountChange[], now: number): number | undefined {
  let start: number | undefined;
  for (let moment = now; ; moment = start - 1) {
    const change = lastAt(changes, moment);
    if (!change || !isRunning(change.discount, moment)) return start;
    start = Math.max(change.at, change.discount.validFrom);
    if (start > change.at) return start;
  }
}

/**
 * The lowest price with VAT of one track in the 30 days before `start`, the public discounts of those days counted
 * in; `undefined` when it was not offered in them. A discount with a limit counts as if it had never run out: the
 * figure may only err to the low side.
 */
export function lowestBefore(
  { prices, discounts, rules }: { prices: readonly PriceChange[]; discounts: ReadonlyMap<string, readonly DiscountChange[]>; rules: StudioRules },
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
      const priced = { id: technician, name: technician, weeklyCapacity: 0, prices: { [service]: { [currency]: price.amount } }, ...(price.withVat ? { withVat: { [service]: [currency] } } : {}) };
      const result = quote(catalogueOf(rules, [priced], then), { currency, tracks: [{ service, technician, tracks: 1 }] }, { now, unlocked: then.map(({ id }) => id) });
      return result.ok ? [result.quote.total] : [];
    });
  return lowest.length > 0 ? Math.min(...lowest) : undefined;
}
