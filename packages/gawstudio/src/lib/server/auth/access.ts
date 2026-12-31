// Cloudflare Access in front of the admin: Access signs a token for everyone its policy lets through and sends it
// with every request, and the Worker checks it itself, so that a request that reached the Worker around Access (a
// workers.dev or preview address without the policy, an application switched off or scoped to another path) gets
// nothing. As Cloudflare documents it ("Validate JWTs"): the `Cf-Access-Jwt-Assertion` header, not the cookie; the
// signature against the team's published keys; the application's audience tag, the issuer and the expiry.
import { decodeJwt, verifyRs256 } from './jwt.ts';
import type { SignatureFailure } from './jwt.ts';
import { fetchJwks } from './oauth.ts';
import type { Fetch } from './oauth.ts';

export const ACCESS_HEADER = 'cf-access-jwt-assertion';

/** Where to check a token: both from the Worker's secrets, never from the token itself. */
export interface AccessSettings {
  /** The team's domain, `<team>.cloudflareaccess.com`; with `https://` before it, as Cloudflare shows it, too. */
  teamDomain?: string;
  /** The Access application's audience (AUD) tag. */
  audience?: string;
}

export interface AccessCheck extends AccessSettings {
  now: number;
  fetch: Fetch;
}

export type AccessFailure = 'not-configured' | 'no-token' | 'malformed' | 'keys-unavailable' | SignatureFailure | 'wrong-issuer' | 'wrong-audience' | 'expired' | 'not-yet-valid';

const TEAM = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/;

// Clocks differ a little; a token lives for hours.
const CLOCK_SKEW = 30_000;

/**
 * Why the request may not come in; `undefined` when Access let it through. Whatever is missing or cannot be checked
 * is a reason: there is no way in without a configured, reachable and matching Access application.
 */
export async function accessFailure(headers: Headers, check: AccessCheck): Promise<AccessFailure | undefined> {
  const { audience } = check;
  const teamDomain = check.teamDomain?.replace(/^https:\/\/([^/]+)\/?$/, '$1');
  if (!teamDomain || !audience || !TEAM.test(teamDomain)) return 'not-configured';
  const token = headers.get(ACCESS_HEADER);
  if (!token) return 'no-token';
  const jwt = decodeJwt(token);
  if (!jwt) return 'malformed';

  const { iss, aud, exp, nbf } = jwt.claims;
  if (iss !== `https://${teamDomain}`) return 'wrong-issuer';
  if (!(Array.isArray(aud) ? aud : [aud]).includes(audience)) return 'wrong-audience';
  if (typeof exp !== 'number' || check.now >= exp * 1000 + CLOCK_SKEW) return 'expired';
  if (nbf !== undefined && (typeof nbf !== 'number' || check.now < nbf * 1000 - CLOCK_SKEW)) return 'not-yet-valid';

  // Asked for every time: the keys rotate, the admin has a handful of visitors, and a token that is wrong already
  // costs no request.
  const keys = await fetchJwks(check.fetch, `https://${teamDomain}/cdn-cgi/access/certs`);
  if (!keys) return 'keys-unavailable';
  return verifyRs256(jwt, keys);
}
