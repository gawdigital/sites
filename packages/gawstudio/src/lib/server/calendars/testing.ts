// A scripted `fetch` for the provider tests: it records every request and answers from a list, in order.

export interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
  redirect: string | undefined;
}

export type Reply = { status?: number; headers?: Record<string, string>; body?: string; json?: unknown };

/**
 * The same `fetch`, as strict as the one in workerd: called as a method (`this.#fetch(…)`, `config.fetch(…)`) the
 * global throws there, while Bun's does not mind.
 */
export function strict(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
  return function (this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
    return fetch(input, init);
  } as typeof globalThis.fetch;
}

export function scripted(replies: Reply[]): { fetch: typeof fetch; requests: Recorded[] } {
  const requests: Recorded[] = [];
  const queue = [...replies];
  const fake = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    requests.push({
      method: init?.method ?? 'GET',
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      headers,
      body: typeof init?.body === 'string' ? init.body : undefined,
      redirect: init?.redirect,
    });
    const reply = queue.shift();
    if (!reply) throw new Error(`No reply scripted for request ${requests.length}`);
    const status = reply.status ?? 200;
    const body = reply.json === undefined ? reply.body : JSON.stringify(reply.json);
    // A Response of these statuses may not carry a body.
    return new Response([204, 304].includes(status) ? null : (body ?? ''), { status, headers: reply.headers });
  };
  return { fetch: fake as typeof fetch, requests };
}

const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const answer = (responses: string): Response =>
  new Response(`<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses}</multistatus>`, { status: 207 });
const found = (href: string, prop: string): string => `<response><href>${href}</href><propstat><prop>${prop}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;

/**
 * An account at iCloud with these calendars, by name, each a list of VEVENTs' lines; what was asked is in `asked`. What
 * is written to it stays, in `written` by its address. `gone` are the calendars that are listed but not there any more.
 */
export function icloud(calendars: [name: string, events: string[][]][], { gone = [] }: { gone?: number[] } = {}): { fetch: typeof fetch; asked: string[]; written: Map<string, string> } {
  const asked: string[] = [];
  const written = new Map<string, string>();
  const home = 'https://p01-caldav.icloud.com/1/calendars/';
  const fake = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const body = String(init?.body);
    const method = init?.method;
    asked.push(`${method} ${url}`);
    if (init?.signal?.aborted) throw init.signal.reason;
    if (body.includes('current-user-principal')) return answer(found('/', '<current-user-principal><href>/1/principal/</href></current-user-principal>'));
    if (body.includes('calendar-home-set')) return answer(found('/1/principal/', `<c:calendar-home-set><href>${home}</href></c:calendar-home-set>`));
    if (url === home) return answer(calendars.map(([name], i) => found(`${home}${i}/`, `<displayname>${escaped(name)}</displayname><resourcetype><collection/><c:calendar/></resourcetype>`)).join(''));
    const [, index, file] = /^(\d+)\/(.*)$/.exec(url.slice(home.length)) ?? [];
    const events = gone.includes(Number(index)) ? undefined : calendars[Number(index)]?.[1];
    if (!events) return new Response(null, { status: 404 });
    if (file) {
      const there = written.get(url);
      if (method === 'PUT') {
        const wanted = new Headers(init?.headers).get('if-match');
        if (there === undefined ? wanted !== null : wanted !== `"${there.length}"`) return new Response(null, { status: 412 });
        written.set(url, body);
        return new Response(null, { status: there === undefined ? 201 : 204 });
      }
      if (there === undefined) return new Response(null, { status: 404 });
      if (method === 'PROPFIND') return answer(found(url, `<getetag>"${there.length}"</getetag>`));
      if (method === 'DELETE') return new Response(null, { status: written.delete(url) ? 204 : 404 });
    }
    if (method !== 'REPORT') return new Response(null, { status: 404 });
    const data = (href: string, ics: string) => found(href, `<c:calendar-data>${escaped(ics)}</c:calendar-data>`);
    return answer([
      ...events.map((lines, i) => data(`${url}${i}.ics`, ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'))),
      ...[...written].filter(([href]) => href.startsWith(url)).map(([href, ics]) => data(href, ics)),
    ].join(''));
  };
  return { fetch: fake as typeof fetch, asked, written };
}
