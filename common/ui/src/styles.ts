// The design's shared stylesheet, emitted inline and verbatim so every page renders exactly as the approved
// mockups: base rules first, then the page's own rules, then the mobile rules, then the page's tail.
import font from './assets/kumbh.ttf?url';
import noise from './assets/noise.png?url';
import additions from './styles/additions.css?raw';
import base from './styles/base.css?raw';
import contact from './styles/contact.css?raw';
import formFields from './styles/form-fields.css?raw';
import form from './styles/form.css?raw';
import gawgroup from './styles/gawgroup.css?raw';
import mobile from './styles/mobile.css?raw';
import privacy from './styles/privacy.css?raw';

import { narrowDesktop } from './fit.ts';

export const BASE_CSS = `${base.replace('%FONT%', font).replace('%NOISE%', noise)}\n${narrowDesktop()}`;
export const MOBILE_CSS = mobile;

/**
 * The font is asked for before the stylesheet is parsed, so it is in hand when the page is first laid out: found only
 * through the `@font-face` rule, it came late enough that Safari painted a reloaded page with its text still invisible.
 * A font is always fetched in CORS mode, so the preload is too, or the browser would not reuse it.
 */
export const FONT_PRELOAD = `<link rel="preload" href="${font}" as="font" type="font/ttf" crossorigin>`;

/** The font's preload, then one `<style>` element in the design's cascade order. */
export function stylesheet(head: readonly string[], tail: readonly string[]): string {
  return `${FONT_PRELOAD}<style>${BASE_CSS}${head.join('')}${MOBILE_CSS}${tail.join('')}</style>`;
}

// The forms: one spec for every site. Sizes, roundings, shadows, spacing and the indicator's behaviour are in the
// fragments below; only the colours are the site's. They come from the theme's variables (`--line`, `--chip`,
// `--card`, `--text`, `--soft`, `--dim`, `--blue`, `--pink`, `--sh1`, `--x`, `--xr`, `--xr2`, `--xg`, `--on-x`,
// `--on-blue`, `--sa`) and from the form's own tokens, which a site hands over as a few `:root` rules for both themes.

/** A fragment with the site's token rules set where the design declares them. */
const withTokens = (css: string, tokens: string) => css.replace('%TOKENS%', () => tokens.trim());

/**
 * The form card, its groups and labels, the topic pills, the verification box with the send button, the privacy
 * note and the sent state. `tokens` declares `--fb` (a bordered control's edge, 3:1 against the card and the field)
 * and `--fbg` (the verification box's fill).
 */
export const formCss = (tokens: string): string => withTokens(form, tokens);

/**
 * The fields (`.fg`): 70 px high, the label inside, the indicator dot in the chevron's column. Goes after
 * `formCss` in the cascade. `tokens` declares `--fok` and `--fbad`: the indicator while a value passes validation
 * and while it does not.
 */
export const formFieldsCss = (tokens: string): string => withTokens(formFields, tokens);

/** The contact page's two columns, the company card with its details, and the copy buttons. */
export const CONTACT_CSS = contact;

/**
 * The additions on top of the approved design, last in the cascade: the form's error line, the live Turnstile widget
 * in the verification box, the form while it is being sent, and the error page.
 */
export const ADDITIONS_CSS = additions;

/** The privacy page: the contact page's shell, its sections in the company card's rows, two cards a row on desktop. */
export const PRIVACY_CSS = privacy;

/**
 * The G.A.W.Group theme, beside the default one (G.A.W.Digital's, the tokens of `base.css`): the gold palette in both
 * appearances, and the group's own type, dividers, cards and footer over the shared layout. It goes last in a
 * page's cascade, after the shared form, contact and privacy fragments it recolours.
 */
export const GAWGROUP_CSS = gawgroup;
