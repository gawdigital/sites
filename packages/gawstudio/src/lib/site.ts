// What the site is made of: its pages, its navigation, the studio's address, and the stylesheet every page ships
// inline: the shared one of the G.A.W. sites (`@gaw/ui`: frame, header, footer, phone menu, sizes) with the studio's
// colours, columns and picture cards over it, and the form spec where there is a form.
import { ADDITIONS_CSS, formCss, formFieldsCss, stylesheet } from '@gaw/ui/styles.ts';

import { ADMIN } from './admin.ts';
import type { LegalPage } from './legal.ts';
import admin from './styles/admin.css?raw';
import form from './styles/form.css?raw';
import css from './styles/site.css?raw';

/** The canonical origin, for canonical and hreflang links once the site is launched. */
export const ORIGIN = 'https://gawstudio.cz';

/**
 * Until the launch the pages ask not to be indexed: the copy is provisional and gawstudio.cz still serves the old
 * site. Turning this on swaps the `noindex` for the canonical and hreflang links.
 */
export const LAUNCHED = false;

/**
 * The day the terms and the privacy policy are in force from, as `2027-01-31`: they say it at their top. Without one they
 * say that they are drafts, which is so until a lawyer has checked them. The launch needs the day.
 */
export const LEGAL_FROM: string | undefined = undefined;

/**
 * The studio's e-mail address and phone number, which the law wants a consumer to have before a distance contract. The
 * legal pages alone show them; everywhere else the contact form is the way to write to us.
 */
export const REACH = { mail: 'info@gawstudio.cz', phone: '+420 605 161 330' };

export type Service = 'recording' | 'mix' | 'mastering';

/** A service's second page: recording is booked, the online services are ordered. */
export type ActionPage = `${Service}_action`;

export type PageName = 'home' | Service | ActionPage | 'contact' | 'offer' | LegalPage | 'admin' | 'error';

export type NavId = Exclude<PageName, ActionPage | 'offer' | LegalPage | 'admin' | 'error'>;

export const PAGES: Record<PageName, { route: string; nav?: NavId }> = {
  home: { route: '/', nav: 'home' },
  recording: { route: '/recording', nav: 'recording' },
  mix: { route: '/mix', nav: 'mix' },
  mastering: { route: '/mastering', nav: 'mastering' },
  recording_action: { route: '/recording/book', nav: 'recording' },
  mix_action: { route: '/mix/order', nav: 'mix' },
  mastering_action: { route: '/mastering/order', nav: 'mastering' },
  contact: { route: '/contact', nav: 'contact' },
  offer: { route: '/offer' },
  terms: { route: '/terms' },
  privacy: { route: '/privacy' },
  admin: { route: ADMIN },
  error: { route: '/' },
};

/** The main navigation, in the design's order. */
export const NAV: readonly NavId[] = ['home', 'recording', 'mix', 'mastering', 'contact'];

/** The footer's links. */
export const FOOT: readonly LegalPage[] = ['terms', 'privacy'];

/** Where the studio is; the country follows in the page's language. */
export const STUDIO = {
  name: 'G.A.W.Studio',
  street: 'Šimáčkova 906/21',
  city: '170 00 Praha 7 – Holešovice',
  map: 'https://www.google.com/maps/search/?api=1&query=%C5%A0im%C3%A1%C4%8Dkova+906%2F21%2C+170+00+Praha+7',
} as const;

/**
 * Without JavaScript the overlay cannot open, so a phone keeps the menu's links on the page, under the badge; and the
 * sound sample's player gives way to the browser's own (`Player.svelte`).
 */
const NOSCRIPT =
  '.audio{display:none}@media (max-width:768px){.mnav{display:none}.menu{display:flex;position:static;height:auto;flex-wrap:wrap;gap:14px 22px;padding-top:150px;font-size:14px}.menu .icons{display:none}main{padding-top:28px}}';

export const STYLES = `${stylesheet([], [css])}<noscript><style>${NOSCRIPT}</style></noscript>`;

/** The form pages' rules, after the page's own: the shared form spec, then this site's colours and its own additions. */
export const FORM_STYLES = `<style>${formCss('')}${formFieldsCss('')}${ADDITIONS_CSS}${form}</style>`;

/** The admin's own rules, after the form's. */
export const ADMIN_STYLES = `<style>${admin}</style>`;

export { accent } from './claim.ts';
