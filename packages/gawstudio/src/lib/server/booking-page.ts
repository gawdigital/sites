// The page that books a recording: what the order pages load (`order-page.ts`), and which times are still free. A time
// is free when neither the studio's calendar, nor a confirmed session, nor a slot somebody is paying for right now
// takes it, by the rules of `booking/availability.ts`. When any of the three cannot be read the page says so and offers
// no time: one that turns out to be taken is worse than none.
import { openDays, WAYS } from '../booking-times.ts';
import type { BookableDays, BookingTime, Taken, Way, WayTime } from '../booking-times.ts';
import { addDays, availability, blocksOn, DEFAULT_SETTINGS, instantOf, localDateOf } from './booking/index.ts';
import type { BookingSettings, Busy, DayAvailability } from './booking/index.ts';
import { RecordingRepository } from './db/index.ts';
import type { Prices } from './orders/index.ts';
import { orderPage } from './order-page.ts';
import type { OrderPageData } from './order-page.ts';
import { database } from './platform.ts';
import { everythingTaken, isAgreed } from './taken.ts';
import { reading } from './visitor.ts';

export interface BookingPageData extends OrderPageData {
  /** The days and times to choose from; absent when it is not known what is free. */
  days?: BookableDays;
  /** What is held on the card while the studio is rented without our technician, by currency; none in one without it. */
  deposit: Prices;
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
 * The days that can be booked at `now`, and what on them cannot; no `from` and `to` when nothing is free or pending. Each way
 * the studio is sold has its own, since a calendar can block one of them alone. A time is
 * `pending` when it would be free but for what is not confirmed yet: a tentative entry, or a slot somebody is paying for.
 */
export function bookableDays(busy: Readonly<Record<Way, readonly Busy[]>>, settings: BookingSettings, now: number): BookableDays {
  const today = localDateOf(now, settings.timeZone);
  // Who would record it is not asked here: the studio's technicians have no calendar of their own yet.
  const offered = (taking: readonly Busy[]) =>
    availability({ from: today, to: addDays(today, settings.horizonDays) }, settings, taking, [], now).map((day) => ({ date: day.date, free: timesOffered(day, settings) }));
  const byWay = WAYS.map((way) => {
    const agreed = offered(busy[way].filter(isAgreed));
    return offered(busy[way]).map(({ date, free }, i) => ({
      date,
      taken: TIMES.filter((time) => !free.includes(time)).map((time): [WayTime, Taken] => [`${way}${time}`, agreed[i]!.free.includes(time) ? 'pending' : 'taken']),
    }));
  });
  return openDays(
    byWay[0]!.map(({ date }, i) => ({ date, taken: Object.fromEntries(byWay.flatMap((days) => days[i]!.taken)) })),
    WAYS.flatMap((way) => TIMES.map((time): WayTime => `${way}${time}`)),
  );
}

const load = orderPage('recording');

export async function bookingPage(event: Parameters<typeof load>[0]): Promise<BookingPageData> {
  const now = Date.now();
  const days = async (): Promise<BookableDays | undefined> => {
    try {
      const { busy } = await everythingTaken(await database(), DEFAULT_SETTINGS, now, ['recording', 'rental']);
      return bookableDays({ '': busy.recording, 'rental-': busy.rental }, DEFAULT_SETTINGS, now);
    } catch (cause) {
      console.error('recording/book: what is free could not be read', cause);
      return undefined;
    }
  };
  const [order, open, deposit] = await Promise.all([load(event), days(), reading((db) => new RecordingRepository(db).deposit())]);
  return { ...order, days: open, deposit };
}
