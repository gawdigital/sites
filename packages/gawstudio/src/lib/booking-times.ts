// The times the booking form offers and what each is sold as: the two blocks of a day, or the whole of it. The script
// of the page looks a price up by the time that was chosen, so the prices, kept by what is sold, are laid out by time.
import type { BOOKED_KINDS } from './server/orders/offers.ts';
import type { PriceRow } from './server/orders/price-list.ts';

export type BookingTime = 'morning' | 'afternoon' | 'day';

const SOLD_AS = { morning: 'block', afternoon: 'block', day: 'day' } as const satisfies Record<BookingTime, (typeof BOOKED_KINDS)[number]>;
const TIMES = Object.keys(SOLD_AS) as BookingTime[];

/** Why a time cannot be booked: it is not free, or somebody has it and it is not confirmed yet. */
export type Taken = 'taken' | 'pending';

/** The days a recording can be booked on, as the page gets them. Dates are the studio's, `YYYY-MM-DD`. */
export interface BookableDays {
  /** The first and the last day with a time that is free, or would be but for what is not confirmed yet; absent when there is none. */
  from?: string;
  to?: string;
  /** Between them, the days on which some times cannot be booked, which, and why. */
  taken: Record<string, Partial<Record<BookingTime, Taken>>>;
}

type Rows = Readonly<Record<string, PriceRow[]>>;

/** The times with a price in any of the lists; one without is not offered at all. */
export const timesSold = (lists: readonly { rows: Rows }[]): BookingTime[] => TIMES.filter((time) => lists.some(({ rows }) => rows[SOLD_AS[time]]));

/** A list's rows by time, and whatever else is in them (the price before a choice) as it was. */
export const rowsByTime = ({ block, day, ...rest }: Rows): Record<string, PriceRow[]> => {
  const rows: Rows = { ...(block ? { block } : {}), ...(day ? { day } : {}) };
  return { ...rest, ...Object.fromEntries(TIMES.flatMap((time) => (rows[SOLD_AS[time]] ? [[time, rows[SOLD_AS[time]]!]] : []))) };
};
