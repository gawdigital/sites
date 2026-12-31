// What every page of the admin starts with: the request is let in by Cloudflare Access or refused, for the page and
// for every action alike.
import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';

import { accessFailure } from '../auth/index.ts';
import type { AccessSettings, Fetch } from '../auth/index.ts';
import type { D1Like } from '../db/index.ts';

export interface AdminDeps {
  access(): AccessSettings;
  database(): Promise<D1Like>;
  fetch: Fetch;
  now(): number;
}

export type AdminEvent = Pick<RequestEvent, 'request' | 'url'>;

/** The database, for a request Access let through; a 403 without a word of data for any other. */
export async function admitted(deps: AdminDeps, { request }: AdminEvent): Promise<D1Like> {
  const reason = await accessFailure(request.headers, { ...deps.access(), now: deps.now(), fetch: deps.fetch });
  if (reason) {
    // The reason alone: the token is a credential, and its claims name a person.
    console.warn(`admin: refused (${reason})`);
    error(403, 'Forbidden');
  }
  return deps.database();
}

/** The revision the form was made from; one that is no number is of no revision, so nothing is written. */
export const revisionOf = (form: FormData): number => {
  const text = form.get('revision');
  return typeof text === 'string' && /^\d{1,9}$/.test(text) ? Number(text) : -1;
};
