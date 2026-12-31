// A free tour of the studio: half an hour the visitor picks from what is free, which waits until the studio confirms or
// declines it. The request is a row (`TourRepository`) and, at once, an unconfirmed event in the studio's calendar, which
// keeps the time taken everywhere. The studio gets a mail with a link whose page decides; the visitor hears of it by mail.
// Nothing about the visitor goes into the calendar.
//
// Each of these does several things outside one after another. When one fails, what was done before it is taken back, so
// that nobody is told of a time that is not kept, and no time is kept that nobody was told of. Should that fail too, or
// the Worker stop half way, the row says how far it got: `tidy` removes what was never announced, and a decision its
// visitor does not know of can be made again, by a press or by the hourly run.
import { deliver } from '@gaw/contact/endpoint.ts';
import type { Bindings, Secrets } from '@gaw/contact/endpoint.ts';
import type { Mail } from '@gaw/contact/form.ts';
import { pathOf } from '@gaw/i18n/locale.ts';

import { openDays } from '../booking-times.ts';
import type { BookableDays, Taken } from '../booking-times.ts';
import { TOUR_MINUTES, TOUR_TIMES } from '../tour-times.ts';
import { hashToken, isToken, randomId, randomToken } from './auth/encoding.ts';
import { addDays, datesBetween, DEFAULT_SETTINGS, instantOf, isLocalDate, localDateOf, minutesOf } from './booking/index.ts';
import type { Busy, Interval } from './booking/index.ts';
import { TourRepository } from './db/index.ts';
import type { D1Like, Decision, Tour } from './db/index.ts';
import { calendarBinding } from './platform.ts';
import { studioCalendar, TOUR } from './studio-calendar.ts';
import type { StudioCalendar } from './studio-calendar.ts';
import { everythingTaken, isAgreed } from './taken.ts';
import { requestMail, visitorMail } from './tour-mails.ts';

/** How far ahead a tour can be, and how soon at the earliest: as a recording, until the studio says otherwise. */
const { timeZone, leadTimeMinutes, horizonDays } = DEFAULT_SETTINGS;
/** How many times a request looks again at what is free, when something else was booked while it looked. */
const ROUNDS = 3;
/** How many tours to come one address can have, and how many can wait for the studio: a form must not fill the calendar. */
const OWN = 2;
const WAITING = 20;
/** How many tours the studio does on one day, those not confirmed yet among them. */
const DAILY = 2;
/** How far behind a tour is looked for in the calendar: further than the hourly run writes to its visitors. */
const BEHIND = 3 * 86_400_000;

/** The half hour that starts at a time of the form on a day; `undefined` for anything that is not one. */
export function tourAt(date: string, time: string): Interval | undefined {
  if (!isLocalDate(date) || !TOUR_TIMES.includes(time)) return undefined;
  const start = instantOf(date, minutesOf(time), timeZone);
  return { start, end: start + TOUR_MINUTES * 60_000 };
}

/** Between when a tour can start at `now`. */
const rangeAt = (now: number): Interval => ({ start: now + leadTimeMinutes * 60_000, end: instantOf(addDays(localDateOf(now, timeZone), horizonDays + 1), 0, timeZone) });

/** Why a half hour cannot be had, if it cannot. A tour needs no time around it. */
function takenBy(slot: Interval, busy: readonly Busy[], range: Interval): Taken | undefined {
  if (slot.start < range.start || slot.start >= range.end) return 'taken';
  const over = busy.filter(({ start, end }) => start < slot.end && end > slot.start);
  return over.some(isAgreed) ? 'taken' : over.length > 0 ? 'pending' : undefined;
}

const dayOf = (instant: number): string => localDateOf(instant, timeZone);
const isTour = ({ kind }: Busy): boolean => kind === 'tour';

/** Why a day takes no more tours, if it does not: it has its number, or would without those not confirmed yet. */
function fullWith(tours: readonly Busy[]): Taken | undefined {
  return tours.filter(isAgreed).length >= DAILY ? 'taken' : tours.length >= DAILY ? 'pending' : undefined;
}

/** The days a tour can be on, and which of their half hours are taken or wait for a confirmation. */
export function tourDays(busy: readonly Busy[], now: number): BookableDays<string> {
  const today = localDateOf(now, timeZone);
  const range = rangeAt(now);
  const tours = Map.groupBy(busy.filter(isTour), ({ start }) => dayOf(start));
  const days = datesBetween(today, addDays(today, horizonDays)).map((date) => {
    // One conversion for a day: the clocks change at night, so its half hours follow one another.
    const { start: first } = tourAt(date, TOUR_TIMES[0]!)!;
    const full = fullWith(tours.get(date) ?? []);
    const taken = TOUR_TIMES.flatMap((time, i): [string, Taken][] => {
      const start = first + i * TOUR_MINUTES * 60_000;
      const why = takenBy({ start, end: start + TOUR_MINUTES * 60_000 }, busy, range);
      const worse = why === 'taken' ? why : (full ?? why);
      return worse ? [[time, worse]] : [];
    });
    return { date, taken: Object.fromEntries(taken) };
  });
  return openDays(days, TOUR_TIMES);
}

/** What these need from outside. */
export interface TourContext {
  db: D1Like;
  calendar: StudioCalendar;
  /** The site's address, for the links in the mails. */
  origin: string;
  /** The studio's own mail address, where the visitors' answers go. */
  studio: string;
  send(mail: Mail): Promise<boolean>;
  now: number;
}

/** The real one. Throws when a setting is missing. */
export async function tourContext(db: D1Like, origin: string, secrets: Secrets, env: Bindings, now: number): Promise<TourContext> {
  const binding = await calendarBinding();
  if (!binding || !secrets.MAIL_TO) throw new Error('ICLOUD_USER, ICLOUD_APP_PASSWORD, STUDIO_CALENDAR or MAIL_TO is not set');
  return { db, calendar: studioCalendar(binding, now), origin, studio: secrets.MAIL_TO, send: (mail) => deliver(mail, secrets, env), now };
}

const eventOf = ({ id, start, end, status }: Tour) => ({
  bookingId: id,
  start,
  end,
  summary: 'Prohlídka studia',
  description: status === 'pending' ? 'Čeká na potvrzení, odkaz je v e-mailu. Poznámky sem nepiš, potvrzení je přepíše.' : 'Potvrzeno, kontakt je v e-mailu.',
  tentative: status === 'pending',
});

/** Does it, and only logs when it fails: for taking back or noting what was done, when nothing better is left to do. */
async function quietly(work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch (cause) {
    console.error('tour: could not be taken back or noted', cause);
  }
}

/** Notes something that has happened outside already, so a database that fails for a moment is asked again. */
async function surely(note: () => Promise<void>): Promise<void> {
  for (let left = 2; ; left--) {
    try {
      return await note();
    } catch (cause) {
      if (left === 0) throw cause;
    }
  }
}

export type TourWish = Omit<Tour, 'id' | 'status' | 'told'>;

/** Frees the times of requests the studio was never told of. */
async function tidy(tours: TourRepository, { calendar, now }: TourContext): Promise<void> {
  await Promise.all((await tours.unannounced(now)).map((id) => quietly(calendar.remove(id).then(() => tours.remove(id)))));
}

/** How many tours the day of a time has: those in the calendar, and those so new that they may not be in it yet. */
async function toursOn({ start }: Interval, busy: readonly Busy[], tours: TourRepository, now: number): Promise<number> {
  const date = dayOf(start);
  const day = { start: instantOf(date, 0, timeZone), end: instantOf(addDays(date, 1), 0, timeZone) };
  const inCalendar = busy.filter((entry) => isTour(entry) && entry.start >= day.start && entry.start < day.end);
  const recent = (await tours.recentIn(day, now)).filter((id) => !busy.some(({ booking }) => booking === id));
  return new Set([...inCalendar.map(({ booking }) => booking), ...recent]).size;
}

/** Takes a half hour for a visitor and tells the studio. */
export async function requestTour(wish: TourWish, context: TourContext): Promise<'sent' | 'taken' | 'many' | 'failed'> {
  const { db, calendar, origin, send, now } = context;
  const tours = new TourRepository(db);
  const tour: Tour = { ...wish, id: TOUR + randomId(), status: 'pending', told: false };
  const token = randomToken();
  try {
    await tidy(tours, context);
    for (let round = 1; ; round++) {
      const {
        busy: { tour: busy },
        revision,
      } = await everythingTaken(db, DEFAULT_SETTINGS, now, ['tour'], { fresh: true });
      // Counted at that revision too, so that two requests at once cannot both be the last one allowed.
      const { own, waiting } = await tours.open(wish.email, now);
      if (own >= OWN || waiting >= WAITING) return 'many';
      if (takenBy(tour, busy, rangeAt(now)) || (await toursOn(tour, busy, tours, now)) >= DAILY) return 'taken';
      if (await tours.request(tour, await hashToken(token), revision, now)) break;
      if (round === ROUNDS) return (await tours.justTaken(tour, now)) ? 'taken' : 'failed';
    }
  } catch (cause) {
    console.error('tour: what is free could not be read', cause);
    return 'failed';
  }
  try {
    await calendar.write(eventOf(tour));
    if (await send(requestMail(tour, `${origin}${pathOf('/recording/tour', 'cs')}/${token}`))) {
      await surely(() => tours.announce(tour.id, now));
      return 'sent';
    }
  } catch (cause) {
    console.error('tour: the calendar could not be written to', cause);
  }
  // Also after a write that failed: it may have arrived all the same.
  try {
    await calendar.remove(tour.id);
    await tours.remove(tour.id);
  } catch (cause) {
    // The row stays, for the event it leads to: the next request or the hourly run tries again.
    console.error('tour: could not be taken back', cause);
    await quietly(tours.abandon(tour.id));
  }
  return 'failed';
}

/** The request a link leads to; `undefined` when it leads to none. */
export const tourOf = async (db: D1Like, token: string): Promise<Tour | undefined> => (isToken(token) ? new TourRepository(db).byToken(await hashToken(token)) : undefined);

/** Whether there is still something to decide. */
export const isOver = (tour: Tour, now: number): boolean => tour.start <= now;

/** A request whose time has come, with the time the calendar gives it now: somebody may have moved it to a later one. */
export async function asInCalendar(tour: Tour, { db, calendar, now }: Pick<TourContext, 'db' | 'calendar' | 'now'>): Promise<Tour> {
  if (!isOver(tour, now)) return tour;
  const event = (await calendar.read(now - BEHIND, rangeAt(now).end)).find(({ booking }) => booking === tour.id);
  if (!event || event.start <= now) return tour;
  await new TourRepository(db).move(tour.id, event);
  return { ...tour, start: event.start, end: event.end };
}

/**
 * Makes the decision ours to carry out. A confirmation needs the time to be the request's still: somebody may have
 * deleted its event, and somebody else taken the time. One moved in the calendar takes its new time over, and is only
 * confirmed when the studio has seen that. Nothing is written or sent (`gone`) when its event is somewhere far off, or is
 * no more although the tour was confirmed: somebody called it off.
 */
async function claim(tour: Tour, status: Decision, { db, calendar, now }: TourContext): Promise<'claimed' | 'settled' | 'moved' | 'gone' | 'clash'> {
  const tours = new TourRepository(db);
  if (status === 'declined') return (await tours.decide(tour.id, status, now)) ? 'claimed' : 'settled';
  for (let round = 0; round < ROUNDS; round++) {
    if (!(await tours.decidable(tour.id, status, now))) return 'settled';
    // The studio decides itself here, so what only blocks new requests is not asked.
    const { studio: busy, revision } = await everythingTaken(db, DEFAULT_SETTINGS, now, [], { fresh: true, since: now - BEHIND });
    const own = busy.find(({ booking }) => booking === tour.id);
    if (own && (own.start !== tour.start || own.end !== tour.end)) {
      await tours.move(tour.id, own);
      return own.start <= now ? 'settled' : 'moved';
    }
    if (!own && (tour.status === 'confirmed' || (await calendar.has(tour.id)))) return 'gone';
    if (busy.some((entry) => entry !== own && entry.start < tour.end && entry.end > tour.start)) return 'clash';
    if (await tours.decide(tour.id, status, now, revision)) return 'claimed';
  }
  return 'clash';
}

export type DecisionOutcome = 'done' | 'unsent' | 'settled' | 'moved' | 'gone' | 'clash' | 'failed';

/** Confirms or declines a request, once: `settled` when that has been done already, or its time has come. */
export async function decideTour(asked: Tour, status: Decision, context: TourContext): Promise<DecisionOutcome> {
  const { db, calendar, origin, studio, send, now } = context;
  const tours = new TourRepository(db);
  let tour = asked;
  try {
    tour = await asInCalendar(asked, context);
    if (isOver(tour, now)) return 'settled';
    if (tour !== asked && status === 'confirmed') return 'moved';
    const claimed = await claim(tour, status, context);
    if (claimed !== 'claimed') return claimed;
  } catch (cause) {
    console.error('tour: the calendar could not be read', cause);
    return 'failed';
  }
  try {
    await (status === 'confirmed' ? calendar.write(eventOf({ ...tour, status })) : calendar.remove(tour.id));
  } catch (cause) {
    console.error('tour: the calendar could not be written to', cause);
    // One that was decided before this stays decided: only its visitor still has to hear of it.
    await quietly(tour.status === 'pending' ? tours.undecide(tour.id) : tours.untold(tour.id));
    return 'failed';
  }
  if (await send(visitorMail(tour, status, origin, studio))) {
    // The visitor knows, whether that can be noted or not.
    await quietly(surely(() => tours.tell(tour.id, now)));
    return 'done';
  }
  await quietly(tours.untold(tour.id));
  return 'unsent';
}

/**
 * Once an hour: deletes what is no longer needed, finishes what was cut short, and writes to those whose tour is over.
 * The calendar says when that is: a tour moved there is over later, and one no longer in it did not happen, so nobody
 * hears about it.
 */
export async function afterTours(context: TourContext): Promise<void> {
  const { db, calendar, origin, studio, send, now } = context;
  const tours = new TourRepository(db);
  await tours.purge(now);
  await tidy(tours, context);
  for (const tour of await tours.unfinished(now, now - BEHIND)) {
    const outcome = await decideTour(tour, tour.status as Decision, context);
    if (outcome !== 'done') console.error(`tour: a decision its visitor does not know of could not be finished: ${outcome}`);
  }
  const over = await tours.toFollowUp(now);
  if (over.length === 0) return;
  // Read before any is claimed: a calendar that does not answer leaves them for the next hour.
  const entries = await calendar.read(now - BEHIND, rangeAt(now).end);
  for (const tour of over) {
    const event = entries.find(({ booking }) => booking === tour.id);
    if (event && event.end > now) {
      await tours.move(tour.id, event);
      continue;
    }
    if (!(await tours.claimFollowUp(tour.id, now)) || !event) continue;
    if (!(await send(visitorMail(tour, 'after', origin, studio)))) await tours.releaseFollowUp(tour.id);
  }
}
