// The four mails about a tour: the request to the studio, and to the visitor its confirmation, its refusal and, after the
// tour, the way to a recording. Their texts are the page's (`translations/tour`), so that they are translated together.
import { pathOf } from '@gaw/i18n/locale.ts';
import type { Locale } from '@gaw/i18n/locale.ts';
import type { Mail } from '@gaw/contact/form.ts';

import { STUDIO } from '../studio.ts';
import cs from '../translations/tour/cs.json';
import de from '../translations/tour/de.json';
import en from '../translations/tour/en.json';
import { DEFAULT_SETTINGS } from './booking/index.ts';
import type { Interval } from './booking/index.ts';
import type { Tour } from './db/index.ts';

const TEXTS = { cs, de, en };
/** The studio reads its own mail in Czech. */
const STAFF: Locale = 'cs';
type Text = keyof typeof cs;

/** One pass over the text, so that braces somebody typed into their name or message stay what they are. */
const filled = (locale: Locale, text: Text, values: Record<string, string>): string => TEXTS[locale][text].replace(/\{\{(\w+)\}\}/g, (all, name: string) => values[name] ?? all);

/** When a tour is, on the studio's clock: the day with its weekday, and from when to when. */
export function whenText({ start, end }: Interval, locale: Locale): string {
  const { timeZone } = DEFAULT_SETTINGS;
  const day = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone }).format(start);
  const time = new Intl.DateTimeFormat('cs', { hour: 'numeric', minute: '2-digit', timeZone });
  return `${day}, ${time.format(start)}–${time.format(end)}`;
}

/** To the studio. An answer to it goes to the visitor. */
export function requestMail(tour: Tour, link: string): Mail {
  const values = { when: whenText(tour, STAFF), name: tour.name, email: tour.email, message: tour.message || '–', link };
  return { subject: filled(STAFF, 'mail_request_subject', values), text: filled(STAFF, 'mail_request_text', values), replyTo: tour.email };
}

/** To the visitor, in the language they asked in; `studio` is where their answer goes. */
export function visitorMail(tour: Tour, what: 'confirmed' | 'declined' | 'after', origin: string, studio: string): Mail {
  const { locale } = tour;
  const values = {
    when: whenText(tour, locale),
    address: [STUDIO.name, STUDIO.street, STUDIO.city].join('\n'),
    map: STUDIO.map,
    link: origin + pathOf(what === 'after' ? '/recording/book' : '/recording/tour', locale),
  };
  return { to: tour.email, subject: filled(locale, `mail_${what}_subject`, values), text: filled(locale, `mail_${what}_text`, values), replyTo: studio };
}
