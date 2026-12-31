// The page the offer card leads to. The card is on prerendered pages, so it says nothing that could go stale; this
// page reads the current offer with the request, says what it is, and takes it for the visitor with a plain form.
import { fail, redirect } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';

import { take } from './discount-cookie.ts';
import { asSold, currentOffer, soldIn } from './orders/index.ts';
import type { Discount } from './orders/index.ts';
import { keptAs, reading, visitorOf } from './visitor.ts';

export interface OfferPageData {
  /** Absent when nothing is on offer. */
  offer?: Discount;
  /** Whether the visitor has it: they took it, or it applies by itself. */
  taken: boolean;
}

export async function offerPage({ setHeaders, cookies }: Pick<RequestEvent, 'setHeaders' | 'cookies'>): Promise<OfferPageData> {
  const { catalogue, buyer } = await reading((db) => visitorOf(db, cookies));
  const sold = soldIn(catalogue);
  const offer = currentOffer(catalogue.discounts, sold, buyer);
  setHeaders(keptAs(cookies));
  const shown = offer && asSold(offer, sold);
  return { ...(shown ? { offer: shown } : {}), taken: !!offer && (offer.application === 'automatic' || !!buyer.unlocked?.includes(offer.id)) };
}

/** Takes the offer the visitor was shown, and no other: when it has changed meanwhile, the page shows the new one. */
export async function offerAction({ request, cookies, url }: Pick<RequestEvent, 'request' | 'cookies' | 'url'>) {
  const id = (await request.formData()).get('offer');
  const { catalogue, buyer } = await reading((db) => visitorOf(db, cookies));
  const offer = currentOffer(catalogue.discounts, soldIn(catalogue), buyer);
  if (!offer || offer.id !== id) return fail(409, { changed: true });
  take(cookies, { offer: offer.id });
  redirect(303, url.pathname);
}
