import type { Handle } from '@sveltejs/kit/hooks';

import { isAdmin } from '../../admin.ts';

/** Whatever the admin answers, a refusal too, is kept by nobody, indexed by nobody and framed by nobody. */
export const adminHeaders: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  if (isAdmin(event.url.pathname)) {
    response.headers.set('cache-control', 'no-store');
    response.headers.set('x-robots-tag', 'noindex');
    response.headers.set('content-security-policy', "frame-ancestors 'none'");
  }
  return response;
};
