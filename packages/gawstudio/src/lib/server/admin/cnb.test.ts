import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { atRate, CNB_DAILY, cnbRate } from './cnb.ts';
import { hintsOf, PRICE_FIELDS } from './form.ts';

const warnings = spyOn(console, 'warn').mockImplementation(() => {});
afterAll(() => warnings.mockRestore());
beforeEach(() => void warnings.mockClear());

const MINUTE = 60_000;
const answer = (rate: unknown = 24.545, more: object = {}) => Response.json({ rates: [{ currencyCode: 'AUD', amount: 1, rate: 15, validFor: '2026-12-29' }, { currencyCode: 'EUR', amount: 1, rate, validFor: '2026-12-29', ...more }] });

/** The rate over a clock and a bank that a test moves. */
function bank(reply: () => Response | Promise<Response> = answer) {
  const state = { now: 0, reply, asked: [] as { url: string; init: unknown }[] };
  const rate = cnbRate({ now: () => state.now, fetch: async (url, init) => (state.asked.push({ url, init }), state.reply()) });
  return { state, rate };
}

describe('the bank’s rate', () => {
  test('is asked for once an hour, with nothing about who asks', async () => {
    const { state, rate } = bank();
    expect(await rate()).toEqual({ rate: 24_545, day: '2026-12-29' });
    state.now = 59 * MINUTE;
    await rate();
    expect(state.asked).toHaveLength(1);
    expect(state.asked[0]!.url).toBe(CNB_DAILY);
    expect(Object.keys(state.asked[0]!.init as object)).toEqual(['signal']);
    state.now = 60 * MINUTE;
    state.reply = () => answer(25);
    expect((await rate())!.rate).toBe(25_000);
  });

  test('is absent after any failure, which is not tried again for five minutes', async () => {
    const broken: (() => Response | Promise<Response>)[] = [
      () => Promise.reject(new TypeError('fetch failed')),
      () => new Response('', { status: 500 }),
      () => new Response('<html>'),
      () => Response.json(null),
      () => Response.json({ rates: [] }),
      () => Response.json({ rates: [null] }),
      () => answer('24.5'),
      () => answer(0),
      () => answer(-1),
      () => answer(24, { amount: 0 }),
      () => answer(24, { validFor: '<b>today</b>' }),
    ];
    for (const reply of broken) {
      const { state, rate } = bank(reply);
      expect(await rate()).toBeUndefined();
      state.now = 4 * MINUTE;
      await rate();
      expect(state.asked).toHaveLength(1);
      state.now = 5 * MINUTE;
      state.reply = answer;
      expect((await rate())!.rate).toBe(24_545);
    }
  });

  test('stays the last known one when the bank stops answering', async () => {
    const { state, rate } = bank();
    await rate();
    state.now = 60 * MINUTE;
    state.reply = () => Promise.reject(new Error('down'));
    expect((await rate())!.rate).toBe(24_545);
  });

  test('is given up on when the bank only keeps the connection open', async () => {
    const rate = cnbRate({ now: () => 0, fetch: (_, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error))) });
    expect(await rate()).toBeUndefined();
  });
});

describe('the hint', () => {
  test('is in whole crowns, or in cents', () => {
    expect(atRate(20_000, 'CZK', 24_545)).toBe(490_900);
    expect(atRate(19_999, 'CZK', 24_545)).toBe(490_900);
    expect(atRate(490_000, 'EUR', 24_545)).toBe(19_963);
  });

  test('is at the field whose counterpart has a price, and nowhere without a rate', () => {
    const values = { 'price:mix:EUR': '200', 'price:mastering:CZK': '2 500', 'price:ai-mix:EUR': 'x' };
    const rate = { rate: 24_545, day: '2026-12-29' };
    expect(hintsOf(values, PRICE_FIELDS, rate)).toEqual({ 'price:mix:CZK': { price: 20_000, here: 490_900 }, 'price:mastering:EUR': { price: 250_000, here: 10_185 } });
    expect(hintsOf(values, PRICE_FIELDS, undefined)).toEqual({});
  });
});
