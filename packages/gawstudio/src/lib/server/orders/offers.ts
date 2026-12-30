// What an order page offers, taken from the catalogue: the engineers of a service with their prices, and the price
// before one is chosen, without VAT. Pure, and priced by the same `askedPrice` the quote uses. What a number of
// tracks comes to with VAT and the discounts is `price-list.ts`.
import { ANYONE, techniciansFor } from './catalogue.ts';
import type { Catalogue, RecordingKind } from './catalogue.ts';
import type { Currency } from './money.ts';
import { trackPrice } from './quote.ts';

/** The services with an order page. */
export type OrderedService = 'mix' | 'mastering';

/** The services with a page that names a price: those, and the recording, which is booked. */
export type PagedService = OrderedService | 'recording';

/** What the recording's page sells: a block of hours or a whole day, with our technician or without. A free window by the hour is not on it. */
export const BOOKED_KINDS = ['block', 'day', 'rental-block', 'rental-day'] as const satisfies readonly RecordingKind[];

/** What the kinds sold without our technician start with. */
export const RENTAL = 'rental-';

export interface EngineerOffer {
  /** The technician's id, which the form sends: a name can change, and two can share one. */
  id: string;
  name: string;
  /** Per track without VAT, minor units. */
  price: number;
  /** Per track with the preparation included, without VAT, minor units; absent when they do not offer it. */
  prepared?: number;
}

export interface Offer {
  currency: Currency;
  /** Who offers the service, in catalogue order; empty when nobody does. */
  engineers: EngineerOffer[];
  /** The lowest price; absent when nobody offers the service. */
  from?: number;
}

/** The service that includes the preparation of the tracks, for a service that has one: a price of its own. */
export const PREPARED: Partial<Record<OrderedService, string>> = { mix: 'mix-preprocess' };

export function offerOf(catalogue: Catalogue, name: OrderedService, currency: Currency): Offer {
  const service = catalogue.services.find((s) => s.id === name);
  if (!service) return { currency, engineers: [] };
  const withPreparation = catalogue.services.find((s) => s.id === PREPARED[name]);
  const engineers = techniciansFor(catalogue, name, currency).flatMap(({ id, name }): EngineerOffer[] => {
    const price = trackPrice(service, id, currency, catalogue);
    const prepared = withPreparation && trackPrice(withPreparation, id, currency, catalogue);
    return price === undefined ? [] : [{ id, name, price, ...(prepared === undefined ? {} : { prepared }) }];
  });
  const from = trackPrice(service, ANYONE, currency, catalogue);
  return { currency, engineers, ...(from === undefined || engineers.length === 0 ? {} : { from }) };
}
