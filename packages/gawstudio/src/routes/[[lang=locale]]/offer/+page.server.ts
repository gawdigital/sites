import { offerAction, offerPage } from '#lib/server/offer-page.ts';

import type { Actions, PageServerLoad } from './$types';

// The offer is in the database and changes by itself with the time, so the page is rendered on request.
export const prerender = false;

export const load: PageServerLoad = offerPage;

export const actions: Actions = { default: offerAction };
