import { beforeAll, describe, expect, test } from 'bun:test';

import { ACCESS_HEADER, accessFailure } from './access.ts';
import type { AccessCheck } from './access.ts';
import { accessClaims, AUDIENCE, CERTS, signer, TEAM_DOMAIN } from './testing.ts';
import type { Signer } from './testing.ts';

const NOW = 1_800_000_000_000;
const SECONDS = NOW / 1000;

let key: Signer;
let old: Signer;
let rogue: Signer;

beforeAll(async () => {
  [key, old, rogue] = await Promise.all([signer('key-2'), signer('key-1'), signer('key-2')]);
});

/** The team's certs endpoint, counting its requests; the outgoing key is listed beside the current one. */
function certs(answer: () => Response | Promise<Response> = () => Response.json({ keys: [old.jwk, key.jwk], public_cert: {}, public_certs: [] })) {
  const urls: string[] = [];
  return { urls, fetch: async (input: string) => (urls.push(input), answer()) };
}

const check = (over: Partial<AccessCheck> = {}): AccessCheck => ({ teamDomain: TEAM_DOMAIN, audience: AUDIENCE, now: NOW, fetch: certs().fetch, ...over });
const headers = (token: string) => new Headers({ [ACCESS_HEADER]: token });
const outcome = async (claims: Record<string, unknown> = {}, over: Partial<AccessCheck> = {}, by = key, header = {}) =>
  accessFailure(headers(await by.sign({ ...accessClaims(NOW), ...claims }, header)), check(over));

describe('a token Access signed for the admin', () => {
  test('comes in, checked against the keys of the configured team', async () => {
    const endpoint = certs();
    expect(await outcome({}, { fetch: endpoint.fetch })).toBeUndefined();
    expect(endpoint.urls).toEqual([CERTS]);
  });

  test('comes in signed by the outgoing key too, and with one audience as a string', async () => {
    expect(await outcome({}, {}, old)).toBeUndefined();
    expect(await outcome({ aud: AUDIENCE })).toBeUndefined();
  });
});

test('the team’s domain may be configured as the URL Cloudflare shows', async () => {
  const endpoint = certs();
  for (const teamDomain of [`https://${TEAM_DOMAIN}`, `https://${TEAM_DOMAIN}/`]) expect(await outcome({}, { teamDomain, fetch: endpoint.fetch })).toBeUndefined();
  expect(endpoint.urls).toEqual([CERTS, CERTS]);
});

describe('everything else stays out', () => {
  test('no token, or one only in the cookie', async () => {
    expect(await accessFailure(new Headers(), check())).toBe('no-token');
    expect(await accessFailure(new Headers({ cookie: `CF_Authorization=${await key.sign(accessClaims(NOW))}` }), check())).toBe('no-token');
  });

  test('no configuration, half of one, or one that is not a team’s domain', async () => {
    for (const over of [
      { teamDomain: undefined, audience: undefined },
      { teamDomain: undefined },
      { audience: undefined },
      { audience: '' },
      { teamDomain: 'example.com' },
      { teamDomain: 'example.com/x.cloudflareaccess.com' },
      { teamDomain: 'cloudflareaccess.com' },
      { teamDomain: `http://${TEAM_DOMAIN}` },
      { teamDomain: `https://${TEAM_DOMAIN}/path` },
    ]) {
      const endpoint = certs();
      expect(await outcome({}, { ...over, fetch: endpoint.fetch })).toBe('not-configured');
      expect(endpoint.urls).toEqual([]);
    }
  });

  test('another application’s token, or one for nobody', async () => {
    expect(await outcome({ aud: ['b'.repeat(64)] })).toBe('wrong-audience');
    expect(await outcome({ aud: [] })).toBe('wrong-audience');
    expect(await outcome({ aud: undefined })).toBe('wrong-audience');
  });

  test('another team’s token: its keys are never asked for', async () => {
    const endpoint = certs();
    expect(await outcome({ iss: 'https://other.cloudflareaccess.com' }, { fetch: endpoint.fetch })).toBe('wrong-issuer');
    expect(await outcome({ iss: undefined }, { fetch: endpoint.fetch })).toBe('wrong-issuer');
    expect(endpoint.urls).toEqual([]);
  });

  test('an expired token, one without an expiry, one that is not valid yet', async () => {
    expect(await outcome({ exp: SECONDS - 31 })).toBe('expired');
    expect(await outcome({ exp: SECONDS - 29 })).toBeUndefined();
    expect(await outcome({ exp: undefined })).toBe('expired');
    expect(await outcome({ exp: `${SECONDS + 60}` })).toBe('expired');
    expect(await outcome({ nbf: SECONDS + 31 })).toBe('not-yet-valid');
  });

  test('a signature by another key under the same name, or over other claims', async () => {
    expect(await outcome({}, {}, rogue)).toBe('bad-signature');
    const [head, , signature] = (await key.sign(accessClaims(NOW))).split('.');
    const [, claims] = (await rogue.sign({ ...accessClaims(NOW), email: 'other@example.com' })).split('.');
    expect(await accessFailure(headers(`${head}.${claims}.${signature}`), check())).toBe('bad-signature');
  });

  test('an unknown key, another algorithm, no algorithm, and no token at all', async () => {
    expect(await outcome({}, {}, key, { kid: 'key-9' })).toBe('unknown-key');
    expect(await outcome({}, {}, key, { alg: 'HS256' })).toBe('unsupported-alg');
    expect(await outcome({}, {}, key, { alg: 'none' })).toBe('unsupported-alg');
    expect(await accessFailure(headers('not.a-token'), check())).toBe('malformed');
  });

  test('anyone while the keys cannot be had', async () => {
    const answers: (() => Response | Promise<Response>)[] = [
      () => new Response('', { status: 503 }),
      () => new Response('<html>'),
      () => Response.json({}),
      () => Promise.reject(new TypeError('fetch failed')),
    ];
    for (const answer of answers) expect(await outcome({}, { fetch: certs(answer).fetch })).toBe('keys-unavailable');
    expect(await outcome({}, { fetch: certs(() => Response.json({ keys: [] })).fetch })).toBe('unknown-key');
  });
});
