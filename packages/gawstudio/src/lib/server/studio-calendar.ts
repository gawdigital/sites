// What the studio's shared calendar says is taken, for the pages that offer a time, what the calendars beside it that
// block single services say, and the tours of the studio we write into its own.
//
// Every entry takes its time, also a tentative one, one not yet accepted and one marked "free"; only a cancelled one
// does not. A calendar that could not be read in full cannot vouch that a time is free, so any problem fails the
// reading, and the page then offers nothing. What leaves this module is when, whether
// it is agreed already and which booking of ours it is; never the entries' texts or who made them.
//
// iCloud is several requests away (whose account, where its calendars are, which of them, what is in it), so the
// Worker's instance remembers the calendar's address, and what was in it for a minute. That is good enough to show a
// page; whoever takes a slot for a customer reads the calendar again (`fresh`). A failure is remembered too, so that a page
// many people open does not knock on a door that is shut; one after a shorter wait does not count for who waits longer.
import type { Busy, Interval } from './booking/index.ts';
import { bookingOfUid, CalDavProvider, CalendarError, ICLOUD_CALDAV } from './calendars/index.ts';
import type { CalDavCalendar, StudioEvent } from './calendars/index.ts';
import type { CalendarBinding } from './platform.ts';

/** How long a reading is shown again. */
const KEPT = 60_000;
/** How long the page waits for iCloud, all its requests together. */
const PATIENCE = 6_000;
/** The same for writing one event: whoever asked for it waits for the answer. */
const WRITE_PATIENCE = 10_000;
/** How long a failure stands before iCloud is asked again; one of the credentials longer, since it takes a person to mend. */
const failureStands = (cause: unknown): number => (cause instanceof CalendarError && cause.kind === 'auth' ? 10 * 60_000 : 30_000);

interface Remembered {
  url?: string;
  failure?: { until: number; cause: unknown; patience: number };
  reading?: { at: number; from: number; to: number; busy: Busy[] };
}
// By account and calendar. Values only, never a promise: workerd does not let one request wait for what another one started.
const remembered = new Map<string, Remembered>();

/** Forgets every calendar's address and last reading. For the tests, which share one module. */
export const forgetCalendar = (): void => remembered.clear();

/** The part of a calendar's address that tells it from the account's others. The rest names the account, so only this is stored. */
const idOf = ({ url }: CalDavCalendar): string => new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';

/** One calendar of the account: what it is remembered by, which of them it is, and what its entries are. */
interface Source {
  key: string;
  pick(calendars: readonly CalDavCalendar[]): string;
  entry(interval: Interval & { eventId?: string; unconfirmed?: boolean }): Busy;
}

const isStudios = (binding: CalendarBinding) => (calendar: CalDavCalendar): boolean => calendar.name === binding.name.trim();

/** The studio's own, by its name. Two of a name would leave it to chance which one is read. */
const studioSource = (binding: CalendarBinding): Source => ({
  key: `${binding.username}\nstudio\n${binding.name}`,
  pick(calendars) {
    const found = calendars.filter(isStudios(binding));
    if (found.length !== 1) throw new CalendarError('not-found', `The account has ${found.length} calendars with the name in STUDIO_CALENDAR.`);
    return found[0]!.url;
  },
  entry({ start, end, eventId, unconfirmed }) {
    const booking = bookingOfUid(eventId);
    return { start, end, kind: kindOf(booking), ...(unconfirmed && { unconfirmed }), ...(booking !== undefined && { booking }) };
  },
});

/** One that blocks single services, by its id: it can be renamed. Its entries only block (`BusyKind`). */
const blockingSource = (binding: CalendarBinding, id: string): Source => ({
  key: `${binding.username}\nblocking\n${id}`,
  pick(calendars) {
    const found = calendars.find((calendar) => idOf(calendar) === id);
    if (!found) throw new CalendarError('not-found', 'A calendar that blocks services is not in the account any more.');
    return found.url;
  },
  // A tentative one too is simply taken: nobody is asked to confirm it.
  entry: ({ start, end }) => ({ start, end, kind: 'blocked' }),
});

/** What the booking id of a tour starts with: how its event is told from a session's. */
export const TOUR = 'tour-';

/** An event of ours is not a rehearsal: a session keeps the sessions' distance, a tour none, and neither breaks the day. */
const kindOf = (booking: string | undefined): Busy['kind'] => (booking === undefined ? 'calendar' : booking.startsWith(TOUR) ? 'tour' : 'session');

function providerOf(binding: CalendarBinding, now: number, fetch: typeof globalThis.fetch, patience: number): CalDavProvider {
  const signal = AbortSignal.timeout(patience);
  return new CalDavProvider({
    fetch: ((input: string, init?: RequestInit) => fetch(input, { ...init, signal })) as typeof globalThis.fetch,
    account: { serverUrl: ICLOUD_CALDAV, username: binding.username, password: binding.password },
    now: () => now,
  });
}

export interface ReadingOptions {
  /** How long to wait for iCloud, in milliseconds. */
  patience?: number;
  /** Ask iCloud whatever is remembered: for taking a time, not for showing which are free. */
  fresh?: boolean;
}

/** Everything in one of the account's calendars within `[from, to)`. Each of them throws when it cannot be read whole. */
export interface CalendarReader {
  studio(from: number, to: number): Promise<Busy[]>;
  /** One that blocks single services, by its id. */
  blocking(id: string, from: number, to: number): Promise<Busy[]>;
}

/** Reads any number of the account's calendars for one request: where they are is asked once for all of them. */
export function calendarReader(binding: CalendarBinding, now: number, fetch: typeof globalThis.fetch = globalThis.fetch, { patience = PATIENCE, fresh = false }: ReadingOptions = {}): CalendarReader {
  let opened: CalDavProvider | undefined;
  const provider = () => (opened ??= providerOf(binding, now, fetch, patience));
  let discovered: Promise<CalDavCalendar[]> | undefined;
  const calendars = () => (discovered ??= provider().client.discover().then((found) => found.calendars));

  const read = async (source: Source, from: number, to: number): Promise<Busy[]> => {
    const known = remembered.get(source.key);
    const last = known?.reading;
    if (!fresh && known?.failure && now < known.failure.until && known.failure.patience >= patience) throw known.failure.cause;
    if (!fresh && last && now >= last.at && now - last.at < KEPT && last.from <= from && last.to >= to) return last.busy;

    let url = known?.url;
    try {
      url ??= source.pick(await calendars());
      const { intervals, problems } = await provider().busy({ id: url, ours: true }, from, to);
      if (problems.length > 0) {
        const kinds = problems.map((problem) => {
          const what = problem.kind === 'unsupported-recurrence' ? `${problem.kind} ${problem.rule}` : problem.kind;
          return `${what}${'eventId' in problem && problem.eventId ? ` (${problem.eventId})` : ''}: ${problem.reason}`;
        });
        throw new CalendarError('protocol', `The calendar was not read whole: ${[...new Set(kinds)].join('; ')}`);
      }
      const busy = intervals.map(source.entry);
      remembered.set(source.key, { url, reading: { at: now, from, to, busy } });
      return busy;
    } catch (cause) {
      // A calendar that is not there may have moved: the next reading looks for it again.
      const gone = cause instanceof CalendarError && cause.kind === 'not-found';
      remembered.set(source.key, { ...(!gone && url !== undefined && { url }), failure: { until: now + failureStands(cause), cause, patience } });
      throw cause;
    }
  };
  return {
    studio: (from, to) => read(studioSource(binding), from, to),
    blocking: (id, from, to) => read(blockingSource(binding, id), from, to),
  };
}

/** Everything in the studio's calendar within `[from, to)`. Throws when it cannot be read whole. */
export const studioBusy = (binding: CalendarBinding, from: number, to: number, now: number, fetch: typeof globalThis.fetch = globalThis.fetch, options: ReadingOptions = {}): Promise<Busy[]> =>
  calendarReader(binding, now, fetch, options).studio(from, to);

/** The studio's calendars, the live one and the previews'. The account and the database hold both, and neither is offered as one that blocks single services. */
export const STUDIO_CALENDARS = ['G.A.W.Studio', 'G.A.W.Studio - Test'];

/** The account's other calendars, which can block single services: as the admin offers them. Asked of iCloud every time. */
export async function otherCalendars(binding: CalendarBinding, now: number, fetch: typeof globalThis.fetch = globalThis.fetch): Promise<{ id: string; name: string }[]> {
  const { calendars } = await providerOf(binding, now, fetch, PATIENCE).client.discover();
  const studios = isStudios(binding);
  return calendars.filter((calendar) => !studios(calendar) && !STUDIO_CALENDARS.includes(calendar.name)).map((calendar) => ({ id: idOf(calendar), name: calendar.name }));
}

/** The studio's calendar to write to, and to read as it is now. */
export interface StudioCalendar {
  write(event: StudioEvent): Promise<void>;
  remove(bookingId: string): Promise<void>;
  /** Whether an event is in it, whenever that is. */
  has(bookingId: string): Promise<boolean>;
  read(from: number, to: number): Promise<Busy[]>;
}

/** What is remembered of the entries is forgotten with every write, so that the next page shows it. */
export function studioCalendar(binding: CalendarBinding, now: number, fetch: typeof globalThis.fetch = globalThis.fetch): StudioCalendar {
  const source = studioSource(binding);
  /** Does something at the calendar's address; one that is remembered and no longer good is looked up once more. */
  const at = async <T>(work: (provider: CalDavProvider, calendar: { id: string; ours: true }) => Promise<T>): Promise<T> => {
    const provider = providerOf(binding, now, fetch, WRITE_PATIENCE);
    const url = remembered.get(source.key)?.url;
    if (url !== undefined) {
      try {
        return await work(provider, { id: url, ours: true });
      } catch (cause) {
        if (!(cause instanceof CalendarError && cause.kind === 'not-found')) throw cause;
      }
    }
    return work(provider, { id: source.pick((await provider.client.discover()).calendars), ours: true });
  };
  const forgetEntries = (): void => {
    const url = remembered.get(source.key)?.url;
    if (url === undefined) remembered.delete(source.key);
    else remembered.set(source.key, { url });
  };
  const change = <T>(work: Parameters<typeof at<T>>[0]) => at(work).finally(forgetEntries);
  return {
    write: async (event) => void (await change((provider, calendar) => provider.write(calendar, event))),
    remove: async (bookingId) => {
      const work: Parameters<typeof at<{ removed: boolean }>>[0] = (provider, calendar) => provider.remove(calendar, bookingId);
      const known = remembered.get(source.key)?.url !== undefined;
      if ((await change(work)).removed || !known) return;
      // Nothing was there. It may be the calendar that is not: one made again under the same name has another address.
      remembered.delete(source.key);
      await change(work);
    },
    has: (bookingId) => at((provider, calendar) => provider.has(calendar, bookingId)),
    read: (from, to) => studioBusy(binding, from, to, now, fetch, { fresh: true }),
  };
}
