import { askForTour, tourPage } from '#lib/server/tour-page.ts';

import type { Actions, PageServerLoad } from './$types';

// The free times are in the studio's calendar, so the page is rendered on request.
export const prerender = false;

export const load: PageServerLoad = tourPage;

export const actions: Actions = { default: askForTour };
