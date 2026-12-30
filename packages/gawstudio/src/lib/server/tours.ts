// A free tour of the studio: half an hour the visitor picks from what is free, which waits until the studio confirms or
// declines it. The request is a row (`TourRepository`) and, at once, an unconfirmed event in the studio's calendar, which
// keeps the time taken everywhere. The studio gets a mail with a link whose page decides; the visitor hears of it by mail.
// Nothing about the visitor goes into the calendar.
//
// Each of these does several things outside one after another. When one fails, what was done before it is taken back, so
// that nobody is told of a time that is not kept, and no time is kept that nobody was told of.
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
import type { D1Like, Tour } from './db/index.ts';
import { calendarBinding } from './platform.ts';
import { studioCalendar, TOUR } from './studio-calendar.ts';
import type { StudioCalendar } from './studio-calendar.ts';
import { everythingTaken, isAgreed } from './taken.ts';
import { requestMail, visitorMail } from './tour-mails.ts';

/** How far ahead a tour can be, and how soon at the earliest: as a recording, until the studio says otherwise. */
const { timeZone, leadTimeMinutes, horizonDays } = DEFAULT_SETTINGS;
/** How many times a request looks again at what is free, when something else was booked while it looked. */
const ROUNDS = 3;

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

/** The days a tour can be on, and which of their half hours are taken or wait for a confirmation. */
export function tourDays(busy: readonly Busy[], now: number): BookableDays<string> {
  const today = localDateOf(now, timeZone);
  const range = rangeAt(now);
  const days = datesBetween(today, addDays(today, horizonDays)).map((date) => {
    // One conversion for a day: the clocks change at night, so its half hours follow one another.
    const { start: first } = tourAt(date, TOUR_TIMES[0]!)!;
    const taken = TOUR_TIMES.flatMap((time, i): [string, Taken][] => {
      const start = first + i * TOUR_MINUTES * 60_000;
      const why = takenBy({ start, end: start + TOUR_MINUTES * 60_000 }, busy, range);
      return why ? [[time, why]] : [];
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
  description: status === 'pending' ? 'Čeká na potvrzení, odkaz je v e-mailu.' : 'Potvrzeno, kontakt je v e-mailu.',
  tentative: status === 'pending',
});

/** Does it, and only logs when it fails: for taking back what was done before something else failed. */
async function quietly(work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch (cause) {
    console.error('tour: could not be taken back', cause);
  }
}

export type TourWish = Omit<Tour, 'id' | 'status'>;

/** Takes a half hour for a visitor and tells the studio. */
export async function requestTour(wish: TourWish, { db, calendar, origin, send, now }: TourContext): Promise<'sent' | 'taken' | 'failed'> {
  const tours = new TourRepository(db);
  const tour: Tour = { ...wish, id: TOUR + randomId(), status: 'pending' };
  const token = randomToken();
  try {
    for (let round = 1; ; round++) {
      const { busy, revision } = await everythingTaken(db, DEFAULT_SETTINGS, now, { fresh: true });
      if (takenBy(tour, busy, rangeAt(now))) return 'taken';
      if (await tours.request(tour, await hashToken(token), revision, now)) break;
      if (round === ROUNDS) return 'taken';
    }
  } catch (cause) {
    console.error('tour: what is free could not be read', cause);
    return 'failed';
  }
  try {
    await calendar.write(eventOf(tour));
    if (await send(requestMail(tour, `${origin}${pathOf('/recording/tour', 'cs')}/${token}`))) return 'sent';
  } catch (cause) {
    console.error('tour: the calendar could not be written to', cause);
  }
  // Also after a write that failed: it may have arrived all the same.
  await quietly(calendar.remove(tour.id));
  await quietly(tours.remove(tour.id));
  return 'failed';
}

/** The request a link leads to; `undefined` when it leads to none. */
export const tourOf = async (db: D1Like, token: string): Promise<Tour | undefined> => (isToken(token) ? new TourRepository(db).byToken(await hashToken(token)) : undefined);

/** Whether there is still something to decide. */
export const isOver = (tour: Tour, now: number): boolean => tour.start <= now;

/** Confirms or declines a request, once: `settled` when that has been done already, or its time has come. */
export async function decideTour(tour: Tour, status: 'confirmed' | 'declined', { db, calendar, origin, studio, send, now }: TourContext): Promise<'done' | 'unsent' | 'settled' | 'failed'> {
  const tours = new TourRepository(db);
  if (isOver(tour, now) || !(await tours.decide(tour.id, status, now))) return 'settled';
  try {
    await (status === 'confirmed' ? calendar.write(eventOf({ ...tour, status })) : calendar.remove(tour.id));
  } catch (cause) {
    console.error('tour: the calendar could not be written to', cause);
    await quietly(tours.undecide(tour.id));
    return 'failed';
  }
  return (await send(visitorMail(tour, status, origin, studio))) ? 'done' : 'unsent';
}

/**
 * Once an hour: deletes what is no longer needed, and writes to those whose tour is over. A tour that is no longer in the
 * calendar did not happen, so nobody hears about it.
 */
export async function afterTours({ db, calendar, origin, studio, send, now }: TourContext): Promise<void> {
  const tours = new TourRepository(db);
  await tours.purge(now);
  for (const tour of await tours.toFollowUp(now)) {
    // Asked before it is claimed: a calendar that does not answer leaves it for the next hour.
    const happened = await calendar.has(tour.id);
    if (!(await tours.claimFollowUp(tour.id, now)) || !happened) continue;
    if (!(await send(visitorMail(tour, 'after', origin, studio)))) await tours.releaseFollowUp(tour.id);
  }
}
