// What an order page says about prices: for every engineer and every number of tracks the form offers, exactly what
// `quote` would charge, and for a recording the same for a block and a day, already worked out. The page's script only looks a row up, so there is no second calculation
// that could round or discount in another way. Pure.
import { ANYONE, techniciansFor } from './catalogue.ts';
import type { Catalogue } from './catalogue.ts';
import { canTakeFrom, isOpenTo } from './discounts.ts';
import type { Buyer, Discount } from './discounts.ts';
import { roundDiv, totals } from './money.ts';
import type { Currency } from './money.ts';
import { BOOKED_KINDS, PREPARED, RENTAL } from './offers.ts';
import type { PagedService } from './offers.ts';
import { quote } from './quote.ts';
import type { QuoteRequest } from './quote.ts';

/** The most tracks one order line of the form can have. */
export const MOST_TRACKS = 10;

/** One price as the page shows it. Every amount is in minor units, and with VAT unless it says otherwise. */
export interface PriceRow {
  total: number;
  /** Without VAT. */
  net: number;
  vat: number;
  /** What one of the tracks comes to after the discounts, rounded: the total is what is charged. A recording's is its total. */
  each: number;
  /** Before the discounts; absent when none applies. */
  before?: number;
  /** What each discount takes off, in the order they apply; together `before` less `total`. */
  discounts: { id: string; amount: number }[];
  /** The lowest price of one track, or of the session, in the 30 days before a public discount that applies here (`withLowest`). */
  lowest?: number;
}

export interface PriceList {
  currency: Currency;
  vatRateBp: number;
  /**
   * Rows for 1, 2 … `MOST_TRACKS` tracks by the technician's id; for a recording one row by what is booked
   * (`BOOKED_KINDS`). `ANYONE` is the lowest price, of a rental `rental-anyone`. Empty when it is not sold in the currency.
   */
  rows: Record<string, PriceRow[]>;
  /** The same with the preparation included, for those who offer it. */
  prepared: Record<string, PriceRow[]>;
  /** The discounts open to this visitor that can take from the service, whether this order meets them or not. */
  discounts: Discount[];
}

function rowOf(catalogue: Catalogue, request: QuoteRequest, buyer: Buyer, tracks = 1): PriceRow | undefined {
  const priced = quote(catalogue, request, buyer);
  const plain = quote({ ...catalogue, discounts: [] }, request, buyer);
  if (!priced.ok || !plain.ok) return undefined;
  const { lines, pricesIncludeVat, vatRateBp, subtotal, vat, total } = priced.quote;
  const before = plain.quote.total;
  const discounts: PriceRow['discounts'] = [];
  let [sum, gross] = [0, before];
  for (const { type, code, amount } of lines) {
    sum += amount;
    if (type !== 'discount') continue;
    // The difference of two totals, so that the lines add up on the page as the totals do.
    const next = totals(sum, vatRateBp, pricesIncludeVat).total;
    discounts.push({ id: code, amount: gross - next });
    gross = next;
  }
  return { total, net: subtotal, vat, each: roundDiv(total, tracks), ...(discounts.length > 0 ? { before } : {}), discounts };
}

/** The rows of the recording: a kind with no price in the currency has none, and before one is chosen it is the cheapest, of those with a technician and of those without. */
function sessionRows(catalogue: Catalogue, currency: Currency, buyer: Buyer): Record<string, PriceRow[]> {
  const rows = BOOKED_KINDS.flatMap((type): [string, PriceRow[]][] => {
    const row = rowOf(catalogue, { currency, recording: [{ type }] }, buyer);
    return row ? [[type, [row]]] : [];
  });
  const cheapest = (rental: boolean) =>
    rows.flatMap(([type, own]) => (type.startsWith(RENTAL) === rental ? [own] : [])).reduce<PriceRow[] | undefined>((low, own) => (low && low[0]!.total <= own[0]!.total ? low : own), undefined);
  const [recorded, rented] = [cheapest(false), cheapest(true)];
  return Object.fromEntries([...rows, ...(recorded ? [[ANYONE, recorded] as const] : []), ...(rented ? [[RENTAL + ANYONE, rented] as const] : [])]);
}

/** The prices of a service with a page of its own, for this visitor. */
export function priceListOf(catalogue: Catalogue, name: PagedService, currency: Currency, buyer: Buyer): PriceList {
  const rowsOf = (service: string | undefined): Record<string, PriceRow[]> => {
    const ids = service === undefined ? [] : techniciansFor(catalogue, service, currency).map(({ id }) => id);
    return Object.fromEntries(
      (ids.length > 0 ? [...ids, ANYONE] : []).map((id) => [
        id,
        Array.from({ length: MOST_TRACKS }, (_, i) => rowOf(catalogue, { currency, tracks: [{ service: service!, technician: id, tracks: i + 1 }] }, buyer, i + 1)).filter((row) => row !== undefined),
      ]),
    );
  };
  return {
    currency,
    vatRateBp: catalogue.vatRateBp,
    rows: name === 'recording' ? sessionRows(catalogue, currency, buyer) : rowsOf(name),
    prepared: name === 'recording' ? {} : rowsOf(PREPARED[name]),
    discounts: catalogue.discounts.filter((discount) => canTakeFrom(discount, name, currency) && isOpenTo(discount, buyer)),
  };
}
