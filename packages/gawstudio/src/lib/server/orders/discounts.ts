// The discounts of an order: which are open to a buyer, which of them an order meets, what each takes off, and which
// of them apply together. Pure: the discounts are data (rows of the database, `../db/discounts.ts`), and the time and
// what is known of the buyer are inputs. `quote` calls this for the pages and for the checkout alike.
//
// The rules (decided by the owner):
// - A discount takes from the services it names, never from an add-on. "Mix" is a mix with the preparation too.
// - Tiers by the number of tracks (the quantity discount) come first, each order line on its own number of tracks.
//   Percentages follow, each from the price the ones before it left (5 % and 20 % make 24 %), and a fixed amount last,
//   so the customer gets all of it.
// - A quantity discount that stacks goes with any other. Beside it applies one of the discounts that do not stack, or
//   all of those that do. Whichever of these comes to the lowest total wins, and at equal totals the one that uses up
//   fewer discounts.
// - Something always stays to pay: `LEAST_TO_PAY`, with VAT.
import { appliesIn } from '../../discount-currencies.ts';
import { QUEUE_KINDS } from './catalogue.ts';
import type { Catalogue } from './catalogue.ts';
import { CURRENCIES, percentOf, totals } from './money.ts';
import type { Currency, Prices } from './money.ts';

/** What a discount can be for: the kinds of work a technician does, and recording. */
export const DISCOUNTED_SERVICES = [...QUEUE_KINDS, 'recording'] as const;
export type DiscountedService = (typeof DISCOUNTED_SERVICES)[number];

/** The services one order can have together (`startCheckout` refuses any other cart). */
export const ORDERED_TOGETHER: readonly (readonly DiscountedService[])[] = [['mix', 'mastering'], ['ai-mix', 'ai-mastering'], ['recording']];

/** How a discount comes to an order: by itself, by the visitor taking the offer, or by a code. */
export const APPLICATIONS = ['automatic', 'offer', 'code'] as const;
export type Application = (typeof APPLICATIONS)[number];

export const AUDIENCES = ['everyone', 'customers'] as const;
export type Audience = (typeof AUDIENCES)[number];

/** A discount's name in the languages of the site. */
export type DiscountNames = Readonly<Record<'en' | 'de' | 'cs', string>>;

export interface DiscountTier {
  /** From how many tracks of one order line. */
  minTracks: number;
  rateBp: number;
}

export type DiscountValue =
  | { kind: 'percent'; rateBp: number }
  /** The rate of the highest tier the line reaches. Ascending by `minTracks`. */
  | { kind: 'tiers'; tiers: readonly DiscountTier[] }
  /** Off the price with VAT, per currency, in minor units. An order in one without an amount does not get it: nothing is converted. */
  | { kind: 'amount'; amounts: Readonly<Partial<Record<Currency, number>>> };

/**
 * A discount as prices are computed with it. Its code and its customers' addresses are not here: whether the visitor
 * gave the code, and whether the customer is one of the chosen, is in the `Buyer`. So nothing that prices a page can
 * put either on it.
 */
export interface Discount {
  id: string;
  names: DiscountNames;
  value: DiscountValue;
  application: Application;
  audience: Audience;
  /** Epoch ms. */
  validFrom: number;
  /** Epoch ms, the first moment it no longer applies; without it, until switched off. */
  validTo?: number;
  services: readonly DiscountedService[];
  /** The least number of tracks of the discounted services, over the whole order. */
  minTracks?: number;
  /** The least the discounted services cost before discounts, with VAT, per currency. A currency without one is out. */
  minAmount?: Readonly<Partial<Record<Currency, number>>>;
  /** Services that must all be in the order, whether discounted or not. */
  requires: readonly DiscountedService[];
  firstOrder: boolean;
  customerLimit?: number;
  totalLimit?: number;
  /** Whether it applies together with the others that stack; tiers that do, with every other. */
  stackable: boolean;
  active: boolean;
}

/**
 * What the server knows of a buyer's past. A part that is `undefined` is not known, as on a page before the customer
 * has given an address.
 */
export interface DiscountHistory {
  /** Whether they have an order already, one still waiting for its payment too, a cancelled or refunded one not. */
  ordered?: boolean;
  /** The discounts for chosen customers that this one is among. */
  invited?: readonly string[];
  /** How often each discount is in use, by this customer and by everyone. A discount without an entry never was. */
  uses: Readonly<Record<string, { customer?: number; total: number }>>;
}

export interface Buyer {
  /** The server's time, epoch ms. */
  now: number;
  /** The discounts the visitor has taken: the offer's, and one whose code they gave. */
  unlocked?: readonly string[];
  history?: DiscountHistory;
}

/** What always stays to pay, with VAT: 1 Kč, and 10 cents in euros. */
export const LEAST_TO_PAY: Readonly<Record<Currency, number>> = { CZK: 100, EUR: 10 };

export const isRunning = (discount: Pick<Discount, 'active' | 'validFrom' | 'validTo'>, now: number): boolean =>
  discount.active && now >= discount.validFrom && (discount.validTo === undefined || now < discount.validTo);

/**
 * Whether a buyer can have the discount, whatever they order. A condition on the customer that cannot be judged yet
 * counts as met only for a discount they have taken themselves, whose conditions they have been told; the checkout
 * knows the customer, judges it again, and never charges more than the page showed (`expectedTotal`).
 */
export function isOpenTo(discount: Discount, { now, unlocked = [], history }: Buyer): boolean {
  if (!isRunning(discount, now)) return false;
  const taken = unlocked.includes(discount.id);
  if (discount.application !== 'automatic' && !taken) return false;
  const uses = history && Object.hasOwn(history.uses, discount.id) ? history.uses[discount.id] : undefined;
  if (discount.totalLimit !== undefined && (uses?.total ?? 0) >= discount.totalLimit) return false;
  if (discount.customerLimit !== undefined && (uses?.customer ?? 0) >= discount.customerLimit) return false;
  if (discount.audience === 'customers' && !(history?.invited ? history.invited.includes(discount.id) : taken)) return false;
  return !discount.firstOrder || (history?.ordered === undefined ? taken : !history.ordered);
}

/** Whether the discount can take anything from a service sold in a currency, given an order that meets the rest. */
export const canTakeFrom = (discount: Pick<Discount, 'services' | 'value' | 'minAmount'>, service: DiscountedService, currency: Currency): boolean =>
  discount.services.includes(service) && appliesIn(discount).includes(currency);

/** The currencies each service has a price in. */
export type SoldIn = Readonly<Record<DiscountedService, readonly Currency[]>>;

/** What the catalogue sells each service in: for the work of technicians, what any of them has a price in; for recording, a block or a day, with our technician or without (an hour alone is on no page). */
export function soldIn({ services, recording }: Pick<Catalogue, 'services' | 'recording'>): SoldIn {
  const pricedIn = (prices: readonly (Prices | undefined)[]): Currency[] => CURRENCIES.filter((currency) => prices.some((price) => price?.[currency] !== undefined));
  const ofKind = (kind: DiscountedService): (Prices | undefined)[] =>
    kind === 'recording' ? [recording?.block.prices, recording?.day.prices, recording?.rental?.block, recording?.rental?.day] : services.filter((service) => service.kind === kind).flatMap((service) => Object.values(service.prices));
  return Object.fromEntries(DISCOUNTED_SERVICES.map((service) => [service, pricedIn(ofKind(service))])) as unknown as SoldIn;
}

/** The services with a page of their own: the AI ones have none yet, so an offer for them alone would lead nowhere. */
const ON_PAGES: readonly DiscountedService[] = ['mix', 'mastering', 'recording'];

/** The discount for those of its services that it can take from in a currency they are sold in; `undefined` when there is none, so that no page promises it. */
export function asSold<T extends Discount>(discount: T, sold: SoldIn): T | undefined {
  const services = discount.services.filter((service) => sold[service].some((currency) => canTakeFrom(discount, service, currency) && discount.requires.every((other) => sold[other].includes(currency))));
  return services.length > 0 ? { ...discount, services } : undefined;
}

/** A line of an order that a discount can take from. */
export interface DiscountableLine {
  service: DiscountedService;
  /** 0 for a recording session. */
  tracks: number;
  /** In the basis of the calculation, minor units. */
  amount: number;
}

export interface Reduction {
  discount: Discount;
  /** Positive, in the basis of the calculation, minor units. */
  amount: number;
  /** For a tier: the line it is for and the rate it reached. */
  tier?: { line: number; rateBp: number };
}

export interface DiscountBasis {
  currency: Currency;
  vatRateBp: number;
  pricesIncludeVat: boolean;
  /** The sum of every line, the add-ons too. */
  sum: number;
}

/** The rate a number of tracks reaches; 0 for none. */
export function tierRate(tiers: readonly DiscountTier[], tracks: number): number {
  return tiers.reduce((best, tier) => (tracks >= tier.minTracks && tier.minTracks >= best.minTracks ? tier : best), { minTracks: 0, rateBp: 0 }).rateBp;
}

/** Whether an order meets the discount's own conditions. */
function isMet(discount: Discount, lines: readonly DiscountableLine[], { currency, vatRateBp, pricesIncludeVat }: DiscountBasis): boolean {
  const own = lines.filter((line) => canTakeFrom(discount, line.service, currency));
  if (own.length === 0) return false;
  if (discount.minTracks !== undefined && own.reduce((sum, line) => sum + line.tracks, 0) < discount.minTracks) return false;
  if (!discount.requires.every((service) => lines.some((line) => line.service === service))) return false;
  if (!discount.minAmount) return true;
  const least = discount.minAmount[currency];
  return least !== undefined && totals(own.reduce((sum, line) => sum + line.amount, 0), vatRateBp, pricesIncludeVat).total >= least;
}

/** The least sum of lines that comes to `LEAST_TO_PAY`. */
function leastSum({ currency, vatRateBp, pricesIncludeVat }: DiscountBasis): number {
  let sum = 0;
  while (totals(sum, vatRateBp, pricesIncludeVat).total < LEAST_TO_PAY[currency]) sum += 1;
  return sum;
}

const ORDER: Record<DiscountValue['kind'], number> = { tiers: 0, percent: 1, amount: 2 };

/** What these discounts, applied together, take off an order. One that takes nothing is not in the list. */
export function reductionsOf(discounts: readonly Discount[], lines: readonly DiscountableLine[], basis: DiscountBasis): Reduction[] {
  const left = lines.map((line) => line.amount);
  let spare = Math.max(0, basis.sum - leastSum(basis));
  const reductions: Reduction[] = [];
  const take = (reduction: Reduction): number => {
    const amount = Math.min(reduction.amount, spare);
    if (amount <= 0) return 0;
    spare -= amount;
    reductions.push({ ...reduction, amount });
    return amount;
  };

  const met = discounts.filter((discount) => isMet(discount, lines, basis)).sort((a, b) => ORDER[a.value.kind] - ORDER[b.value.kind]);
  for (const discount of met) {
    const { value } = discount;
    const own = lines.flatMap((line, i) => (discount.services.includes(line.service) ? [i] : []));
    if (value.kind === 'tiers') {
      for (const line of own) {
        const rateBp = tierRate(value.tiers, lines[line]!.tracks);
        left[line]! -= take({ discount, amount: percentOf(left[line]!, rateBp), tier: { line, rateBp } });
      }
      continue;
    }
    const base = own.reduce((sum, i) => sum + left[i]!, 0);
    const taken = take({ discount, amount: value.kind === 'percent' ? percentOf(base, value.rateBp) : Math.min(value.amounts[basis.currency] ?? 0, base) });
    // Spread over its lines in proportion, to the last unit, so that a discount on some of them counts from what is left.
    let [passed, spread] = [0, 0];
    for (const i of taken > 0 ? own : []) {
      passed += left[i]!;
      const upTo = Math.round(taken * (passed / base));
      left[i]! -= upTo - spread;
      spread = upTo;
    }
  }
  return reductions;
}

/** The sets that may apply: the stackable ones together, and each of the others with the stackable tiers only. */
export function combinationsOf(discounts: readonly Discount[]): Discount[][] {
  const stacking = discounts.filter((discount) => discount.stackable);
  const quantity = stacking.filter((discount) => discount.value.kind === 'tiers');
  const alone = discounts.filter((discount) => !discount.stackable);
  return [stacking, ...alone.map((discount) => (discount.value.kind === 'tiers' ? [discount] : [...quantity, discount]))];
}

/**
 * The discount the offer card stands for: a running campaign with an end, taken or automatic, and the one that ends
 * first when there are several; else the standing offer, the one that started last. Only what everyone can have, is not
 * used up, and takes something from a service with a page, in a currency it is sold in.
 */
export function currentOffer(discounts: readonly Discount[], sold: SoldIn, { now, history }: Pick<Buyer, 'now' | 'history'>): Discount | undefined {
  const open = discounts.filter(
    (discount) => discount.application !== 'code' && discount.audience === 'everyone' && asSold(discount, sold)?.services.some((service) => ON_PAGES.includes(service)) && isOpenTo(discount, { now, unlocked: [discount.id], ...(history ? { history } : {}) }),
  );
  const timed = open.filter((discount) => discount.validTo !== undefined).sort((a, b) => a.validTo! - b.validTo!);
  const standing = open.filter((discount) => discount.application === 'offer').sort((a, b) => a.validFrom - b.validFrom);
  return timed[0] ?? standing.at(-1);
}
