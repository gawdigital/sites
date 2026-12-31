// The admin's page of the calendars that block bookings beside the studio's own: which of the account's calendars block
// what. Built as `recording.ts`: one form, one revision, and each input checks the request before anything else. Only a
// calendar of the account, or one that already blocks something, can be saved, so a form cannot name another.
import { fail, redirect } from '@sveltejs/kit';

import { CALENDARS } from '../../admin.ts';
import { BLOCKABLE, BlockingRepository, MAX_BLOCKING } from '../db/index.ts';
import type { Blockable, BlockingCalendar } from '../db/index.ts';
import type { CalendarBinding } from '../platform.ts';
import { otherCalendars } from '../studio-calendar.ts';
import { admitted as checked, revisionOf } from './access.ts';
import type { AdminDeps, AdminEvent as Event } from './access.ts';

export interface CalendarsDeps extends AdminDeps {
  calendar(): Promise<CalendarBinding | undefined>;
}

/** The input that says a calendar blocks a service. */
export const blockField = (id: string, service: Blockable): string => `block:${id}:${service}`;

/** A calendar to choose from: one of the account's, or one that blocks something and is no longer there. */
export interface OfferedCalendar extends BlockingCalendar {
  /** What it blocks is closed until it is unticked or comes back, since nobody can tell what is in it. */
  gone: boolean;
  fields: { service: Blockable; field: string }[];
}

/** Whether the account's calendars could be listed: `unset` when the site has no calendar at all. */
export type Listing = 'listed' | 'failed' | 'unset';

export interface CalendarsData {
  /** The studio's own calendar, which blocks everything; none when the site has no calendar. */
  studio?: string;
  calendars: OfferedCalendar[];
  /** Those that block something now. */
  blocking: BlockingCalendar[];
  listing: Listing;
  max: number;
  revision: number;
  done: boolean;
}

/** Why nothing was saved: too many calendars, one that the account does not have (or that could not be checked), or another editor. */
export interface CalendarsFailure {
  reason: 'many' | 'unknown' | 'conflict';
  /** The ticked inputs, by name. */
  typed: string[];
  /** The form's own revision, where it still holds (see `page.ts`). */
  revision?: number;
}

const failure = (status: 400 | 409, data: CalendarsFailure) => fail(status, data);

/** What the form ticks, by calendar. Anything that is no input of it is left out. */
function tickedIn(form: FormData): Map<string, Blockable[]> {
  const ticked = new Map<string, Blockable[]>();
  for (const name of new Set(form.keys())) {
    const [, id, service] = /^block:(.+):([a-z]+)$/s.exec(name) ?? [];
    const known = BLOCKABLE.find((each) => each === service);
    if (id !== undefined && known) ticked.set(id, [...(ticked.get(id) ?? []), known]);
  }
  return ticked;
}

export function calendarsPage(deps: CalendarsDeps) {
  const admitted = async (event: Event) => new BlockingRepository(await checked(deps, event));

  const account = async (): Promise<{ studio?: string; listing: Listing; found: { id: string; name: string }[] }> => {
    const binding = await deps.calendar();
    if (!binding) return { listing: 'unset', found: [] };
    try {
      return { studio: binding.name, listing: 'listed', found: await otherCalendars(binding, deps.now(), deps.fetch as typeof fetch) };
    } catch (cause) {
      console.error('admin: the calendars could not be listed', cause);
      return { studio: binding.name, listing: 'failed', found: [] };
    }
  };

  return {
    async load(event: Event): Promise<CalendarsData> {
      const repository = await admitted(event);
      const [{ calendars: blocking, revision }, { studio, listing, found }] = await Promise.all([repository.read(), account()]);
      const servicesOf = (id: string) => blocking.find((calendar) => calendar.id === id)?.services ?? [];
      const lost = blocking.filter(({ id }) => !found.some((calendar) => calendar.id === id));
      const offered = [...found.map((calendar) => ({ ...calendar, services: servicesOf(calendar.id), gone: false })), ...lost.map((calendar) => ({ ...calendar, gone: listing === 'listed' }))];
      return {
        ...(studio === undefined ? {} : { studio }),
        calendars: offered.toSorted((a, b) => a.name.localeCompare(b.name)).map((calendar) => ({ ...calendar, fields: BLOCKABLE.map((service) => ({ service, field: blockField(calendar.id, service) })) })),
        blocking,
        listing,
        max: MAX_BLOCKING,
        revision,
        done: event.url.searchParams.has('done'),
      };
    },

    actions: {
      async save(event: Event) {
        const repository = await admitted(event);
        const form = await event.request.formData();
        const revision = revisionOf(form);
        const ticked = tickedIn(form);
        const typed = [...ticked].flatMap(([id, services]) => services.map((service) => blockField(id, service)));
        if (ticked.size > MAX_BLOCKING) return failure(400, { reason: 'many', typed, revision });

        // Under the name it has now, where the account can be asked.
        const [stored, { found }] = await Promise.all([repository.calendars(), ticked.size > 0 ? account() : { found: [] }]);
        const calendars = [...ticked].flatMap(([id, services]): BlockingCalendar[] => {
          const known = found.find((calendar) => calendar.id === id) ?? stored.find((calendar) => calendar.id === id);
          return known ? [{ id, name: known.name, services }] : [];
        });
        if (calendars.length < ticked.size) return failure(400, { reason: 'unknown', typed, revision });

        const result = await repository.update(revision, calendars);
        if (result.ok) redirect(303, `${CALENDARS}?done`);
        // The page comes back with the revision that is stored now: saved again, what was ticked knowingly replaces it.
        return result.reason === 'conflict' ? failure(409, { reason: 'conflict', typed }) : failure(400, { reason: 'many', typed, revision });
      },
    },
  };
}
