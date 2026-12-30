// What a price in one currency is in the other by the Czech National Bank's rate: a hint beside the fields of the two
// price lists, and nothing else. No price is ever set or converted by it, so when the bank does not answer in time the
// hint is not there and the admin works as it does with it. The request says nothing about who asks.
import type { Currency } from '../orders/index.ts';
import type { AdminDeps } from './access.ts';

export interface CnbRate {
  /** Crowns for one euro, in thousandths, as the bank publishes them: 24.545 Kč is 24545. */
  rate: number;
  /** The day it was set for, `2026-12-29`. */
  day: string;
}

/** The rates of the last working day; the bank sets them once a day. */
export const CNB_DAILY = 'https://api.cnb.cz/cnbapi/exrates/daily?lang=EN';
const TIMEOUT = 1500;
const KEPT = 3_600_000;
/** After a failure the next page does not wait again at once. */
const KEPT_FAILED = 300_000;

function rateIn(body: unknown): CnbRate | undefined {
  const { rates } = (body ?? {}) as { rates?: { currencyCode?: unknown; amount?: unknown; rate?: unknown; validFor?: unknown }[] };
  const euro = Array.isArray(rates) ? rates.find((each) => each?.currencyCode === 'EUR') : undefined;
  if (!euro || typeof euro.rate !== 'number' || typeof euro.amount !== 'number' || typeof euro.validFor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(euro.validFor)) return undefined;
  const rate = Math.round((euro.rate * 1000) / euro.amount);
  return Number.isSafeInteger(rate) && rate > 0 && rate < 1_000_000 ? { rate, day: euro.validFor } : undefined;
}

/** The rate, asked for once an hour; the last known one when the bank fails, `undefined` when there is none. */
export function cnbRate({ fetch, now }: Pick<AdminDeps, 'fetch' | 'now'>): () => Promise<CnbRate | undefined> {
  let known: CnbRate | undefined;
  let until = 0;
  return async () => {
    if (now() < until) return known;
    try {
      const response = await fetch(CNB_DAILY, { signal: AbortSignal.timeout(TIMEOUT) });
      const rate = response.ok ? rateIn(await response.json()) : undefined;
      if (!rate) throw new Error(`no rate in the answer (${response.status})`);
      known = rate;
      until = now() + KEPT;
    } catch (reason) {
      console.warn(`admin: no rate from the ČNB (${reason instanceof Error ? reason.message : 'unknown'})`);
      until = now() + KEPT_FAILED;
    }
    return known;
  };
}

/** An amount in the other currency by the rate, in minor units: whole crowns, or cents. */
export const atRate = (amount: number, to: Currency, rate: number): number =>
  to === 'CZK' ? Math.floor((2 * amount * rate + 100_000) / 200_000) * 100 : Math.floor((2 * amount * 1000 + rate) / (2 * rate));
