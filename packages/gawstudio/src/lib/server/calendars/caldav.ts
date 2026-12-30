// A CalDAV client (RFC 4791 over WebDAV, RFC 4918) and the provider built on it, for the studio's iCloud
// calendars. iCloud has no push for third parties that we know of: the calendar is polled (a Cron Trigger, wired
// elsewhere), and `getctag` tells cheaply whether anything changed since the last poll.
//
// iCloud specifics, looked up on 2026-11-24:
//  - An app-specific password is what a third-party app signs in with to reach calendars stored in iCloud; the
//    Apple Account must have two-factor authentication; at most 25 are active at once; changing or resetting the
//    Apple Account password revokes them all (so a sudden 401 means: generate a new one).
//    Source: Apple Support, "Sign in to apps with your Apple Account using app-specific passwords",
//    https://support.apple.com/en-us/102654 (2026-11-24).
//  - The server is https://caldav.icloud.com (port 443), the user name is the Apple Account's e-mail address,
//    discovery is two PROPFINDs (current-user-principal, then calendar-home-set on the principal), and the home
//    set lands on a per-account partition host such as p67-caldav.icloud.com. Apple publishes no CalDAV
//    documentation of its own for this; the source is third-party:
//    https://cli.nylas.com/guides/icloud-caldav-settings (2026-11-24), in agreement with several client projects.
//  - UNVERIFIED: whether the partition host is reached through an HTTP redirect or only through absolute hrefs in
//    the answers. Both are handled: redirects are followed by hand (so that the method, the body and the
//    credentials survive), and hrefs are resolved against the URL that answered. Either way the credentials only
//    go over https to the configured host or to a host under a domain trusted by name (`icloud.com` for iCloud,
//    `CalDavAccount.trustedDomains` otherwise), never to a domain guessed from the host's name.
//  - Seen on 2026-12-30 with a real account and a Worker: discovery works, iCloud returns an ETag on PUT, in a report and
//    for a PROPFIND on a single event, and a monthly series by an ordinal weekday (`BYDAY=1MO`), which the reader here
//    does not expand, came back as its occurrences. So `<C:expand>` is honoured. Where a server refuses the report it is
//    repeated without it, and where one returns the series with its RRULE the iCalendar reader expands it (`ical.ts`).
//  - UNVERIFIED by us, measured by others (python-caldav, `caldav/compatibility_hints.py`, read on 2026-12-24,
//    https://github.com/python-caldav/caldav): iCloud refuses a UID that another calendar of the account holds, with
//    a bare 412, whether or not the PUT carries `If-None-Match: *`; and it takes `If-Match: *` backwards (412 for an
//    event that is there, a new event where there is none). So the UID differs per calendar (`uidInCalendar`), a 412
//    is never read as "it is there already" without looking, and `If-Match` carries a real ETag, never `*`.
//    `If-None-Match: *` is not reported to misbehave.
//  - Where a server gives no ETag for a single event, one that is there is replaced without a condition.
//  - UNVERIFIED: iCloud's request limits; nothing here retries.
//
// Protocol: PROPFIND/REPORT bodies and the 207 answers are RFC 4918 §9.1 and RFC 4791 §7.8; a new resource is
// PUT with `If-None-Match: *` (RFC 4791 §5.3.2), an existing one with `If-Match` and the ETag it has.

import { busyFromICalendar, formatUtc, writeCalendar } from './ical.ts';
import { assertOurs, type BusyProblem, type BusyReading, CalendarError, type CalendarProvider, type CalendarRef, type StudioEvent, type WriteResult } from './types.ts';
import { bookingOfUid, uidInCalendar } from './uid.ts';
import { child, type DavResponse, descendants, escapeXml, isWholeMultistatus, parseMultistatus } from './xml.ts';
import { DAY } from './zone.ts';

export const ICLOUD_CALDAV = 'https://caldav.icloud.com/';

/** The parent domain iCloud's partition hosts (`p67-caldav.icloud.com`) sit under: trusted with `ICLOUD_CALDAV`. */
export const ICLOUD_TRUSTED_DOMAINS: readonly string[] = ['icloud.com'];

const DAV = 'xmlns:d="DAV:"';
const CALDAV = 'xmlns:c="urn:ietf:params:xml:ns:caldav"';
const CALENDARSERVER = 'xmlns:cs="http://calendarserver.org/ns/"';
const XML = '<?xml version="1.0" encoding="utf-8"?>';
const MAX_REDIRECTS = 5;
/** How often a write is tried when the event changes under it. */
const WRITE_ROUNDS = 2;

/** One account at a CalDAV server. For iCloud the password is an app-specific password, never the account's own. */
export interface CalDavAccount {
  /** Where discovery starts; `ICLOUD_CALDAV` for iCloud. */
  serverUrl: string;
  username: string;
  password: string;
  /**
   * Parent domains whose hosts the credentials may also go to (a server that redirects to, or names, partition
   * hosts), each written out in full: nothing is guessed from the server's own name, since its last labels may
   * be a public suffix (`co.uk`). Left out: `ICLOUD_TRUSTED_DOMAINS` when `serverUrl` is iCloud's, none otherwise,
   * so the credentials go to the configured host alone.
   */
  trustedDomains?: readonly string[];
}

export interface CalDavCalendar {
  /** The collection's URL: the `id` of its `CalendarRef`. */
  url: string;
  name: string;
  /** Changes whenever anything in the calendar does (the calendarserver.org `getctag` extension), if offered. */
  ctag?: string;
  /** Whether the account may write to it, where the server lists the privileges. */
  writable?: boolean;
}

export interface CalDavDiscovery {
  principal: string;
  home: string;
  calendars: CalDavCalendar[];
}

export interface CalDavObject {
  url: string;
  etag?: string;
  /** The iCalendar text. */
  data: string;
}

/** What a calendar-query gave: the events' texts, and whatever the server named but did not deliver. */
export interface CalDavReading {
  objects: CalDavObject[];
  problems: BusyProblem[];
}

export type PutCondition = { create: true } | { ifMatch: string } | { overwrite: true };

export interface PutResult {
  /** `false`: the condition did not hold (412); nothing was written. */
  ok: boolean;
  etag?: string;
}

/** The `Authorization` value for Basic auth; the credentials may hold any Unicode (RFC 7617, UTF-8). */
export function basicAuth(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

/** The body of a PROPFIND for the named properties (`d:` DAV, `c:` CalDAV, `cs:` calendarserver.org). */
export function propfindBody(props: readonly string[]): string {
  return `${XML}<d:propfind ${DAV} ${CALDAV} ${CALENDARSERVER}><d:prop>${props.map((p) => `<${p}/>`).join('')}</d:prop></d:propfind>`;
}

/** The body of a `calendar-query` REPORT for the events that touch `[from, to)`. */
export function calendarQueryBody(from: number, to: number, expand: boolean): string {
  const range = `start="${formatUtc(from)}" end="${formatUtc(to)}"`;
  const data = expand ? `<c:calendar-data><c:expand ${range}/></c:calendar-data>` : '<c:calendar-data/>';
  return (
    `${XML}<c:calendar-query ${DAV} ${CALDAV}>` +
    `<d:prop><d:getetag/>${data}</d:prop>` +
    `<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range ${range}/></c:comp-filter></c:comp-filter></c:filter>` +
    '</c:calendar-query>'
  );
}

/** The calendars among the responses of a `Depth: 1` PROPFIND on the home set: collections that hold events. */
export function calendarsFrom(responses: readonly DavResponse[], base: string): CalDavCalendar[] {
  const calendars: CalDavCalendar[] = [];
  for (const { href, props } of responses) {
    if (!child(props.resourcetype, 'calendar')) continue;
    const components = props['supported-calendar-component-set'];
    if (components && !components.children.some((c) => c.attributes.name?.toUpperCase() === 'VEVENT')) continue;
    const privileges = props['current-user-privilege-set'];
    const granted = privileges ? descendants(privileges, 'privilege').flatMap((p) => p.children.map((c) => c.name)) : undefined;
    const ctag = props.getctag?.text.trim();
    calendars.push({
      url: new URL(href, base).href,
      name: props.displayname?.text.trim() ?? '',
      ...(ctag ? { ctag } : {}),
      ...(granted ? { writable: granted.some((p) => p === 'write' || p === 'write-content' || p === 'all') } : {}),
    });
  }
  return calendars;
}

/** The URL of an event's resource in a calendar collection. */
export function resourceUrl(calendarUrl: string, uid: string): string {
  return `${calendarUrl.endsWith('/') ? calendarUrl : `${calendarUrl}/`}${encodeURIComponent(uid)}.ics`;
}

export class CalDavClient {
  readonly #fetch: typeof fetch;
  readonly #account: CalDavAccount;
  readonly #origin: URL;
  readonly #domains: readonly string[];

  constructor(options: { fetch: typeof fetch; account: CalDavAccount }) {
    this.#fetch = options.fetch;
    this.#account = options.account;
    this.#origin = new URL(options.account.serverUrl);
    const domains = options.account.trustedDomains ?? (this.#origin.hostname === new URL(ICLOUD_CALDAV).hostname ? ICLOUD_TRUSTED_DOMAINS : []);
    this.#domains = domains.map((domain) => {
      const name = domain.trim().toLowerCase().replace(/\.$/, '');
      // A bare label (`com`) would trust a whole top-level domain: at least two labels, written out.
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) throw new RangeError(`caldav: "${domain}" is not a domain to trust`);
      return name;
    });
  }

  /** Whether the credentials may be sent there: https, and the configured host or one under a trusted domain. */
  trusts(url: string): boolean {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      return false;
    }
    if (target.protocol !== 'https:') return false;
    const host = target.hostname;
    return host === this.#origin.hostname || this.#domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  }

  /** One authenticated request, following redirects by hand; resolves to the answer and the URL that gave it. */
  async request(method: string, url: string, headers: Record<string, string> = {}, body?: string): Promise<{ response: Response; url: string }> {
    // Called without a receiver: workerd's global `fetch` throws "Illegal invocation" as a method.
    const fetch = this.#fetch;
    let target = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!this.trusts(target)) throw new CalendarError('protocol', `Refusing to send the calendar credentials to ${target}`);
      const response = await fetch(target, {
        method,
        redirect: 'manual',
        headers: { Authorization: basicAuth(this.#account.username, this.#account.password), ...headers },
        ...(body === undefined ? {} : { body }),
      });
      const location = response.headers.get('Location');
      if ([301, 302, 307, 308].includes(response.status) && location) {
        target = new URL(location, target).href;
        continue;
      }
      if (response.status === 401) throw new CalendarError('auth', 'The calendar server refused the credentials.', 401);
      return { response, url: target };
    }
    throw new CalendarError('protocol', 'Too many redirects from the calendar server.');
  }

  async #multistatus(method: 'PROPFIND' | 'REPORT', url: string, depth: '0' | '1', body: string): Promise<{ responses: DavResponse[]; url: string } | number> {
    const answer = await this.request(method, url, { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' }, body);
    if (answer.response.status !== 207) return answer.response.status;
    const text = await answer.response.text();
    // Anything else, or half of one, would read as "nothing there".
    if (!isWholeMultistatus(text)) throw new CalendarError('protocol', `${method}: the answer is not a whole multistatus`, 207);
    return { responses: parseMultistatus(text), url: answer.url };
  }

  async #propfind(url: string, depth: '0' | '1', props: readonly string[]): Promise<{ responses: DavResponse[]; url: string }> {
    const answer = await this.#multistatus('PROPFIND', url, depth, propfindBody(props));
    if (typeof answer === 'number') throw failure(answer, 'PROPFIND');
    return answer;
  }

  /** The href inside the named property of the first response that has it, resolved against the answering URL. */
  async #hrefOf(url: string, prop: string): Promise<string> {
    const { responses, url: base } = await this.#propfind(url, '0', [prop.includes(':') ? prop : `d:${prop}`]);
    const name = prop.slice(prop.indexOf(':') + 1);
    for (const response of responses) {
      const href = child(response.props[name], 'href')?.text.trim();
      if (href) return new URL(href, base).href;
    }
    throw new CalendarError('protocol', `The calendar server did not name its ${name}.`);
  }

  /** Principal → calendar home → the calendars in it. Done once per account; the calendar URLs are then kept. */
  async discover(): Promise<CalDavDiscovery> {
    const principal = await this.#hrefOf(this.#origin.href, 'current-user-principal');
    const home = await this.#hrefOf(principal, 'c:calendar-home-set');
    return { principal, home, calendars: await this.calendars(home) };
  }

  /** The calendars of a home set, each with its current `ctag`: the cheap "did anything change" of a poll. */
  async calendars(home: string): Promise<CalDavCalendar[]> {
    const props = ['d:displayname', 'd:resourcetype', 'd:current-user-privilege-set', 'c:supported-calendar-component-set', 'cs:getctag'];
    const { responses, url } = await this.#propfind(home, '1', props);
    return calendarsFrom(responses, url);
  }

  /**
   * The events that touch `[from, to)`, as iCalendar texts. What the server names without delivering it (an error
   * status, no data, a 507 for the calendar when it cut the list short) is a problem.
   */
  async query(calendarUrl: string, from: number, to: number, options: { expand?: boolean } = {}): Promise<CalDavReading> {
    const expand = options.expand ?? true;
    let answer = await this.#multistatus('REPORT', calendarUrl, '1', calendarQueryBody(from, to, expand));
    // A server that will not expand may refuse the whole report; the unexpanded data serves as well.
    if (typeof answer === 'number' && expand && answer >= 400 && answer !== 404) {
      answer = await this.#multistatus('REPORT', calendarUrl, '1', calendarQueryBody(from, to, false));
    }
    if (typeof answer === 'number') throw failure(answer, 'REPORT');
    const base = new URL(answer.url).href;
    const collection = base.endsWith('/') ? base : `${base}/`;
    const objects: CalDavObject[] = [];
    const problems: BusyProblem[] = [];
    for (const { href, status, props, refused } of answer.responses) {
      const url = new URL(href, base).href;
      const inside = url.startsWith(collection) && url !== collection;
      const failed = status !== undefined && (status < 200 || status > 299);
      // Deleted between the server's listing and its reading: an event that is gone occupies nothing, and the next
      // poll would not see it either. Only for a resource in the calendar; the calendar itself gone is no "free".
      if (status === 404 && inside) continue;
      const data = props['calendar-data']?.text ?? '';
      if (failed || data.trim() === '') {
        const code = refused['calendar-data'];
        const reason = failed ? `the server answered ${status} for it` : code === undefined ? 'no calendar-data in the answer' : `the server answered ${code} for its calendar-data`;
        problems.push({ kind: inside ? 'unreadable-event' : 'unavailable', resource: url, reason });
        continue;
      }
      const etag = props.getetag?.text.trim();
      objects.push({ url, data, ...(etag ? { etag } : {}) });
    }
    return { objects, problems };
  }

  /**
   * The version stored at a URL, or `undefined` when nothing is there. `etag` is absent where the server gives none
   * that `If-Match` can use.
   */
  async version(url: string): Promise<{ etag?: string } | undefined> {
    const answer = await this.#multistatus('PROPFIND', url, '0', propfindBody(['d:getetag']));
    if (answer === 404 || answer === 410) return undefined;
    if (typeof answer === 'number') throw failure(answer, 'PROPFIND');
    const response = answer.responses[0];
    if (!response) throw new CalendarError('protocol', 'PROPFIND: the answer names no resource', 207);
    if (response.status === 404 || response.status === 410) return undefined;
    if (response.status !== undefined && (response.status < 200 || response.status > 299)) throw failure(response.status, 'PROPFIND');
    return withEtag(response.props.getetag?.text);
  }

  /** Stores an iCalendar text at a URL, under a condition; `ok: false` when the condition did not hold. */
  async put(url: string, ics: string, condition: PutCondition): Promise<PutResult> {
    const headers: Record<string, string> = { 'Content-Type': 'text/calendar; charset=utf-8' };
    if ('create' in condition) headers['If-None-Match'] = '*';
    else if ('ifMatch' in condition) headers['If-Match'] = condition.ifMatch;
    const { response } = await this.request('PUT', url, headers, ics);
    if (response.status === 412) return { ok: false };
    if (response.status < 200 || response.status > 299) throw failure(response.status, 'PUT');
    return { ok: true, ...withEtag(response.headers.get('ETag')) };
  }

  /** Deletes a resource; `false` when it was not there. With `etag`, only that version (else a `conflict`). */
  async delete(url: string, etag?: string): Promise<boolean> {
    const { response } = await this.request('DELETE', url, etag === undefined ? {} : { 'If-Match': etag });
    if (response.status === 404 || response.status === 410) return false;
    if (response.status === 412) throw new CalendarError('conflict', 'The event changed since it was read.', 412);
    if (response.status < 200 || response.status > 299) throw failure(response.status, 'DELETE');
    return true;
  }
}

/** An ETag to keep, if it is one: a weak one (`W/"…"`) never satisfies `If-Match` (RFC 9110 §13.1.1). */
function withEtag(text: string | null | undefined): { etag?: string } {
  const etag = text?.trim() ?? '';
  return etag === '' || etag.startsWith('W/') ? {} : { etag };
}

/** Says what was asked, never the URL: it holds the account's number, and an error is logged. */
function failure(status: number, what: string): CalendarError {
  if (status === 404) return new CalendarError('not-found', `${what}: not found`, 404);
  return new CalendarError('http', `${what}: HTTP ${status}`, status);
}

/**
 * The provider over CalDAV: iCloud, or any other CalDAV server. A `CalendarRef.id` is the calendar collection's
 * URL, as `discover()` lists it. Polled; no push.
 */
export class CalDavProvider implements CalendarProvider {
  readonly name = 'caldav';
  readonly capabilities = { canWrite: true, hasPush: false } as const;
  readonly client: CalDavClient;
  readonly #now: () => number;
  readonly #zone: string | undefined;

  /** `now` stamps the events we write; `zone` overrides the studio's zone for floating and all-day entries. */
  constructor(options: { fetch: typeof fetch; account: CalDavAccount; now: () => number; zone?: string }) {
    this.client = new CalDavClient(options);
    this.#now = options.now;
    this.#zone = options.zone;
  }

  async busy(calendar: CalendarRef, from: number, to: number): Promise<BusyReading> {
    // A floating time or an all-day entry has no zone: a server may compare it with the range in UTC, or in any
    // other, and leave out an entry that reaches into the range in the studio's. No zone is a day away.
    const { objects, problems } = await this.client.query(calendar.id, from - DAY, to + DAY);
    // Every entry in a calendar of ours blocks, "free" or not; in a personal one the technician's "free" is believed.
    const reading = busyFromICalendar(objects, from, to, this.#zone, { ignoreTransparent: !calendar.ours });
    return { intervals: reading.intervals, problems: [...problems, ...reading.problems] };
  }

  #resource(calendar: CalendarRef, event: StudioEvent): { uid: string; url: string; ics: string } {
    const uid = uidInCalendar(event.bookingId, calendar.id);
    const { start, end, summary, description, location, tentative } = event;
    return { uid, url: resourceUrl(calendar.id, uid), ics: writeCalendar({ uid, start, end, summary, description, location, tentative, stamp: this.#now() }) };
  }

  /** Replaces the version that is there now; `undefined` when there is none, `ok: false` when it changed meanwhile. */
  async #replace(url: string, ics: string): Promise<PutResult | undefined> {
    const current = await this.client.version(url);
    if (!current) return undefined;
    return this.client.put(url, ics, current.etag === undefined ? { overwrite: true } : { ifMatch: current.etag });
  }

  async write(calendar: CalendarRef, event: StudioEvent): Promise<WriteResult> {
    assertOurs(calendar);
    const { uid, url, ics } = this.#resource(calendar, event);
    for (let round = 0; round < WRITE_ROUNDS; round++) {
      const created = await this.client.put(url, ics, { create: true });
      if (created.ok) return { eventId: uid, created: true, ...withEtag(created.etag) };
      // Refused: it is there already, and ours (the name is our UID), so it is brought to this content. Or nothing is
      // there, and the server refuses it for a reason of its own; or it was deleted just now, which a second round tells.
      const replaced = await this.#replace(url, ics);
      if (replaced?.ok) return { eventId: uid, created: false, ...withEtag(replaced.etag) };
    }
    throw new CalendarError('conflict', 'The calendar server refused to store the event: it keeps changing, or its UID is taken elsewhere in the account.', 412);
  }

  async update(calendar: CalendarRef, event: StudioEvent, etag?: string): Promise<WriteResult> {
    assertOurs(calendar);
    const { uid, url, ics } = this.#resource(calendar, event);
    const gone = (): CalendarError => new CalendarError('not-found', 'There is no such event to update.', 404);
    const done = (result: PutResult): WriteResult => ({ eventId: uid, created: false, ...withEtag(result.etag) });
    if (etag !== undefined) {
      const result = await this.client.put(url, ics, { ifMatch: etag });
      if (result.ok) return done(result);
      if (!(await this.client.version(url))) throw gone();
      throw new CalendarError('conflict', 'The event changed since it was read.', 412);
    }
    for (let round = 0; round < WRITE_ROUNDS; round++) {
      const result = await this.#replace(url, ics);
      if (!result) throw gone();
      if (result.ok) return done(result);
    }
    throw new CalendarError('conflict', 'The event keeps changing while it is being updated.', 412);
  }

  /** Whether a booking's event is still in the calendar: somebody may have deleted it there. */
  async has(calendar: CalendarRef, bookingId: string): Promise<boolean> {
    return (await this.client.version(resourceUrl(calendar.id, uidInCalendar(bookingId, calendar.id)))) !== undefined;
  }

  async remove(calendar: CalendarRef, bookingId: string, etag?: string): Promise<{ removed: boolean }> {
    assertOurs(calendar);
    return { removed: await this.client.delete(resourceUrl(calendar.id, uidInCalendar(bookingId, calendar.id)), etag) };
  }
}

/** The booking a CalDAV resource belongs to, by its name (`<uid>.ics`), or `undefined` for anyone else's. */
export function bookingOfResource(url: string): string | undefined {
  const name = /([^/]+)\.ics$/.exec(new URL(url).pathname)?.[1];
  return name === undefined ? undefined : bookingOfUid(decodeURIComponent(name));
}
