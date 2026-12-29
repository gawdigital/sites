// What an order page offers, taken from the catalogue: the engineers of a service with their prices, and the price
// before one is chosen. Pure, and priced by the same `trackPrice` the quote uses, so the page never names a price
// the server would not charge for a track.
import { ANYONE, techniciansFor } from './catalogue.ts';
import type { Catalogue } from './catalogue.ts';
import type { Currency } from './money.ts';
import { trackPrice } from './quote.ts';

/** The services with an order page. */
export type OrderedService = 'mix' | 'mastering';

export interface EngineerOffer {
  /** The technician's id, which the form sends: a name can change, and two can share one. */
  id: string;
  name: string;
  /** Per track, minor units. */
  price: number;
  /** Per track with the preparation included, minor units; absent when they do not offer it. */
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
const PREPARED: Partial<Record<OrderedService, string>> = { mix: 'mix-preprocess' };

export function offerOf(catalogue: Catalogue, name: OrderedService, currency: Currency): Offer {
  const service = catalogue.services.find((s) => s.id === name);
  if (!service) return { currency, engineers: [] };
  const withPreparation = catalogue.services.find((s) => s.id === PREPARED[name]);
  const engineers = techniciansFor(catalogue, name, currency).flatMap(({ id, name }): EngineerOffer[] => {
    const price = trackPrice(service, id, currency);
    const prepared = withPreparation && trackPrice(withPreparation, id, currency);
    return price === undefined ? [] : [{ id, name, price, ...(prepared === undefined ? {} : { prepared }) }];
  });
  const from = trackPrice(service, ANYONE, currency);
  return { currency, engineers, ...(from === undefined || engineers.length === 0 ? {} : { from }) };
}
