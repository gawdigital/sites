import { codeAction, orderPage } from '#lib/server/order-page.ts';

import type { Actions, PageServerLoad } from './$types';

// The engineers and their prices are in the database, so the page is rendered on request.
export const prerender = false;

export const load: PageServerLoad = orderPage('mastering');

export const actions: Actions = { code: codeAction };
