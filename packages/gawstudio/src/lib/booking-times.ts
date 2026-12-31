// The times the booking form offers and what each is sold as: the two blocks of a day, or the whole of it, each with
// our technician or, as a rental, without. The script of the page looks a price up by the time that was chosen, so the
// prices, kept by what is sold, are laid out by time; a rental's keys all start with `rental-`.
import type { BOOKED_KINDS, RENTAL } from './server/orders/offers.ts';
import type { PriceRow } from './server/orders/price-list.ts';

export type BookingTime = 'morning' | 'afternoon' | 'day';

const SOLD_AS = { morning: 'block', afternoon: 'block', day: 'day' } as const satisfies Record<BookingTime, (typeof BOOKED_KINDS)[number]>;

/** With our technician, or the studio alone: what the form sends, and what the keys of its prices start with. */
export const WAYS = ['', 'rental-'] as const satisfies readonly ['', typeof RENTAL];
export type Way = (typeof WAYS)[number];

const TIMES = Object.keys(SOLD_AS) as BookingTime[];

/** A time in one of the two ways: what the days say is taken goes by it. */
export type WayTime = `${Way}${BookingTime}`;

/** Why a time cannot be booked: it is not free, or somebody has it and it is not confirmed yet. */
export type Taken = 'taken' | 'pending';

/** The days the studio can be booked on, as the page gets them. Dates are the studio's, `YYYY-MM-DD`. */
export interface BookableDays<Time extends string = WayTime> {
  /** The first and the last day with a time that is free, or would be but for what is not confirmed yet; absent when there is none. */
  from?: string;
  to?: string;
  /** Between them, the days on which some times cannot be booked, which, and why. */
  taken: Record<string, Partial<Record<Time, Taken>>>;
}

/** Those of the days, in order and each with what cannot be booked on it, between the first and the last with a time that can or may be. */
export function openDays<Time extends string>(days: readonly { date: string; taken: Partial<Record<Time, Taken>> }[], times: readonly Time[]): BookableDays<Time> {
  const some = ({ taken }: (typeof days)[number]) => times.some((time) => taken[time] !== 'taken');
  const first = days.findIndex(some);
  if (first < 0) return { taken: {} };
  const open = days.slice(first, days.findLastIndex(some) + 1);
  return {
    from: open[0]!.date,
    to: open.at(-1)!.date,
    taken: Object.fromEntries(open.filter(({ taken }) => Object.keys(taken).length > 0).map(({ date, taken }) => [date, taken])),
  };
}

type Rows = Readonly<Record<string, PriceRow[]>>;

/** The ways the studio is sold in any of the lists. */
export const waysSold = (lists: readonly { rows: Rows }[]): Way[] => WAYS.filter((way) => lists.some(({ rows }) => TIMES.some((time) => rows[way + SOLD_AS[time]])));

/** The times with a price in any of the lists, in either way; one without is not offered at all. */
export const timesSold = (lists: readonly { rows: Rows }[]): BookingTime[] => TIMES.filter((time) => WAYS.some((way) => lists.some(({ rows }) => rows[way + SOLD_AS[time]])));

/** A list's rows by time, and whatever else is in them (the prices before a choice) as it was. */
export const rowsByTime = (rows: Rows): Record<string, PriceRow[]> => {
  const sold = new Set<string>(WAYS.flatMap((way) => TIMES.map((time) => way + SOLD_AS[time])));
  const rest = Object.entries(rows).filter(([key]) => !sold.has(key));
  return Object.fromEntries([...rest, ...WAYS.flatMap((way) => TIMES.flatMap((time): [string, PriceRow[]][] => (rows[way + SOLD_AS[time]] ? [[way + time, rows[way + SOLD_AS[time]]!]] : [])))]);
};
