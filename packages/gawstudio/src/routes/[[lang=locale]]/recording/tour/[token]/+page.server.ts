import { decision, decisionPage } from '#lib/server/tour-page.ts';

import type { Actions, PageServerLoad } from './$types';

export const prerender = false;

export const load: PageServerLoad = decisionPage;

export const actions: Actions = { confirm: decision('confirmed'), decline: decision('declined') };
