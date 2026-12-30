// What the site says of the studio and of itself, without the stylesheets `site.ts` pulls in: the Worker's scheduled run
// (`src/worker.ts`) needs it outside a page.

/** The canonical origin, for canonical and hreflang links once the site is launched. */
export const ORIGIN = 'https://gawstudio.cz';

/**
 * Until the launch the pages ask not to be indexed: the copy is provisional and gawstudio.cz still serves the old
 * site. Turning this on swaps the `noindex` for the canonical and hreflang links.
 */
export const LAUNCHED = false;

/** Where the studio is; the country follows in the page's language. */
export const STUDIO = {
  name: 'G.A.W.Studio',
  street: 'Šimáčkova 906/21',
  city: '170 00 Praha 7 – Holešovice',
  map: 'https://www.google.com/maps/search/?api=1&query=%C5%A0im%C3%A1%C4%8Dkova+906%2F21%2C+170+00+Praha+7',
} as const;
