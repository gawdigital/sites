// Which discounts a visitor has taken, kept in their browser: the offer's, and one whose code they gave. The cookie
// holds only the two ids, and each is judged again on every read, so it can grant nothing by itself. It needs no
// signature: the offer's id is no secret, and the id of a discount with a code is random (256 bits) and is given to
// nobody but whoever gave the code. Strictly necessary for what the visitor asked for, so it needs no consent.
import type { Cookies } from '@sveltejs/kit';

export const DISCOUNT_COOKIE = '__Host-discounts';
const DAYS = 30;

export interface Taken {
  offer?: string;
  code?: string;
}

/** `<offer>.<code>`, either of them empty. */
const VALUE = /^([\w-]{0,64})\.([\w-]{0,64})$/;

export function takenOf(cookies: Pick<Cookies, 'get'>): Taken {
  const [, offer, code] = VALUE.exec(cookies.get(DISCOUNT_COOKIE) ?? '') ?? [];
  return { ...(offer ? { offer } : {}), ...(code ? { code } : {}) };
}

export const unlockedBy = ({ offer, code }: Taken): string[] => [offer, code].filter((id) => id !== undefined);

/** Adds what the visitor has just taken; it replaces an earlier one that came the same way. */
export function take(cookies: Pick<Cookies, 'get' | 'set'>, more: Taken): void {
  const { offer = '', code = '' } = { ...takenOf(cookies), ...more };
  cookies.set(DISCOUNT_COOKIE, `${offer}.${code}`, { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: DAYS * 86_400 });
}
