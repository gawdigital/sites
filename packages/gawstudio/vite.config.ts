import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { typegen } from '@sveltekit-i18n/typegen';
import { defineConfig } from 'vite';

import { FORM_STATES } from '@gaw/contact/states.ts';
import { LOCALES, pathOf } from '@gaw/i18n/locale.ts';

// Every prerendered route of `PAGES` in `src/lib/site.ts`, which cannot be imported here: it pulls in the
// stylesheets and the font. A page added there is added here, unless it is rendered on request as the two
// order pages, the booking and the tour are (their prices and free times are not known when the site is built).
const PAGES = ['/', '/recording', '/mix', '/mastering', '/contact', '/terms', '/privacy'];
const FORMS = ['/contact'];

// Explicit entries rather than crawling: a prefixed locale and a form's result page are reachable only through the
// language switch or a redirect, and a crawler that misses one link silently drops it from the build.
const entries = LOCALES.flatMap((locale) => [
  ...PAGES.map((route) => pathOf(route, locale)),
  ...FORMS.flatMap((form) => FORM_STATES.map((state) => pathOf(`${form}/${state}`, locale))),
]) as `/${string}`[];

export default defineConfig({
  plugins: [
    sveltekit({ adapter: adapter({ config: 'wrangler.adapter.jsonc', platformProxy: { configPath: 'wrangler.jsonc' } }), prerender: { entries } }),
    // Writes `src/i18n-schema.d.ts` from the config's own loaders, on `vite build` and while `vite dev` runs.
    typegen({ config: 'src/lib/translations/index.ts', extractParams: { from: 'sveltekit-i18n' } }),
    // `dev:https` serves over HTTPS with a self-signed certificate (the browser asks once), for a phone on the network.
    ...(process.env.HTTPS ? [basicSsl()] : []),
  ],
  // `vite dev` would bundle these into copies of their own, and the server would not know an `error()`, `redirect()`
  // or `fail()` made by a copy: a refused `/admin` would be a 500.
  environments: { ssr: { optimizeDeps: { exclude: ['@sveltejs/kit', 'sveltekit-i18n'] } } },
});
