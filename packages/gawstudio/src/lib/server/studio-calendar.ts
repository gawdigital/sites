// What the studio's shared calendar says is taken, for the page that offers the times of a recording. Read only.
//
// Every entry takes its time, also a tentative one, one not yet accepted and one marked "free"; only a cancelled one
// does not. A calendar that could not be read in full cannot vouch that a time is free, so any problem fails the
// reading, and the page then offers nothing. What leaves this module is when, and whether
// it is agreed already; never the entries' texts or who made them.
//
// iCloud is several requests away (whose account, where its calendars are, which of them, what is in it), so the
// Worker's instance remembers the calendar's address, and what was in it for a minute. That is good enough to show a
// page; whoever holds a slot for a customer reads the calendar again (`BookingContext`), not from here.
import type { Busy } from './booking/index.ts';
import { CalDavProvider, CalendarError, ICLOUD_CALDAV, isOurUid } from './calendars/index.ts';
import type { CalendarBinding } from './platform.ts';

/** How long a reading is shown again. */
const KEPT = 60_000;
/** How long the page waits for iCloud, all its requests together. */
const PATIENCE = 6_000;

interface Remembered {
  account: string;
  url: string;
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

/** Everything in the studio's calendar within `[from, to)`. Throws when it cannot be read whole. */
export async function studioBusy(binding: CalendarBinding, from: number, to: number, now: number, fetch: typeof globalThis.fetch = globalThis.fetch): Promise<Busy[]> {
  const account = `${binding.username}\n${binding.name}`;
  const known = remembered?.account === account ? remembered : undefined;
  const last = known?.reading;
  if (last && now >= last.at && now - last.at < KEPT && last.from <= from && last.to >= to) return last.busy;

  const signal = AbortSignal.timeout(PATIENCE);
  const provider = new CalDavProvider({
    fetch: ((input: string, init?: RequestInit) => fetch(input, { ...init, signal })) as typeof globalThis.fetch,
    account: { serverUrl: ICLOUD_CALDAV, username: binding.username, password: binding.password },
    now: () => now,
  });
  try {
    const url = known?.url ?? (await addressOf(provider, binding.name));
    const { intervals, problems } = await provider.busy({ id: url, ours: true }, from, to);
    if (problems.length > 0) {
      const kinds = problems.map((problem) => (problem.kind === 'unsupported-recurrence' ? `${problem.kind} ${problem.rule}: ${problem.reason}` : `${problem.kind}: ${problem.reason}`));
      throw new CalendarError('protocol', `The calendar was not read whole: ${[...new Set(kinds)].join('; ')}`);
    }
    // A session we wrote is a session, not a rehearsal: it keeps the sessions' distance and does not break the day.
    const busy = intervals.map(({ start, end, eventId, unconfirmed }): Busy => ({ start, end, kind: isOurUid(eventId) ? 'session' : 'calendar', ...(unconfirmed && { unconfirmed }) }));
    remembered = { account, url, reading: { at: now, from, to, busy } };
    return busy;
  } catch (cause) {
    // The calendar may have moved: the next reading looks for it again.
    forgetCalendar();
    throw cause;
  }
}
