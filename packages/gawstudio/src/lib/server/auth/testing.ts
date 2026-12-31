// What the tests of the tokens share: a signing key made on the spot, and the Access application they pretend to be.
import { base64url, utf8 } from './encoding.ts';
import type { Jwk } from './jwt.ts';

const RSA = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };

export interface Signer {
  jwk: Jwk;
  sign(claims: Record<string, unknown>, header?: Record<string, unknown>): Promise<string>;
}

/** An RS256 key: the public half as a JWK, the private half to sign tokens with. */
export async function signer(kid: string): Promise<Signer> {
  const pair = await crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
  const { n, e } = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as { n: string; e: string };
  const part = (value: unknown): string => base64url(utf8(JSON.stringify(value)));
  return {
    jwk: { kty: 'RSA', kid, use: 'sig', alg: 'RS256', n, e },
    async sign(claims, header = {}) {
      const signed = `${part({ alg: 'RS256', kid, ...header })}.${part(claims)}`;
      const signature = await crypto.subtle.sign(RSA.name, pair.privateKey, utf8(signed));
      return `${signed}.${base64url(new Uint8Array(signature))}`;
    },
  };
}

export const TEAM_DOMAIN = 'example.cloudflareaccess.com';
export const CERTS = `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`;
export const AUDIENCE = 'a'.repeat(64);

/** The claims of a token Access would send at `now` (milliseconds), for a day. */
export const accessClaims = (now: number): Record<string, unknown> => {
  const seconds = Math.floor(now / 1000);
  return { iss: `https://${TEAM_DOMAIN}`, aud: [AUDIENCE], iat: seconds - 60, nbf: seconds - 60, exp: seconds + 86_400, type: 'app', sub: 'someone', email: 'name@example.com' };
};
