import type { Config } from 'sveltekit-i18n';
import { defineI18n } from 'sveltekit-i18n/kit';

import { LOCALES, localeOf } from '@gaw/i18n/locale.ts';

import { ADMIN, CALENDARS, DISCOUNTS, isAdmin, RECORDING } from '../admin.ts';
import cs from './cs.json';
import de from './de.json';
import en from './en.json';

/**
 * One namespace per page, loaded only where that page renders; a service's booking or order page shares its. The routes match the whole pathname, locale prefix
 * included.
 */
const page = (path: string) => new RegExp(`^(?:/(?:de|cs))?${path}$`);

export const NAMESPACES = [
  { namespace: 'home', routes: [page('/?')] },
  { namespace: 'recording', routes: [page('/recording(?:/book)?')] },
  { namespace: 'tour', routes: [page('/recording/tour(?:/[A-Za-z0-9_-]+)?')] },
  { namespace: 'mix', routes: [page('/mix(?:/order)?')] },
  { namespace: 'mastering', routes: [page('/mastering(?:/order)?')] },
  { namespace: 'contact', routes: [page('/contact(?:/[a-z]+)?')] },
  { namespace: 'offer', routes: [page('/offer')] },
  { namespace: 'terms', routes: [page('/terms')] },
  { namespace: 'privacy', routes: [page('/privacy')] },
  { namespace: 'admin', routes: [ADMIN, RECORDING, CALENDARS, DISCOUNTS] },
  { namespace: 'discounts', routes: [DISCOUNTS] },
];

/** The shared strings (`common`, `chrome`, `error`) are base translations: every page has them. */
export const BASE = { en, de, cs } as const;

export const config = {
  translations: BASE,
  loaders: NAMESPACES.map(({ namespace, routes }) => ({
    locale: LOCALES,
    namespace,
    routes,
    loader: async ({ locale, namespace }) => (await import(`./${namespace}/${locale}.json`)).default,
  })),
} as const satisfies Config;

/**
 * The locale comes off the path, never off `Accept-Language`: an unprefixed path is English. The admin alone, which
 * has one address and no switch, is in the first of the browser's languages the site has, English without one.
 */
export const { handle, load, use, get } = defineI18n(config, {
  preferredLocale: (event) => (isAdmin(event.url.pathname) ? undefined : localeOf(event.url.pathname)),
});
