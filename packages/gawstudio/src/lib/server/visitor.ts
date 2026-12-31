// What the pages rendered on request know of a visitor before they order: the catalogue as it is now, the discounts
// they have taken and how much of each is used up. Not who they are: the checkout asks that, and judges again.
import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';

import { CatalogueRepository, DiscountRepository } from './db/index.ts';
import type { D1Like } from './db/index.ts';
import { DISCOUNT_COOKIE, takenOf, unlockedBy } from './discount-cookie.ts';
import type { Taken } from './discount-cookie.ts';
import type { Buyer, Catalogue } from './orders/index.ts';
import { database } from './platform.ts';

export interface Visitor {
  catalogue: Catalogue;
  buyer: Buyer;
  taken: Taken;
}

/**
 * Runs a page's reads of the database. No price is better than one that may be wrong: when a read fails, so does the
 * page, with a 503, rather than show an old or made-up one.
 */
export async function reading<T>(read: (db: D1Like) => Promise<T>): Promise<T> {
  try {
    return await read(await database());
  } catch (cause) {
    console.error('the catalogue could not be read', cause);
    error(503, 'The catalogue could not be read');
  }
}

export async function visitorOf(db: D1Like, cookies: RequestEvent['cookies'], now = Date.now()): Promise<Visitor> {
  const taken = takenOf(cookies);
  const [catalogue, history] = await Promise.all([new CatalogueRepository(db).read(), new DiscountRepository(db).history()]);
  return { catalogue, buyer: { now, unlocked: unlockedBy(taken), history }, taken };
}

/** Never from a browser's store without asking; and not kept at all once it is this visitor's own. */
export const keptAs = (cookies: RequestEvent['cookies']): Record<string, string> => ({ 'cache-control': cookies.get(DISCOUNT_COOKIE) === undefined ? 'no-cache' : 'private, no-store' });
