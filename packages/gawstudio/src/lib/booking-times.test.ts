import { expect, test } from 'bun:test';

import { rowsByTime, timesSold, waysSold } from './booking-times.ts';
import type { PriceRow } from './server/orders/price-list.ts';

const rows = (total: number): PriceRow[] => [{ total, net: total, vat: 0, each: total, discounts: [] }];
const [block, day] = [rows(100), rows(200)];

test('either half of the day costs a block, the whole day a day', () => {
  expect(rowsByTime({ block, day, anyone: block })).toEqual({ morning: block, afternoon: block, day, anyone: block });
  expect(rowsByTime({ block, anyone: block })).toEqual({ morning: block, afternoon: block, anyone: block });
});

test('a time is offered when it has a price in one of the currencies, and not at all when it has none', () => {
  expect(timesSold([{ rows: { block } }, { rows: { block, day } }])).toEqual(['morning', 'afternoon', 'day']);
  expect(timesSold([{ rows: { block } }])).toEqual(['morning', 'afternoon']);
  expect(timesSold([{ rows: { day } }])).toEqual(['day']);
  expect(timesSold([])).toEqual([]);
});

test('a rental is laid out by the same times, under keys of its own', () => {
  expect(rowsByTime({ block: day, 'rental-block': block, anyone: day, 'rental-anyone': block })).toEqual({ morning: day, afternoon: day, 'rental-morning': block, 'rental-afternoon': block, anyone: day, 'rental-anyone': block });
  expect(timesSold([{ rows: { block, 'rental-day': day } }])).toEqual(['morning', 'afternoon', 'day']);
});

test('the choice of an engineer is between what is sold', () => {
  expect(waysSold([{ rows: { block } }, { rows: { 'rental-day': day } }])).toEqual(['', 'rental-']);
  expect(waysSold([{ rows: { 'rental-block': block, 'rental-anyone': block } }])).toEqual(['rental-']);
  expect(waysSold([{ rows: { day, anyone: day } }])).toEqual(['']);
});
