// The tours' two pages: the form that asks for one, and the page the studio decides on. What they do is in `tours.ts`.
import { error, fail, redirect } from '@sveltejs/kit';
import type { ActionFailure, RequestEvent } from '@sveltejs/kit';

import { bindings, verified } from '@gaw/contact/endpoint.ts';
import { cleanLine, cleanText, field, isEmail } from '@gaw/contact/form.ts';
import { localeOf } from '@gaw/i18n/locale.ts';

import type { BookableDays } from '../booking-times.ts';
import { DEFAULT_SETTINGS } from './booking/index.ts';
import { TourRepository } from './db/index.ts';
import type { Tour } from './db/index.ts';
import { database, mailSecrets, toTheEnd } from './platform.ts';
import { everythingTaken } from './taken.ts';
import { whenText } from './tour-mails.ts';
import { asInCalendar, decideTour, isOver, requestTour, tourAt, tourContext, tourDays, tourOf } from './tours.ts';
import type { TourWish } from './tours.ts';

const MAX_NAME = 100;
const MAX_MESSAGE = 2000;

export interface TourPageData {
  /** The request has just been sent: the thanks stand instead of the form. */
  sent: boolean;
  /** The days and times to choose from; absent when it is not known what is free. */
  days?: BookableDays<string>;
}

export async function tourPage({ url }: Pick<RequestEvent, 'url'>): Promise<TourPageData> {
  if (url.searchParams.has('sent')) return { sent: true };
  const now = Date.now();
  try {
    return { sent: false, days: tourDays((await everythingTaken(await database(), DEFAULT_SETTINGS, now, ['tour'])).busy.tour, now) };
  } catch (cause) {
    console.error('recording/tour: what is free could not be read', cause);
    return { sent: false };
  }
}

const STATUS = { invalid: 400, verification: 400, taken: 409, processing: 409, many: 429, rate: 429, failed: 502 } as const;
export type TourFailure = keyof typeof STATUS;
/** What was filled in, to be shown again. */
export type TourValues = Record<'date' | 'time' | 'name' | 'email' | 'message', string>;

function readWish(values: TourValues, locale: string): TourWish | undefined {
  const slot = tourAt(values.date, values.time);
  const [name, email] = [cleanLine(values.name), cleanLine(values.email)];
  const message = cleanText(values.message);
  // A line break in the address is an attempt at header injection, not a typo.
  if (!slot || !name || name.length > MAX_NAME || /[\r\n]/.test(values.email) || !isEmail(email) || message.length > MAX_MESSAGE) return undefined;
  return { ...slot, name, email, message, locale: locale as Tour['locale'] };
}

/** How often, and how many times, the second of two same requests looks how the first one ends: for about as long as that can take. */
const LOOK_AGAIN = 300;
const LOOKS = 60;
/** How many times it looks for the first one that has spent its verification but not taken the time yet: for some three seconds. */
const UNTIL_SEEN = 10;

/** How a request just sent by the same visitor for the same time ends; `undefined` when there is none, or none turns up. */
async function sameRequest(tours: TourRepository, { email, start }: TourWish, now: number, wait = 0): Promise<'sent' | 'processing' | 'failed' | undefined> {
  let seen = false;
  for (let look = 0; look < LOOKS; look++) {
    const state = await tours.justAsked(email, start, now);
    if (state === 'announced') return 'sent';
    if (state === 'writing') seen = true;
    else if (seen) return 'failed';
    else if (look >= wait) return undefined;
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN));
  }
  return 'processing';
}

export async function askForTour({ request, url }: Pick<RequestEvent, 'request' | 'url'>): Promise<ActionFailure<{ code: TourFailure; values: TourValues }>> {
  const data = await request.formData();
  const values: TourValues = { date: field(data, 'date'), time: field(data, 'time'), name: field(data, 'name'), email: field(data, 'email'), message: field(data, 'message') };
  const refuse = (code: TourFailure) => fail(STATUS[code], { code, values });
  const wish = readWish(values, localeOf(url.pathname));
  if (!wish) return refuse('invalid');

  const now = Date.now();
  const ip = request.headers.get('cf-connecting-ip');
  const env = await bindings();
  if (env.CONTACT_LIMITER && !(await env.CONTACT_LIMITER.limit({ key: ip ?? 'unknown' })).success) return refuse('rate');
  const secrets = await mailSecrets();
  let outcome: Awaited<ReturnType<typeof requestTour | typeof sameRequest>>;
  try {
    const db = await database();
    // The same form sent twice: its verification holds only once, and the first one has taken the time already. Its end is this one's.
    outcome = await sameRequest(new TourRepository(db), wish, now);
    if (!outcome) {
      const proof = field(data, 'cf-turnstile-response');
      if (await verified(secrets.TURNSTILE_SECRET_KEY, proof, ip)) outcome = await toTheEnd(requestTour(wish, await tourContext(db, url.origin, secrets, env, now)));
      else {
        // It may have been spent by the same form, which had not taken the time yet when this one looked.
        outcome = proof ? await sameRequest(new TourRepository(db), wish, now, UNTIL_SEEN) : undefined;
        if (!outcome) return refuse('verification');
      }
    }
  } catch (cause) {
    console.error('recording/tour: the request failed', cause);
    outcome = 'failed';
  }
  if (outcome !== 'sent') return refuse(outcome);
  redirect(303, `${url.pathname}?sent#contact`);
}

type DecisionEvent = Pick<RequestEvent, 'url'> & { params: { token: string } };

/** What to say above the request: how the last press of a button ended. */
const NOTES = ['unsent', 'failed', 'moved', 'gone', 'clash', 'settled'] as const;
export type DecisionNote = (typeof NOTES)[number];

export interface DecisionPageData {
  when: string;
  tour: Pick<Tour, 'name' | 'email' | 'message' | 'status' | 'told'>;
  over: boolean;
  note?: DecisionNote;
}

export async function decisionPage({ params, url, setHeaders }: DecisionEvent & Pick<RequestEvent, 'setHeaders'>): Promise<DecisionPageData> {
  // The address is the key to the page. `same-origin`, not `no-referrer`: without its origin the form would be refused.
  setHeaders({ 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex', 'content-security-policy': "frame-ancestors 'none'", 'referrer-policy': 'same-origin' });
  const db = await database();
  let tour = await tourOf(db, params.token);
  if (!tour) error(404, 'No such request');
  const now = Date.now();
  if ((tour.status === 'pending' || (tour.status === 'confirmed' && !tour.told)) && isOver(tour, now)) {
    try {
      tour = await asInCalendar(tour, await tourContext(db, url.origin, await mailSecrets(), await bindings(), now));
    } catch (cause) {
      // It is shown with the time it was asked for.
      console.error('recording/tour: the calendar could not be read', cause);
    }
  }
  const { name, email, message, status, told } = tour;
  return { when: whenText(tour, localeOf(url.pathname) as Tour['locale']), tour: { name, email, message, status, told }, over: isOver(tour, now), note: NOTES.find((note) => url.searchParams.has(note)) };
}

/** The link in the mail only shows the request, so that nothing that opens links by itself decides; a button does. */
export const decision =
  (status: 'confirmed' | 'declined') =>
  async ({ params, url }: DecisionEvent): Promise<never> => {
    const db = await database();
    const tour = await tourOf(db, params.token);
    if (!tour) error(404, 'No such request');
    let outcome: Awaited<ReturnType<typeof decideTour>>;
    try {
      const context = await tourContext(db, url.origin, await mailSecrets(), await bindings(), Date.now());
      outcome = await toTheEnd(decideTour(tour, status, context));
    } catch (cause) {
      console.error('recording/tour: the decision failed', cause);
      outcome = 'failed';
    }
    redirect(303, outcome === 'done' ? url.pathname : `${url.pathname}?${outcome}`);
  };
