// Everything that takes the studio, for whoever offers its time: the studio's calendar, the confirmed sessions and the
// slots somebody is paying for right now. When any of the three cannot be read it throws: one that turns out to be
// taken is worse than none.
import { addDays, busyOf, instantOf, localDateOf } from './booking/index.ts';
import type { BookingSettings, Busy } from './booking/index.ts';
import { BookingRepository } from './db/index.ts';
import type { D1Like } from './db/index.ts';
import { calendarBinding } from './platform.ts';
import { studioBusy } from './studio-calendar.ts';
import type { ReadingOptions } from './studio-calendar.ts';

/** Whether it is certain: not a tentative entry, nor a slot somebody is still paying for. */
export const isAgreed = ({ kind, unconfirmed }: Busy): boolean => kind !== 'hold' && !unconfirmed;

/**
 * From `now`, in the calendar from `since` if given, to the end of the last day that can be booked, with the revision of
 * the booking state it was read at.
 */
export async function everythingTaken(db: D1Like, settings: BookingSettings, now: number, { since = now, ...options }: ReadingOptions & { since?: number } = {}): Promise<{ busy: Busy[]; revision: number }> {
  const binding = await calendarBinding();
  if (!binding) throw new Error('ICLOUD_USER, ICLOUD_APP_PASSWORD or STUDIO_CALENDAR is not set');
  const end = instantOf(addDays(localDateOf(now, settings.timeZone), settings.horizonDays + 2), 0, settings.timeZone);
  // The state first: a session leaves it for the calendar, never the other way round.
  const { state, revision } = await new BookingRepository(db).load(now);
  const calendar = await studioBusy(binding, since, end, now, undefined, options);
  return { busy: busyOf(state, { settings, calendar, technicians: [] }, now), revision };
}
