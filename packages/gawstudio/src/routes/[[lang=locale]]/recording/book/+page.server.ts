import { bookingPage } from '#lib/server/booking-page.ts';
import { codeAction } from '#lib/server/order-page.ts';

import type { Actions, PageServerLoad } from './$types';

// The prices are in the database and the free times in the studio's calendar, so the page is rendered on request.
export const prerender = false;

export const load: PageServerLoad = bookingPage;

export const actions: Actions = { code: codeAction };
