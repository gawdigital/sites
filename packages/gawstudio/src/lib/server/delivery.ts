// When a mix or a mastering is done: within five working days of the day the sources arrive, that day not counted. A
// working day is Monday to Friday (`EXAMPLE_WORK_WEEK`) unless a calendar set to block the service covers the studio's
// whole working hours. Orders stay open on such a day; it only does not count, and the page says the later date before
// anybody orders.
import { blocksOn, DEFAULT_SETTINGS, instantOf } from './booking/index.ts';
import type { Interval } from './booking/index.ts';
import type { D1Like } from './db/index.ts';
import { addDays, EXAMPLE_WORK_WEEK, isoWeekday, pragueDate } from './orders/index.ts';
import type { CalendarDate, PagedService } from './orders/index.ts';
import { blockedFor } from './taken.ts';

/** The promise of the site's texts (`how`, `terms.online_2`). */
export const DELIVERY_DAYS = 5;

/** How long an order page waits for the note, in milliseconds: it can be ordered from without it. */
const NOTE_PATIENCE = 2_500;

/** Whether the entries together leave nothing of the day's working hours. */
function isBlocked(date: CalendarDate, blocked: readonly Interval[]): boolean {
  // From the first block to the end of the last: when somebody is there to work.
  const blocks = blocksOn(date, DEFAULT_SETTINGS).filter(({ online }) => online);
  const at = (minutes: number) => instantOf(date, minutes, DEFAULT_SETTINGS.timeZone);
  let free = at(Math.min(...blocks.map(({ startMinutes }) => startMinutes)));
  const end = at(Math.max(...blocks.map(({ endMinutes }) => endMinutes)));
  for (const entry of blocked.toSorted((a, b) => a.start - b.start)) {
    if (entry.start > free) break;
    free = Math.max(free, entry.end);
  }
  return free >= end;
}

/** The last day of the delivery for sources that arrive at `now`. Past the last entry every working day counts. */
export function deliveryDate(now: number, blocked: readonly Interval[] = []): CalendarDate {
  let date = pragueDate(new Date(now));
  for (let left = DELIVERY_DAYS; left > 0; ) {
    date = addDays(date, 1);
    if (EXAMPLE_WORK_WEEK.workingDays.includes(isoWeekday(date)) && !isBlocked(date, blocked)) left--;
  }
  return date;
}

/** The delivery's date when blocked days move it, for sources that arrive now; `undefined` when they do not, or that cannot be read. */
export async function laterDelivery(db: D1Like, service: Exclude<PagedService, 'recording'>, now: number): Promise<CalendarDate | undefined> {
  try {
    const date = deliveryDate(now, await blockedFor(db, DEFAULT_SETTINGS, now, service, { patience: NOTE_PATIENCE }));
    return date === deliveryDate(now) ? undefined : date;
  } catch (cause) {
    // The order is worth more than the note: the page goes without it.
    console.error(`${service}: which days are blocked could not be read`, cause);
    return undefined;
  }
}
