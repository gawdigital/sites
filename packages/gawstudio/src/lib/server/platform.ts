// The Worker's bindings. They exist only while a request is served, so nothing prerendered may ask for them.
import type { Secrets } from '@gaw/contact/endpoint.ts';

/** The database (`DB` in `wrangler.jsonc`). Throws when there is none: no page has anything to show instead of it. */
export async function database(): Promise<D1Database> {
  const { env } = await import('cloudflare:workers');
  const { DB } = env as { DB?: D1Database };
  if (!DB) throw new Error('The Worker has no D1 binding "DB".');
  return DB;
}

/** The limit on trying discount codes (`CODE_LIMITER` in `wrangler.jsonc`); `undefined` when there is none. */
export async function codeLimiter(): Promise<Pick<RateLimit, 'limit'> | undefined> {
  const { env } = await import('cloudflare:workers');
  return (env as { CODE_LIMITER?: RateLimit }).CODE_LIMITER;
}

/** What reading the studio's calendar takes: the account's two secrets, and which of its calendars is meant. */
export interface CalendarBinding {
  username: string;
  password: string;
  /** The calendar's name in the account (`STUDIO_CALENDAR`): the previews' is the test one, never the studio's own. */
  name: string;
}

/** The studio's calendar at iCloud; `undefined` until all three values are set. */
export async function calendarBinding(): Promise<CalendarBinding | undefined> {
  const { env } = await import('cloudflare:workers');
  const { ICLOUD_USER: username, ICLOUD_APP_PASSWORD: password, STUDIO_CALENDAR: name } = env as Record<string, string | undefined>;
  return username && password && name ? { username, password, name } : undefined;
}

/** The secrets the mails and the forms' verification need, as the contact form's endpoint takes them. */
export async function mailSecrets(): Promise<Secrets> {
  const { env } = await import('cloudflare:workers');
  const { TURNSTILE_SECRET_KEY, SMTP_HOST, SMTP_USER, SMTP_PASSWORD, MAIL_TO } = env as Secrets;
  return { TURNSTILE_SECRET_KEY, SMTP_HOST, SMTP_USER, SMTP_PASSWORD, MAIL_TO };
}

/** Lets the work finish even when the visitor does not wait for its answer: half of it would keep a time nobody knows of. */
export async function toTheEnd<T>(work: Promise<T>): Promise<T> {
  const { waitUntil } = await import('cloudflare:workers');
  waitUntil(work.catch(() => {}));
  return work;
}
