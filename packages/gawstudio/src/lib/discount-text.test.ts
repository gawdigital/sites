import { describe, expect, test } from 'bun:test';

import { conditionsText, momentText, valueText } from './discount-text.ts';
import type { Discount } from './server/orders/discounts.ts';
import cs from './translations/cs.json';
import en from './translations/en.json';

/** The strings as the page's `t` gives them. */
const words = (tree: object) => ((key: string, params: Record<string, unknown> = {}) => {
  const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);
  if (typeof text !== 'string') throw new Error(`no string ${key}`);
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => `${params[name]}`);
}) as never;
/** Without the narrow and the no-break spaces of `Intl`. */
const plain = (text: string) => text.replace(/[\u00A0\u202F]/g, ' ');

const base: Discount = { id: 'x', names: { en: '', de: '', cs: '' }, value: { kind: 'percent', rateBp: 1250 }, application: 'offer', audience: 'everyone', validFrom: 0, services: ['mix'], requires: [], firstOrder: false, stackable: true, active: true };

describe('a discount in words', () => {
  test('its value', () => {
    expect(plain(valueText(base, 'cs'))).toBe('−12,5 %');
    expect(plain(valueText({ value: { kind: 'amount', amount: 20_000 } }, 'cs'))).toBe('−200,00 Kč');
    expect(valueText({ value: { kind: 'tiers', tiers: [] } }, 'cs')).toBe('');
  });

  test('every condition, and only those it has', () => {
    expect(conditionsText(base, words(en), 'en')).toEqual(['For: Mix']);
    const all: Discount = {
      ...base,
      value: { kind: 'tiers', tiers: [{ minTracks: 3, rateBp: 300 }] },
      services: ['mix', 'ai-mix', 'recording'],
      requires: ['mix', 'mastering'],
      minTracks: 2,
      minAmount: { CZK: 100_000, EUR: 4_000 },
      firstOrder: true,
      audience: 'customers',
      validTo: Date.parse('2027-02-01T00:00:00+01:00'),
      customerLimit: 2,
      totalLimit: 50,
      stackable: false,
    };
    const texts = conditionsText(all, words(en), 'en').map(plain);
    expect(texts).toEqual([
      '3 songs or more: 3% off',
      'For: Mix, AI Mix, Recording',
      'Number of songs: 2 or more',
      'Order of at least CZK 1,000.00 or €40.00 with VAT',
      'When ordered together: Mix + Mastering',
      'For a new customer’s first order; we check it when you order',
      'Only for the customer it was given to; we check it when you order',
      'Until January 31, 2027',
      'Uses per customer: 2',
      'For the first 50 orders only',
      'Combines with the quantity discount only',
    ]);
    expect(conditionsText(all, words(cs), 'cs')).toHaveLength(texts.length);
  });

  test('an end is on the studio’s clock, and one at midnight is the day before', () => {
    expect(plain(momentText(Date.parse('2026-07-31T22:00:00Z'), 'cs', true))).toBe('31. července 2026');
    expect(plain(momentText(Date.parse('2026-07-31T22:00:00Z'), 'cs'))).toBe('1. srpna 2026');
    expect(plain(momentText(Date.parse('2026-07-31T10:30:00Z'), 'cs', true))).toBe('31. července 2026 v 12:30');
  });
});
