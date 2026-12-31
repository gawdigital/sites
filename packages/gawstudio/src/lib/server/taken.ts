// Everything that takes the studio's time, for whoever offers it: the studio's calendar, the confirmed sessions, the
// slots somebody is paying for right now, and the calendars the admin has set to block the service in question. When any
// of them cannot be read it throws: a time that turns out to be taken is worse than none. So a blocking calendar that was
// deleted closes the services it blocks until the admin's page no longer names it, which says so there.
import { addDays, busyOf, instantOf, localDateOf } from './booking/index.ts';
import type { BookingSettings, Busy } from './booking/index.ts';
import { BlockingRepository, BookingRepository } from './db/index.ts';
import type { Blockable, D1Like } from './db/index.ts';
import { calendarBinding } from './platform.ts';
import type { CalendarBinding } from './platform.ts';
import { calendarReader } from './studio-calendar.ts';
import type { CalendarReader, ReadingOptions } from './studio-calendar.ts';

/** Whether it is certain: not a tentative entry, nor a slot somebody is still paying for. */
export const isAgreed = ({ kind, unconfirmed }: Busy): boolean => kind !== 'hold' && !unconfirmed;

async function binding(): Promise<CalendarBinding> {
  const found = await calendarBinding();
  if (!found) throw new Error('ICLOUD_USER, ICLOUD_APP_PASSWORD or STUDIO_CALENDAR is not set');
  return found;
}

/** The end of the last day that can be booked, and a day more: how far ahead the calendars are read, by every page alike. */
const endOf = (settings: BookingSettings, now: number): number => instantOf(addDays(localDateOf(now, settings.timeZone), settings.horizonDays + 2), 0, settings.timeZone);

/** What blocks each of the services beside the studio's calendar. One calendar is read once, whatever it blocks. */
async function blockedBy<Service extends Blockable>(db: D1Like, reader: () => CalendarReader | Promise<CalendarReader>, services: readonly Service[], from: number, to: number): Promise<Record<Service, Busy[]>> {
  const wanted = services.length === 0 ? [] : (await new BlockingRepository(db).calendars()).filter((calendar) => services.some((service) => calendar.services.includes(service)));
  const open = wanted.length > 0 ? await reader() : undefined;
  const read = await Promise.all(wanted.map(async (calendar) => ({ calendar, busy: await open!.blocking(calendar.id, from, to) })));
  return Object.fromEntries(services.map((service) => [service, read.flatMap(({ calendar, busy }) => (calendar.services.includes(service) ? busy : []))])) as Record<Service, Busy[]>;
}

export interface Everything<Service extends Blockable> {
  /** What takes the studio, whatever it is wanted for. */
  studio: Busy[];
  /** The same for each of the services asked about, with what blocks it alone. */
  busy: Record<Service, Busy[]>;
  /** The revision of the booking state it was read at. */
  revision: number;
}

/** From `now`, in the calendars from `since` if given, to the end of the last day that can be booked. */
export async function everythingTaken<Service extends Blockable = never>(
  db: D1Like,
  settings: BookingSettings,
  now: number,
  services: readonly Service[],
  { since = now, ...options }: ReadingOptions & { since?: number } = {},
): Promise<Everything<Service>> {
  const reader = calendarReader(await binding(), now, undefined, options);
  const end = endOf(settings, now);
  // The state first: a session leaves it for the calendar, never the other way round.
  const { state, revision } = await new BookingRepository(db).load(now);
  const [calendar, blocked] = await Promise.all([reader.studio(since, end), blockedBy(db, () => reader, services, since, end)]);
  const studio = busyOf(state, { settings, calendar, technicians: [] }, now);
  return { studio, busy: Object.fromEntries(services.map((service) => [service, [...studio, ...blocked[service]]])) as Record<Service, Busy[]>, revision };
}

/** What blocks a service that takes no studio time, from `now` as far ahead. No calendar is asked when none blocks it. */
export async function blockedFor(db: D1Like, settings: BookingSettings, now: number, service: Blockable, options?: ReadingOptions): Promise<Busy[]> {
  const end = endOf(settings, now);
  const busy = (await blockedBy(db, async () => calendarReader(await binding(), now, undefined, options), [service], now, end))[service];
  // An entry comes whole, however long it is.
  return busy.map((entry) => ({ ...entry, end: Math.min(entry.end, end) }));
}
