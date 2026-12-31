import { ACCESS_AUD, ACCESS_TEAM_DOMAIN } from '$app/env/private';

import { discountsPage } from '#lib/server/admin/discounts.ts';
import { database } from '#lib/server/platform.ts';

import type { Actions, PageServerLoad } from './$types';

export const prerender = false;

const admin = discountsPage({
  access: () => ({ teamDomain: ACCESS_TEAM_DOMAIN, audience: ACCESS_AUD }),
  database,
  fetch: (url, init) => fetch(url, init),
  now: Date.now,
});

export const load: PageServerLoad = admin.load;
export const actions: Actions = admin.actions;
