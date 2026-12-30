// What the studio's shared calendar says is taken, for the pages that offer a time, and the tours of the studio we write
// into it.
//
// Every entry takes its time, also a tentative one, one not yet accepted and one marked "free"; only a cancelled one
// does not. A calendar that could not be read in full cannot vouch that a time is free, so any problem fails the
// reading, and the page then offers nothing. What leaves this module is when, whether
// it is agreed already and which booking of ours it is; never the entries' texts or who made them.
//
// iCloud is several requests away (whose account, where its calendars are, which of them, what is in it), so the
// Worker's instance remembers the calendar's address, and what was in it for a minute. That is good enough to show a
// page; whoever takes a slot for a customer reads the calendar again (`fresh`). A failure is remembered too, so that a page
// many people open does not knock on a door that is shut.
import type { Busy } from './booking/index.ts';
import { bookingOfUid, CalDavProvider, CalendarError, ICLOUD_CALDAV } from './calendars/index.ts';
import type { StudioEvent } from './calendars/index.ts';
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
  account: string;
  url?: string;
  failure?: { until: number; cause: unknown };
  reading?: { at: number; from: number; to: number; busy: Busy[] };
}
// Values only, never a promise: workerd does not let one request wait for what another one started.
let remembered: Remembered | undefined;

/** Forgets the calendar's address and its last reading. For the tests, which share one module. */
export const forgetCalendar = (): void => {
  remembered = undefined;
};

/** The address of the one calendar with that name. Two of a name would leave it to chance which one is read. */
async function addressOf(provider: CalDavProvider, name: string): Promise<string> {
  const found = (await provider.client.discover()).calendars.filter((calendar) => calendar.name === name.trim());
  if (found.length !== 1) throw new CalendarError('not-found', `The account has ${found.length} calendars with the name in STUDIO_CALENDAR.`);
  return found[0]!.url;
}

/** What the booking id of a tour starts with: how its event is told from a session's. */
export const TOUR = 'tour-';

/** An event of ours is not a rehearsal: a session keeps the sessions' distance, a tour none, and neither breaks the day. */
const kindOf = (booking: string | undefined): Busy['kind'] => (booking === undefined ? 'calendar' : booking.startsWith(TOUR) ? 'tour' : 'session');

const accountOf = (binding: CalendarBinding): string => `${binding.username}\n${binding.name}`;
const knownOf = (binding: CalendarBinding): Remembered | undefined => (remembered?.account === accountOf(binding) ? remembered : undefined);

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

/** Everything in the studio's calendar within `[from, to)`. Throws when it cannot be read whole. */
export async function studioBusy(
  binding: CalendarBinding,
  from: number,
  to: number,
  now: number,
  fetch: typeof globalThis.fetch = globalThis.fetch,
  { patience = PATIENCE, fresh = false }: ReadingOptions = {},
): Promise<Busy[]> {
  const account = accountOf(binding);
  const known = knownOf(binding);
  const last = known?.reading;
  if (!fresh && known?.failure && now < known.failure.until) throw known.failure.cause;
  if (!fresh && last && now >= last.at && now - last.at < KEPT && last.from <= from && last.to >= to) return last.busy;

  const provider = providerOf(binding, now, fetch, patience);
  let url = known?.url;
  try {
    url ??= (await addressOf(provider, binding.name));
    const { intervals, problems } = await provider.busy({ id: url, ours: true }, from, to);
    if (problems.length > 0) {
      const kinds = problems.map((problem) => {
        const what = problem.kind === 'unsupported-recurrence' ? `${problem.kind} ${problem.rule}` : problem.kind;
        return `${what}${'eventId' in problem && problem.eventId ? ` (${problem.eventId})` : ''}: ${problem.reason}`;
      });
      throw new CalendarError('protocol', `The calendar was not read whole: ${[...new Set(kinds)].join('; ')}`);
    }
    const busy = intervals.map(({ start, end, eventId, unconfirmed }): Busy => {
      const booking = bookingOfUid(eventId);
      return { start, end, kind: kindOf(booking), ...(unconfirmed && { unconfirmed }), ...(booking !== undefined && { booking }) };
    });
    remembered = { account, url, reading: { at: now, from, to, busy } };
    return busy;
  } catch (cause) {
    // A calendar that is not there may have moved: the next reading looks for it again.
    const gone = cause instanceof CalendarError && cause.kind === 'not-found';
    remembered = { account, ...(!gone && url !== undefined && { url }), failure: { until: now + failureStands(cause), cause } };
    throw cause;
  }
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
  /** Does something at the calendar's address; one that is remembered and no longer good is looked up once more. */
  const at = async <T>(work: (provider: CalDavProvider, calendar: { id: string; ours: true }) => Promise<T>): Promise<T> => {
    const provider = providerOf(binding, now, fetch, WRITE_PATIENCE);
    const url = knownOf(binding)?.url;
    if (url !== undefined) {
      try {
        return await work(provider, { id: url, ours: true });
      } catch (cause) {
        if (!(cause instanceof CalendarError && cause.kind === 'not-found')) throw cause;
      }
    }
    return work(provider, { id: await addressOf(provider, binding.name), ours: true });
  };
  const forgetEntries = (): void => {
    const known = knownOf(binding);
    if (known) remembered = { account: known.account, ...(known.url !== undefined && { url: known.url }) };
  };
  const change = <T>(work: Parameters<typeof at<T>>[0]) => at(work).finally(forgetEntries);
  return {
    write: async (event) => void (await change((provider, calendar) => provider.write(calendar, event))),
    remove: async (bookingId) => {
      const work: Parameters<typeof at<{ removed: boolean }>>[0] = (provider, calendar) => provider.remove(calendar, bookingId);
      const known = knownOf(binding)?.url !== undefined;
      if ((await change(work)).removed || !known) return;
      // Nothing was there. It may be the calendar that is not: one made again under the same name has another address.
      remembered = undefined;
      await change(work);
    },
    has: (bookingId) => at((provider, calendar) => provider.has(calendar, bookingId)),
    read: (from, to) => studioBusy(binding, from, to, now, fetch, { fresh: true }),
  };
}
