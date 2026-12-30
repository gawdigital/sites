// What an order page says about prices: for every engineer and every number of tracks the form offers, exactly what
// `quote` would charge, already worked out. The page's script only looks a row up, so there is no second calculation
// that could round or discount in another way. Pure.
import { ANYONE, techniciansFor } from './catalogue.ts';
import type { Catalogue } from './catalogue.ts';
import { isOpenTo } from './discounts.ts';
import type { Buyer, Discount, DiscountedService } from './discounts.ts';
import { totals } from './money.ts';
import type { Currency } from './money.ts';
import { PREPARED } from './offers.ts';
import type { OrderedService } from './offers.ts';
import { quote } from './quote.ts';

/** The most tracks one order line of the form can have. */
export const MOST_TRACKS = 10;

/** One price as the page shows it. Every amount is in minor units, and with VAT unless it says otherwise. */
export interface PriceRow {
  total: number;
  /** Without VAT. */
  net: number;
  vat: number;
  /** One track before discounts. */
  each: number;
  /** Before the discounts; absent when none applies. */
  before?: number;
  /** What each discount takes off, in the order they apply; together `before` less `total`. */
  discounts: { id: string; amount: number }[];
  /** The lowest price of one track in the 30 days before a public discount that applies here (`withLowest`). */
  lowest?: number;
}

export interface PriceList {
  currency: Currency;
  vatRateBp: number;
  /** Rows for 1, 2 … `MOST_TRACKS` tracks by the technician's id; `ANYONE` is the lowest price. Empty when nobody offers it. */
  rows: Record<string, PriceRow[]>;
  /** The same with the preparation included, for those who offer it. */
  prepared: Record<string, PriceRow[]>;
  /** The discounts open to this visitor that can take from the service, whether this order meets them or not. */
  discounts: Discount[];
}

function rowOf(catalogue: Catalogue, service: string, technician: string, tracks: number, currency: Currency, buyer: Buyer): PriceRow | undefined {
  const priced = quote(catalogue, { currency, tracks: [{ service, technician, tracks }] }, buyer);
  const plain = quote({ ...catalogue, discounts: [] }, { currency, tracks: [{ service, technician, tracks }] }, buyer);
  const one = quote({ ...catalogue, discounts: [] }, { currency, tracks: [{ service, technician, tracks: 1 }] }, buyer);
  if (!priced.ok || !plain.ok || !one.ok) return undefined;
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
  return { total, net: subtotal, vat, each: one.quote.total, ...(discounts.length > 0 ? { before } : {}), discounts };
}

/** The prices of a service with an order page, for this visitor. */
export function priceListOf(catalogue: Catalogue, name: OrderedService, currency: Currency, buyer: Buyer): PriceList {
  const rowsOf = (service: string | undefined): Record<string, PriceRow[]> => {
    const ids = service === undefined ? [] : techniciansFor(catalogue, service, currency).map(({ id }) => id);
    return Object.fromEntries(
      (ids.length > 0 ? [...ids, ANYONE] : []).map((id) => [
        id,
        Array.from({ length: MOST_TRACKS }, (_, i) => rowOf(catalogue, service!, id, i + 1, currency, buyer)).filter((row) => row !== undefined),
      ]),
    );
  };
  const kind: DiscountedService = name;
  return {
    currency,
    vatRateBp: catalogue.vatRateBp,
    rows: rowsOf(name),
    prepared: rowsOf(PREPARED[name]),
    discounts: catalogue.discounts.filter((discount) => discount.services.includes(kind) && isOpenTo(discount, buyer)),
  };
}
