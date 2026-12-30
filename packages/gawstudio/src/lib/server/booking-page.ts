// The page that books a recording: what the order pages load (`order-page.ts`), and which times are still free. A time
// is free when neither the studio's calendar, nor a confirmed session, nor a slot somebody is paying for right now
// takes it, by the rules of `booking/availability.ts`. When any of the three cannot be read the page says so and offers
// no time: one that turns out to be taken is worse than none.
import type { BookableDays, BookingTime, Taken } from '../booking-times.ts';
import { addDays, availability, blocksOn, busyOf, DEFAULT_SETTINGS, instantOf, localDateOf } from './booking/index.ts';
import type { BookingSettings, Busy, DayAvailability } from './booking/index.ts';
import { BookingRepository } from './db/index.ts';
import type { D1Like } from './db/index.ts';
import { orderPage } from './order-page.ts';
import type { OrderPageData } from './order-page.ts';
import { calendarBinding, database } from './platform.ts';
import { studioBusy } from './studio-calendar.ts';

export interface BookingPageData extends OrderPageData {
  /** The days and times to choose from; absent when it is not known what is free. */
  days?: BookableDays;
}

const TIMES: readonly BookingTime[] = ['morning', 'afternoon', 'day'];

/**
 * The form's times that a day still offers. A free window counts when it is exactly one of the blocks: a rehearsal at
 * noon breaks the day, and the afternoon after it can still be booked. The other windows are not in the form.
 */
export function timesOffered({ date, slots }: DayAvailability, settings: BookingSettings): BookingTime[] {
  const blocks = blocksOn(date, settings).filter(({ online }) => online);
  return TIMES.filter((time) => {
    if (time === 'day') return slots.some(({ kind }) => kind === 'wholeDay');
    const block = blocks.find(({ id }) => id === time);
    if (!block) return false;
    const [start, end] = [instantOf(date, block.startMinutes, settings.timeZone), instantOf(date, block.endMinutes, settings.timeZone)];
    return slots.some((slot) => slot.start === start && slot.end === end);
  });
}

/**
 * The days that can be booked at `now`, and what on them cannot; no `from` and `to` when nothing is free or pending. A time is
 * `pending` when it would be free but for what is not confirmed yet: a tentative entry, or a slot somebody is paying for.
 */
export function bookableDays(busy: readonly Busy[], settings: BookingSettings, now: number): BookableDays {
  const today = localDateOf(now, settings.timeZone);
  // Who would record it is not asked here: the studio's technicians have no calendar of their own yet.
  const offered = (taking: readonly Busy[]) =>
    availability({ from: today, to: addDays(today, settings.horizonDays) }, settings, taking, [], now).map((day) => ({ date: day.date, free: timesOffered(day, settings) }));
  const days = offered(busy);
  const agreed = new Map(offered(busy.filter(({ kind, unconfirmed }) => kind !== 'hold' && !unconfirmed)).map(({ date, free }) => [date, free]));
  // Whatever is free is agreed to be free, so these are the days with something free or pending.
  const some = ({ date }: { date: string }) => agreed.get(date)!.length > 0;
  const first = days.findIndex(some);
  const last = days.findLastIndex(some);
  if (first < 0) return { taken: {} };
  const open = days.slice(first, last + 1);
  return {
    from: open[0]!.date,
    to: open.at(-1)!.date,
    taken: Object.fromEntries(open.filter(({ free }) => free.length < TIMES.length).map(({ date, free }) => [date, Object.fromEntries(TIMES.filter((time) => !free.includes(time)).map((time): [BookingTime, Taken] => [time, agreed.get(date)?.includes(time) ? 'pending' : 'taken']))])),
  };
}

/** What takes the studio from `now` to the end of the last day that can be booked. */
async function everythingTaken(db: D1Like, settings: BookingSettings, now: number): Promise<Busy[]> {
  const binding = await calendarBinding();
  if (!binding) throw new Error('ICLOUD_USER, ICLOUD_APP_PASSWORD or STUDIO_CALENDAR is not set');
  const end = instantOf(addDays(localDateOf(now, settings.timeZone), settings.horizonDays + 2), 0, settings.timeZone);
  const [calendar, { state }] = await Promise.all([studioBusy(binding, now, end, now), new BookingRepository(db).load(now)]);
  return busyOf(state, { settings, calendar, technicians: [] }, now);
}

const load = orderPage('recording');

export async function bookingPage(event: Parameters<typeof load>[0]): Promise<BookingPageData> {
  const now = Date.now();
  const days = async (): Promise<BookableDays | undefined> => {
    try {
      return bookableDays(await everythingTaken(await database(), DEFAULT_SETTINGS, now), DEFAULT_SETTINGS, now);
    } catch (cause) {
      console.error('recording/book: what is free could not be read', cause);
      return undefined;
    }
  };
  const [order, open] = await Promise.all([load(event), days()]);
  return { ...order, days: open };
}
