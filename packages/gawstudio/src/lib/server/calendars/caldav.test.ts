import { describe, expect, test } from 'bun:test';

import { basicAuth, bookingOfResource, CalDavClient, CalDavProvider, calendarQueryBody, calendarsFrom, ICLOUD_CALDAV, propfindBody, resourceUrl } from './caldav.ts';
import { detectConflicts } from './conflicts.ts';
import { type Reply, scripted, strict } from './testing.ts';
import { CalendarError, type CalendarRef, type StudioEvent } from './types.ts';
import { isOurUid, uidInCalendar } from './uid.ts';
import { descendants, parseMultistatus, parseXml } from './xml.ts';

// The fixtures' partition hosts sit under `example.com`, as iCloud's sit under `icloud.com`: trusted by name.
const account = { serverUrl: 'https://caldav.example.com/', username: 'name@example.com', password: 'abcd-efgh-ijkl-mnop', trustedDomains: ['example.com'] };
const AUTH = `Basic ${btoa('name@example.com:abcd-efgh-ijkl-mnop')}`;
const utc = (y: number, mo: number, d: number, h = 0): number => Date.UTC(y, mo - 1, d, h);
const multistatus = (body: string) => ({ status: 207, headers: { 'Content-Type': 'text/xml; charset=utf-8' }, body });

// Recorded-style answers, written by hand in the three shapes servers use: an upper-case `D:` prefix, a default
// namespace, and lower-case prefixes with absolute hrefs on another host.
const PRINCIPAL = `<?xml version="1.0" encoding="UTF-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/</D:href>
    <D:propstat>
      <D:prop><D:current-user-principal><D:href>/1234567/principal/</D:href></D:current-user-principal></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;

const HOME = `<?xml version='1.0' encoding='UTF-8'?>
<multistatus xmlns='DAV:'>
  <response>
    <href>/1234567/principal/</href>
    <propstat>
      <prop>
        <calendar-home-set xmlns='urn:ietf:params:xml:ns:caldav'>
          <href xmlns='DAV:'>https://p67-caldav.example.com:443/1234567/calendars/</href>
        </calendar-home-set>
      </prop>
      <status>HTTP/1.1 200 OK</status>
    </propstat>
  </response>
</multistatus>`;

const CALENDARS = `<?xml version="1.0" encoding="UTF-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">
  <d:response>
    <d:href>/1234567/calendars/</d:href>
    <d:propstat>
      <d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/1234567/calendars/studio/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>Studio &amp; rehearsals</d:displayname>
        <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
        <cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set>
        <cs:getctag>HwoQEgwAAAh4</cs:getctag>
        <d:current-user-privilege-set>
          <d:privilege><d:read/></d:privilege>
          <d:privilege><d:write/></d:privilege>
        </d:current-user-privilege-set>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/1234567/calendars/holidays/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>Holidays</d:displayname>
        <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
        <cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set>
        <d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop><cs:getctag/></d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/1234567/calendars/tasks/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>Reminders</d:displayname>
        <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
        <cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/1234567/calendars/inbox/</d:href>
    <d:propstat>
      <d:prop><d:resourcetype><d:collection/><cal:schedule-inbox/></d:resourcetype></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

const STUDIO = 'https://p67-caldav.example.com/1234567/calendars/studio/';

const REHEARSAL = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:rehearsal-1', 'SUMMARY:Rehearsal <loud> & long', 'DTSTART;TZID=Europe/Prague:20261103T180000', 'DTEND;TZID=Europe/Prague:20261103T210000', 'RRULE:FREQ=WEEKLY', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
const SESSION = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:gawstudio-booking-b1', 'DTSTART:20261124T090000Z', 'DTEND:20261124T130000Z', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');

// One answer with the data in CDATA under `C:`, one with it entity-escaped under other prefixes.
const REPORT = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <response>
    <href>/1234567/calendars/studio/rehearsal-1.ics</href>
    <propstat>
      <prop>
        <getetag>"mk5z3x0a"</getetag>
        <C:calendar-data><![CDATA[${REHEARSAL}]]></C:calendar-data>
      </prop>
      <status>HTTP/1.1 200 OK</status>
    </propstat>
  </response>
  <response>
    <href>/1234567/calendars/studio/gawstudio-booking-b1.ics</href>
    <propstat>
      <prop>
        <getetag>&quot;mk5z3x0b&quot;</getetag>
        <C:calendar-data>${SESSION.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</C:calendar-data>
      </prop>
      <status>HTTP/1.1 200 OK</status>
    </propstat>
  </response>
  <response>
    <href>/1234567/calendars/studio/broken.ics</href>
    <propstat>
      <prop><C:calendar-data/></prop>
      <status>HTTP/1.1 404 Not Found</status>
    </propstat>
  </response>
</multistatus>`;

const REPORT_ESCAPED = `<A:multistatus xmlns:A="DAV:" xmlns:B="urn:ietf:params:xml:ns:caldav"><A:response><A:href>rehearsal-1.ics</A:href><A:propstat><A:prop><A:getetag>"e1"</A:getetag><B:calendar-data>${REHEARSAL.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</B:calendar-data></A:prop><A:status>HTTP/1.1 200 OK</A:status></A:propstat></A:response></A:multistatus>`;

async function errorOf(action: Promise<unknown>): Promise<CalendarError | undefined> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CalendarError) return error;
    throw error;
  }
  return undefined;
}

describe('request building', () => {
  test('Basic auth carries the app-specific password, UTF-8 safe', () => {
    expect(basicAuth('name@example.com', 'abcd-efgh-ijkl-mnop')).toBe(AUTH);
    // RFC 7617 §2.1: "test" with the password "123£".
    expect(basicAuth('test', '123£')).toBe('Basic dGVzdDoxMjPCow==');
  });

  test('a PROPFIND body is well-formed and names the properties', () => {
    const root = parseXml(propfindBody(['d:displayname', 'c:calendar-home-set', 'cs:getctag']));
    expect(descendants(root, 'prop')[0]?.children.map((c) => c.name)).toEqual(['displayname', 'calendar-home-set', 'getctag']);
  });

  test('a calendar-query asks for VEVENTs in the time range, expanded or not', () => {
    const from = utc(2026, 11, 23, 23);
    const to = utc(2026, 11, 30, 23);
    const expanded = parseXml(calendarQueryBody(from, to, true));
    expect(descendants(expanded, 'comp-filter').map((c) => c.attributes.name)).toEqual(['VCALENDAR', 'VEVENT']);
    expect(descendants(expanded, 'time-range')[0]?.attributes).toEqual({ start: '20261123T230000Z', end: '20261130T230000Z' });
    expect(descendants(expanded, 'expand')[0]?.attributes).toEqual({ start: '20261123T230000Z', end: '20261130T230000Z' });
    expect(descendants(expanded, 'prop')[0]?.children.map((c) => c.name)).toEqual(['getetag', 'calendar-data']);
    expect(calendarQueryBody(from, to, false)).not.toContain('expand');
    expect(calendarQueryBody(from, to, true)).toContain('xmlns:c="urn:ietf:params:xml:ns:caldav"');
  });

  test('an event’s resource is named after its UID', () => {
    expect(resourceUrl(STUDIO, 'gawstudio-booking-b1')).toBe(`${STUDIO}gawstudio-booking-b1.ics`);
    expect(resourceUrl(STUDIO.slice(0, -1), 'gawstudio-booking-b1')).toBe(`${STUDIO}gawstudio-booking-b1.ics`);
    expect(bookingOfResource(`${STUDIO}gawstudio-booking-b1.ics`)).toBe('b1');
    expect(bookingOfResource(`${STUDIO}rehearsal-1.ics`)).toBeUndefined();
  });
});

describe('discovery', () => {
  test('principal, then calendar home, then the calendars: three PROPFINDs', async () => {
    const { fetch, requests } = scripted([multistatus(PRINCIPAL), multistatus(HOME), multistatus(CALENDARS)]);
    const found = await new CalDavClient({ fetch, account }).discover();

    expect(found.principal).toBe('https://caldav.example.com/1234567/principal/');
    expect(found.home).toBe('https://p67-caldav.example.com/1234567/calendars/');
    expect(found.calendars).toEqual([
      { url: STUDIO, name: 'Studio & rehearsals', ctag: 'HwoQEgwAAAh4', writable: true },
      { url: 'https://p67-caldav.example.com/1234567/calendars/holidays/', name: 'Holidays', writable: false },
    ]);

    expect(requests.map((r) => `${r.method} ${r.url} depth=${r.headers.depth}`)).toEqual([
      'PROPFIND https://caldav.example.com/ depth=0',
      'PROPFIND https://caldav.example.com/1234567/principal/ depth=0',
      'PROPFIND https://p67-caldav.example.com/1234567/calendars/ depth=1',
    ]);
    for (const request of requests) {
      expect(request.headers.authorization).toBe(AUTH);
      expect(request.headers['content-type']).toBe('application/xml; charset=utf-8');
      expect(request.redirect).toBe('manual');
    }
    expect(requests[0]?.body).toContain('<d:current-user-principal/>');
    expect(requests[1]?.body).toContain('<c:calendar-home-set/>');
    expect(requests[2]?.body).toContain('<cs:getctag/>');
  });

  test('a redirect to the partition host is followed with the same method, body and credentials', async () => {
    const { fetch, requests } = scripted([
      { status: 301, headers: { Location: 'https://p67-caldav.example.com/' } },
      multistatus(PRINCIPAL),
      { status: 307, headers: { Location: '/1234567/principal2/' } },
      multistatus(HOME),
      multistatus(CALENDARS),
    ]);
    const found = await new CalDavClient({ fetch, account }).discover();
    expect(found.principal).toBe('https://p67-caldav.example.com/1234567/principal/');
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'PROPFIND https://caldav.example.com/',
      'PROPFIND https://p67-caldav.example.com/',
      'PROPFIND https://p67-caldav.example.com/1234567/principal/',
      'PROPFIND https://p67-caldav.example.com/1234567/principal2/',
      'PROPFIND https://p67-caldav.example.com/1234567/calendars/',
    ]);
    expect(requests[1]?.body).toBe(requests[0]?.body);
    expect(requests[1]?.headers.authorization).toBe(AUTH);
  });

  test('the credentials never leave the server’s domain, nor https', async () => {
    const elsewhere = scripted([{ status: 302, headers: { Location: 'https://caldav.example.org/' } }]);
    expect((await errorOf(new CalDavClient({ fetch: elsewhere.fetch, account }).discover()))?.kind).toBe('protocol');
    expect(elsewhere.requests).toHaveLength(1);

    const client = new CalDavClient({ fetch: scripted([]).fetch, account });
    expect(client.trusts('https://p12-caldav.example.com/x')).toBe(true);
    expect(client.trusts('http://caldav.example.com/')).toBe(false);
    expect(client.trusts('https://example.com.evil.test/')).toBe(false);
    expect(client.trusts('https://notexample.com/')).toBe(false);
    expect((await errorOf(client.query('https://calendar.evil.test/c/', 0, 1)))?.kind).toBe('protocol');
  });

  test('no domain is guessed from the server’s name: under a public suffix, the credentials stay on its host', async () => {
    const { trustedDomains: _, ...plain } = account;
    const uk = { ...plain, serverUrl: 'https://dav.example.co.uk/' };
    const redirected = scripted([{ status: 302, headers: { Location: 'https://attacker.co.uk/' } }]);
    expect((await errorOf(new CalDavClient({ fetch: redirected.fetch, account: uk }).discover()))?.kind).toBe('protocol');
    expect(redirected.requests.map((r) => r.url)).toEqual(['https://dav.example.co.uk/']);

    const client = new CalDavClient({ fetch: scripted([]).fetch, account: uk });
    expect(client.trusts('https://dav.example.co.uk/x')).toBe(true);
    expect(client.trusts('https://attacker.co.uk/')).toBe(false);
    expect(client.trusts('https://p1.example.co.uk/')).toBe(false);
    // Named, a parent domain is trusted; a bare label never is.
    expect(new CalDavClient({ fetch: scripted([]).fetch, account: { ...uk, trustedDomains: ['Example.co.uk'] } }).trusts('https://p1.example.co.uk/')).toBe(true);
    expect(() => new CalDavClient({ fetch: scripted([]).fetch, account: { ...uk, trustedDomains: ['uk'] } })).toThrow(RangeError);
  });

  test('the iCloud preset trusts iCloud’s partition hosts, and nothing else', () => {
    const client = new CalDavClient({ fetch: scripted([]).fetch, account: { serverUrl: ICLOUD_CALDAV, username: 'name@example.com', password: 'abcd-efgh-ijkl-mnop' } });
    expect(client.trusts('https://p67-caldav.icloud.com/1234567/calendars/')).toBe(true);
    expect(client.trusts('https://caldav.icloud.com.evil.test/')).toBe(false);
    expect(client.trusts('https://evilicloud.com/')).toBe(false);
  });

  test('the injected fetch is called without a receiver, as workerd demands', async () => {
    const { fetch, requests } = scripted([multistatus(PRINCIPAL), multistatus(HOME), multistatus(CALENDARS)]);
    await new CalDavClient({ fetch: strict(fetch), account }).discover();
    expect(requests).toHaveLength(3);
  });

  test('a redirect loop ends', async () => {
    const { fetch, requests } = scripted(Array.from({ length: 10 }, () => ({ status: 302, headers: { Location: 'https://caldav.example.com/' } })));
    expect((await errorOf(new CalDavClient({ fetch, account }).discover()))?.kind).toBe('protocol');
    expect(requests).toHaveLength(6);
  });

  test('refused credentials are an auth error: the app-specific password was revoked', async () => {
    const { fetch } = scripted([{ status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"' } }]);
    const error = await errorOf(new CalDavClient({ fetch, account }).discover());
    expect(error?.kind).toBe('auth');
    expect(error?.status).toBe(401);
  });

  test('an answer that names no principal is a protocol error', async () => {
    const { fetch } = scripted([multistatus('<multistatus xmlns="DAV:"/>')]);
    expect((await errorOf(new CalDavClient({ fetch, account }).discover()))?.kind).toBe('protocol');
  });

  test('calendars are the collections that hold events', () => {
    const calendars = calendarsFrom(parseMultistatus(CALENDARS), 'https://p67-caldav.example.com/1234567/calendars/');
    expect(calendars.map((c) => c.name)).toEqual(['Studio & rehearsals', 'Holidays']);
  });
});

describe('the calendar-query REPORT', () => {
  test('returns each event’s text and etag, whether in CDATA or escaped', async () => {
    const { fetch, requests } = scripted([multistatus(REPORT)]);
    const { objects } = await new CalDavClient({ fetch, account }).query(STUDIO, utc(2026, 11, 23), utc(2026, 11, 30));
    expect(objects).toEqual([
      { url: `${STUDIO}rehearsal-1.ics`, etag: '"mk5z3x0a"', data: REHEARSAL },
      { url: `${STUDIO}gawstudio-booking-b1.ics`, etag: '"mk5z3x0b"', data: SESSION },
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('REPORT');
    expect(requests[0]?.url).toBe(STUDIO);
    expect(requests[0]?.headers.depth).toBe('1');
    expect(requests[0]?.body).toBe(calendarQueryBody(utc(2026, 11, 23), utc(2026, 11, 30), true));
  });

  test('other prefixes, a relative href, fully escaped data', async () => {
    const { fetch } = scripted([multistatus(REPORT_ESCAPED)]);
    const { objects } = await new CalDavClient({ fetch, account }).query(STUDIO, 0, 1);
    expect(objects).toEqual([{ url: `${STUDIO}rehearsal-1.ics`, etag: '"e1"', data: REHEARSAL }]);
  });

  test('a server that refuses to expand is asked again without', async () => {
    const { fetch, requests } = scripted([{ status: 403 }, multistatus(REPORT)]);
    const { objects } = await new CalDavClient({ fetch, account }).query(STUDIO, 0, 1);
    expect(objects).toHaveLength(2);
    expect(requests[0]?.body).toContain('expand');
    expect(requests[1]?.body).not.toContain('expand');
  });

  const answer = (...responses: string[]) => multistatus(`<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${responses.join('')}</multistatus>`);
  const query = (reply: ReturnType<typeof multistatus>) => new CalDavClient({ fetch: scripted([reply]).fetch, account }).query(STUDIO, 0, 1);
  const PATH = '/1234567/calendars/studio/';
  const whole = `<response><href>${PATH}s.ics</href><propstat><prop><C:calendar-data>${SESSION}</C:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>`;

  test('a 207 that is not a multistatus, or is cut off, is an error, never an empty calendar', async () => {
    for (const body of ['<html>oops</html>', '', 'Service busy', `<multistatus xmlns="DAV:">${whole}`, `<multistatus xmlns="DAV:">${whole}<respo`]) {
      expect((await errorOf(query(multistatus(body))))?.kind).toBe('protocol');
    }
    expect(await query(multistatus('<multistatus xmlns="DAV:"/>'))).toEqual({ objects: [], problems: [] });
  });

  test('a resource that came without its data is a problem that names it, beside what was read', async () => {
    const reading = await query(
      answer(
        whole,
        `<response><href>${PATH}status.ics</href><status>HTTP/1.1 403 Forbidden</status></response>`,
        `<response><href>${PATH}propstat.ics</href><propstat><prop><getetag>"1"</getetag></prop><status>HTTP/1.1 200 OK</status></propstat><propstat><prop><C:calendar-data/></prop><status>HTTP/1.1 500 Internal Server Error</status></propstat></response>`,
        `<response><href>${PATH}missing.ics</href><propstat><prop><getetag>"1"</getetag></prop><status>HTTP/1.1 200 OK</status></propstat></response>`,
        `<response><href>${PATH}empty.ics</href><propstat><prop><C:calendar-data> </C:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>`,
      ),
    );
    expect(reading.objects.map((o) => o.url)).toEqual([`${STUDIO}s.ics`]);
    expect(reading.problems).toEqual([
      { kind: 'unreadable-event', resource: `${STUDIO}status.ics`, reason: 'the server answered 403 for it' },
      { kind: 'unreadable-event', resource: `${STUDIO}propstat.ics`, reason: 'the server answered 500 for its calendar-data' },
      { kind: 'unreadable-event', resource: `${STUDIO}missing.ics`, reason: 'no calendar-data in the answer' },
      { kind: 'unreadable-event', resource: `${STUDIO}empty.ics`, reason: 'no calendar-data in the answer' },
    ]);
  });

  test('a truncated answer (507 for the calendar itself) is a problem beside what was read', async () => {
    const reading = await query(answer(whole, `<response><href>${PATH}</href><status>HTTP/1.1 507 Insufficient Storage</status></response>`));
    expect(reading.objects).toHaveLength(1);
    expect(reading.problems).toEqual([{ kind: 'unavailable', resource: STUDIO, reason: 'the server answered 507 for it' }]);
  });

  test('a resource deleted since it was listed (404 for the whole of it) is free; the calendar itself is not', async () => {
    const gone = (path: string): string => `<response><href>${path}</href><status>HTTP/1.1 404 Not Found</status></response>`;
    expect(await query(answer(gone(`${PATH}gone.ics`)))).toEqual({ objects: [], problems: [] });
    expect((await query(answer(gone(PATH)))).problems).toEqual([{ kind: 'unavailable', resource: STUDIO, reason: 'the server answered 404 for it' }]);
  });

  test('a calendar that is gone is not found', async () => {
    const { fetch, requests } = scripted([{ status: 404 }]);
    expect((await errorOf(new CalDavClient({ fetch, account }).query(STUDIO, 0, 1)))?.kind).toBe('not-found');
    expect(requests).toHaveLength(1);
    const failing = scripted([{ status: 500 }, { status: 500 }]);
    const error = await errorOf(new CalDavClient({ fetch: failing.fetch, account }).query(STUDIO, 0, 1));
    expect([error?.kind, error?.status]).toEqual(['http', 500]);
  });
});

describe('the provider', () => {
  const studio: CalendarRef = { id: STUDIO, ours: true };
  const personal: CalendarRef = { id: 'https://p67-caldav.example.com/1234567/calendars/home/', ours: false };
  const now = (): number => utc(2026, 11, 20, 8);
  const session: StudioEvent = { bookingId: 'b1', start: utc(2026, 11, 24, 9), end: utc(2026, 11, 24, 13), summary: 'Recording, 4 h' };
  const UID = uidInCalendar('b1', STUDIO);
  const RESOURCE = `${STUDIO}${UID}.ics`;
  /** The answer to "which version is there?" for an event that is: its ETag, or that it has none. */
  const version = (etag?: string) =>
    multistatus(`<multistatus xmlns="DAV:"><response><href>${new URL(RESOURCE).pathname}</href><propstat><prop><getetag>${etag ?? ''}</getetag></prop><status>HTTP/1.1 ${etag ? '200 OK' : '404 Not Found'}</status></propstat></response></multistatus>`);

  test('says what it can do', () => {
    expect(new CalDavProvider({ fetch: scripted([]).fetch, account, now }).capabilities).toEqual({ canWrite: true, hasPush: false });
  });

  test('busy expands what the server did not, and keeps the UIDs', async () => {
    const { fetch } = scripted([multistatus(REPORT)]);
    const reading = await new CalDavProvider({ fetch, account, now }).busy(studio, utc(2026, 11, 23), utc(2026, 11, 30));
    expect(reading).toEqual({
      intervals: [
        { start: utc(2026, 11, 24, 9), end: utc(2026, 11, 24, 13), allDay: false, eventId: 'gawstudio-booking-b1' },
        { start: utc(2026, 11, 24, 17), end: utc(2026, 11, 24, 20), allDay: false, eventId: 'rehearsal-1' },
      ],
      problems: [{ kind: 'unreadable-event', resource: `${STUDIO}broken.ics`, reason: 'the server answered 404 for its calendar-data' }],
    });
  });

  test('a "free" (transparent) entry blocks a calendar of ours, and not a personal one', async () => {
    const free = multistatus(REPORT_ESCAPED.replace('RRULE:', 'TRANSP:TRANSPARENT\r\nRRULE:'));
    const { fetch } = scripted([free, free]);
    const provider = new CalDavProvider({ fetch, account, now });
    expect((await provider.busy(studio, utc(2026, 11, 23), utc(2026, 11, 30))).intervals.map((i) => i.eventId)).toEqual(['rehearsal-1']);
    expect(await provider.busy(personal, utc(2026, 11, 23), utc(2026, 11, 30))).toEqual({ intervals: [], problems: [] });
  });

  test('an event cut off inside its resource is a problem that names both', async () => {
    const { fetch } = scripted([multistatus(REPORT_ESCAPED.replace(/END:VEVENT\s+END:VCALENDAR\s+/, ''))]);
    expect(await new CalDavProvider({ fetch, account, now }).busy(studio, utc(2026, 11, 23), utc(2026, 11, 30))).toEqual({
      intervals: [],
      problems: [{ kind: 'unreadable-event', eventId: 'rehearsal-1', resource: `${STUDIO}rehearsal-1.ics`, reason: 'cut off: no END:VEVENT' }],
    });
  });

  test('write creates with If-None-Match: *', async () => {
    const { fetch, requests } = scripted([{ status: 201, headers: { ETag: '"v1"' } }]);
    const result = await new CalDavProvider({ fetch, account, now }).write(studio, session);
    expect(result).toEqual({ eventId: UID, created: true, etag: '"v1"' });
    expect(requests).toHaveLength(1);
    const put = requests[0];
    expect([put?.method, put?.url]).toEqual(['PUT', RESOURCE]);
    expect(put?.headers['if-none-match']).toBe('*');
    expect(put?.headers['if-match']).toBeUndefined();
    expect(put?.headers['content-type']).toBe('text/calendar; charset=utf-8');
    expect(put?.headers.authorization).toBe(AUTH);
    expect(put?.body).toContain(`UID:${UID}\r\n`);
    expect(put?.body).toContain('DTSTAMP:20261120T080000Z\r\n');
    expect(put?.body).toContain('DTSTART;TZID=Europe/Prague:20261124T100000\r\nDTEND;TZID=Europe/Prague:20261124T140000\r\n');
    expect(put?.body).toContain('SUMMARY:Recording\\, 4 h\r\n');
  });

  test('writing a booking that is already there replaces the version that is there', async () => {
    const { fetch, requests } = scripted([{ status: 412 }, version('"v1"'), { status: 204 }]);
    const result = await new CalDavProvider({ fetch, account, now }).write(studio, session);
    expect(result).toEqual({ eventId: UID, created: false });
    expect<unknown>(requests.map((r) => [r.method, r.url, r.headers['if-none-match'], r.headers['if-match']])).toEqual([
      ['PUT', RESOURCE, '*', undefined],
      ['PROPFIND', RESOURCE, undefined, undefined],
      ['PUT', RESOURCE, undefined, '"v1"'],
    ]);
    expect(requests[1]?.headers.depth).toBe('0');
    expect(requests[2]?.body).toBe(requests[0]?.body);
  });

  test('an event without a usable ETag is replaced without a condition', async () => {
    for (const etag of [undefined, 'W/"v1"']) {
      const { fetch, requests } = scripted([{ status: 412 }, version(etag), { status: 204 }]);
      expect(await new CalDavProvider({ fetch, account, now }).write(studio, session)).toEqual({ eventId: UID, created: false });
      expect<unknown>([requests[2]?.method, requests[2]?.headers['if-match'], requests[2]?.headers['if-none-match']]).toEqual(['PUT', undefined, undefined]);
    }
  });

  test('a write that is refused with nothing stored is an error, never a success', async () => {
    const { fetch, requests } = scripted([{ status: 412 }, { status: 404 }, { status: 412 }, { status: 404 }]);
    const error = await errorOf(new CalDavProvider({ fetch, account, now }).write(studio, session));
    expect([error?.kind, error?.status]).toEqual(['conflict', 412]);
    expect(requests).toHaveLength(4);
  });

  test('a write that races another change is tried once more, then a conflict', async () => {
    const once = scripted([{ status: 412 }, version('"v1"'), { status: 412 }, { status: 412 }, version('"v2"'), { status: 204 }]);
    expect(await new CalDavProvider({ fetch: once.fetch, account, now }).write(studio, session)).toEqual({ eventId: UID, created: false });
    expect(once.requests[5]?.headers['if-match']).toBe('"v2"');
    const twice = scripted([{ status: 412 }, version('"v1"'), { status: 412 }, { status: 412 }, version('"v2"'), { status: 412 }]);
    expect((await errorOf(new CalDavProvider({ fetch: twice.fetch, account, now }).write(studio, session)))?.kind).toBe('conflict');
  });

  test('update sends If-Match with an ETag: the one given, or the one it reads first', async () => {
    const { fetch, requests } = scripted([{ status: 204, headers: { ETag: '"v2"' } }, version('"v2"'), { status: 204 }]);
    const provider = new CalDavProvider({ fetch, account, now });
    expect(await provider.update(studio, session, '"v1"')).toEqual({ eventId: UID, created: false, etag: '"v2"' });
    expect(await provider.update(studio, session)).toEqual({ eventId: UID, created: false });
    expect<unknown>(requests.map((r) => [r.method, r.url, r.headers['if-match'], r.headers['if-none-match']])).toEqual([
      ['PUT', RESOURCE, '"v1"', undefined],
      ['PROPFIND', RESOURCE, undefined, undefined],
      ['PUT', RESOURCE, '"v2"', undefined],
    ]);
  });

  test('a failed precondition on update is a conflict while the event is there, not-found once it is gone', async () => {
    const provider = (...replies: Reply[]) => new CalDavProvider({ fetch: scripted(replies).fetch, account, now });
    expect((await errorOf(provider({ status: 412 }, version('"new"')).update(studio, session, '"old"')))?.kind).toBe('conflict');
    expect((await errorOf(provider({ status: 412 }, { status: 404 }).update(studio, session, '"old"')))?.kind).toBe('not-found');
    // Without a version of the caller's, a change in between is followed once.
    expect(await provider(version('"v1"'), { status: 412 }, version('"v2"'), { status: 204 }).update(studio, session)).toEqual({ eventId: UID, created: false });
    expect((await errorOf(provider(version('"v1"'), { status: 412 }, version('"v2"'), { status: 412 }).update(studio, session)))?.kind).toBe('conflict');
    expect((await errorOf(provider(version('"v1"'), { status: 412 }, { status: 404 }).update(studio, session)))?.kind).toBe('not-found');
  });

  test('update of an event that is gone writes nothing', async () => {
    const inner = multistatus(`<multistatus xmlns="DAV:"><response><href>${new URL(RESOURCE).pathname}</href><status>HTTP/1.1 404 Not Found</status></response></multistatus>`);
    for (const gone of [{ status: 404 }, { status: 410 }, inner]) {
      const { fetch, requests } = scripted([gone]);
      expect((await errorOf(new CalDavProvider({ fetch, account, now }).update(studio, session)))?.kind).toBe('not-found');
      expect(requests).toHaveLength(1);
    }
    // An answer that names nothing says neither "there" nor "gone".
    const silent = scripted([multistatus('<multistatus xmlns="DAV:"/>')]);
    expect((await errorOf(new CalDavProvider({ fetch: silent.fetch, account, now }).update(studio, session)))?.kind).toBe('protocol');
  });

  test('remove sends DELETE, with If-Match when a version is given', async () => {
    const { fetch, requests } = scripted([{ status: 204 }, { status: 204 }, { status: 404 }, { status: 412 }]);
    const provider = new CalDavProvider({ fetch, account, now });
    expect(await provider.remove(studio, 'b1')).toEqual({ removed: true });
    expect(await provider.remove(studio, 'b1', '"v2"')).toEqual({ removed: true });
    expect(await provider.remove(studio, 'b1')).toEqual({ removed: false });
    expect((await errorOf(provider.remove(studio, 'b1', '"old"')))?.kind).toBe('conflict');
    expect<unknown>(requests.map((r) => [r.method, r.url, r.headers['if-match'], r.body])).toEqual([
      ['DELETE', RESOURCE, undefined, undefined],
      ['DELETE', RESOURCE, '"v2"', undefined],
      ['DELETE', RESOURCE, undefined, undefined],
      ['DELETE', RESOURCE, '"old"', undefined],
    ]);
  });

  test('a personal calendar is never written: no request leaves', async () => {
    const { fetch, requests } = scripted([]);
    const provider = new CalDavProvider({ fetch, account, now });
    expect((await errorOf(provider.write(personal, session)))?.kind).toBe('read-only');
    expect((await errorOf(provider.update(personal, session)))?.kind).toBe('read-only');
    expect((await errorOf(provider.remove(personal, 'b1')))?.kind).toBe('read-only');
    expect(requests).toEqual([]);
  });

  test('a server error on PUT is reported with its status', async () => {
    const { fetch } = scripted([{ status: 507 }]);
    const error = await errorOf(new CalDavProvider({ fetch, account, now }).write(studio, session));
    expect([error?.kind, error?.status]).toEqual(['http', 507]);
  });
});

describe('a server that behaves as iCloud is reported to', () => {
  // One UID in the whole account (a second is refused with a bare 412), and `If-Match: *` backwards: refused for an
  // event that is there, and creating one that is not (python-caldav, `compatibility_hints.py`).
  const studio: CalendarRef = { id: STUDIO, ours: true };
  const technician: CalendarRef = { id: 'https://p67-caldav.example.com/1234567/calendars/technician/', ours: true };
  const session: StudioEvent = { bookingId: 'b1', start: utc(2026, 11, 24, 9), end: utc(2026, 11, 24, 13), summary: 'Recording' };

  function icloud(): { provider: CalDavProvider; stored: Map<string, { ics: string; etag: string }> } {
    const stored = new Map<string, { ics: string; etag: string }>();
    let version = 0;
    const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = String(init?.body ?? '');
      const there = stored.get(url);
      const xml = (responses: string): Response => new Response(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses}</d:multistatus>`, { status: 207 });
      const response = (href: string, { ics, etag }: { ics: string; etag: string }): string =>
        `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>${etag}</d:getetag><c:calendar-data>${ics}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
      if (init?.method === 'REPORT') return xml([...stored].filter(([href]) => href.startsWith(url)).map(([href, event]) => response(href, event)).join(''));
      if (init?.method === 'PROPFIND') return there ? xml(response(url, there)) : new Response('', { status: 404 });
      if (init?.method === 'DELETE') return new Response(null, { status: stored.delete(url) ? 204 : 404 });
      const uid = /^UID:.*$/m.exec(body)?.[0] ?? '';
      const taken = [...stored].some(([href, event]) => href !== url && event.ics.includes(uid));
      const match = headers.get('If-Match');
      if (taken || (there && headers.has('If-None-Match')) || (match === '*' ? there !== undefined : match !== null && match !== there?.etag)) return new Response(null, { status: 412 });
      stored.set(url, { ics: body, etag: `"${++version}"` });
      return new Response(null, { status: there ? 204 : 201 });
    };
    return { provider: new CalDavProvider({ fetch: answer as typeof fetch, account, now: () => 0 }), stored };
  }

  test('one booking is stored in the studio’s calendar and the technician’s, and writing it again changes nothing', async () => {
    const { provider, stored } = icloud();
    const first = [await provider.write(studio, session), await provider.write(technician, session)];
    expect(first.map((r) => r.created)).toEqual([true, true]);
    expect([...stored.keys()].map((url) => url.slice(0, url.lastIndexOf('/') + 1))).toEqual([studio.id, technician.id]);
    const again = [await provider.write(studio, session), await provider.write(technician, session)];
    expect(again.map((r) => r.created)).toEqual([false, false]);
    expect(again.map((r) => r.eventId)).toEqual(first.map((r) => r.eventId));
    expect(stored.size).toBe(2);
  });

  test('what was written reads back as ours in both, and update and remove find it', async () => {
    const { provider, stored } = icloud();
    for (const calendar of [studio, technician]) {
      const { eventId } = await provider.write(calendar, session);
      const later = { ...session, end: utc(2026, 11, 24, 14) };
      expect((await provider.update(calendar, later)).eventId).toBe(eventId);
      const { intervals } = await provider.busy(calendar, session.start, later.end);
      expect(intervals).toEqual([{ start: session.start, end: later.end, allDay: false, eventId }]);
      expect(isOurUid(intervals[0]?.eventId)).toBe(true);
      expect(detectConflicts([later], intervals)).toEqual([]);
      expect([...stored.keys()].map(bookingOfResource)).toEqual(['b1']);
      expect(await provider.remove(calendar, 'b1')).toEqual({ removed: true });
      expect(stored.size).toBe(0);
    }
  });

  test('an event that was deleted is not brought back by an update', async () => {
    const { provider, stored } = icloud();
    await provider.write(studio, session);
    stored.clear();
    expect((await errorOf(provider.update(studio, session)))?.kind).toBe('not-found');
    expect(stored.size).toBe(0);
  });
});

describe('floating times', () => {
  // RFC 4791 §7.3: a floating time needs a zone to be compared with the range, and a server may take UTC for it.
  const provider = (ics: string, start: string, end: string): CalDavProvider => {
    const answer = async (_: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const range = /<c:time-range start="(\w+)" end="(\w+)"/.exec(String(init?.body));
      const hit = range !== null && start < (range[2] ?? '') && end > (range[1] ?? '');
      const event = `<response><href>x.ics</href><propstat><prop><C:calendar-data>${ics}</C:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
      return new Response(`<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${hit ? event : ''}</multistatus>`, { status: 207 });
    };
    return new CalDavProvider({ fetch: answer as typeof fetch, account, now: () => 0 });
  };
  const text = (...lines: string[]): string => ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:x', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const studio: CalendarRef = { id: STUDIO, ours: true };

  test('an event at the edge of the range is found on a server that takes it for UTC, and one outside stays out', async () => {
    // 12:30-16:00 in Prague is 11:30-15:00 UTC; the server believes 12:30-16:00 UTC.
    const session = provider(text('DTSTART:20270105T123000', 'DTEND:20270105T160000'), '20270105T123000Z', '20270105T160000Z');
    const found = await session.busy(studio, utc(2027, 1, 5, 8), utc(2027, 1, 5, 12));
    expect(found.intervals.map((i) => i.start)).toEqual([Date.UTC(2027, 0, 5, 11, 30)]);
    expect((await session.busy(studio, utc(2027, 1, 5, 15), utc(2027, 1, 5, 18))).intervals).toEqual([]);
  });

  test('so is an all-day entry, in the hour of its day that is another day in UTC', async () => {
    const closed = provider(text('DTSTART;VALUE=DATE:20270105', 'DTEND;VALUE=DATE:20270106'), '20270105T000000Z', '20270106T000000Z');
    expect((await closed.busy(studio, utc(2027, 1, 4, 23), utc(2027, 1, 5))).intervals).toHaveLength(1);
  });
});
