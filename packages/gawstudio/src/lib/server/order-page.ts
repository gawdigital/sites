// The `load` of the two order pages: what the service offers right now, read from the database on every request, so
// a change in the admin shows at once and the page and the checkout go by one list.
import { error } from '@sveltejs/kit';

import { CatalogueRepository } from './db/index.ts';
import { offerOf } from './orders/index.ts';
import type { Offer, OrderedService } from './orders/index.ts';
import { database } from './platform.ts';

/** The pages show euros, as the design does. */
const CURRENCY = 'EUR';

export const orderPage =
  (service: OrderedService) =>
  async ({ setHeaders }: { setHeaders(headers: Record<string, string>): void }): Promise<{ offer: Offer }> => {
    let offer: Offer;
    try {
      offer = offerOf(await new CatalogueRepository(await database()).read(), service, CURRENCY);
    } catch (cause) {
      // No price is better than one that may be wrong: the page fails rather than show an old or made-up one.
      console.error('order page: the catalogue could not be read', cause);
      error(503, 'The catalogue could not be read');
    }
    setHeaders({ 'cache-control': 'no-cache' });
    return { offer };
  };
