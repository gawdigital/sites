import { describe, expect, test } from 'bun:test';

import { conditionsText, momentText, valueText } from './discount-text.ts';
import type { Discount } from './server/orders/discounts.ts';
import cs from './translations/cs.json';
import de from './translations/de.json';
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
    expect(plain(valueText({ value: { kind: 'amount', amounts: { CZK: 20_000 } } }, 'cs'))).toBe('−200,00 Kč');
    expect(plain(valueText({ value: { kind: 'amount', amounts: { CZK: 20_000, EUR: 900 } } }, 'cs'))).toBe('−200,00 Kč / −9,00 €');
    expect(valueText({ value: { kind: 'tiers', tiers: [] } }, 'cs')).toBe('');
  });

  test('the one currency it is for, when it is not for both', () => {
    const texts = (over: Partial<Discount>) => conditionsText({ ...base, ...over }, words(cs), 'cs').filter((text) => text.startsWith('Jen na'));
    expect(texts({ value: { kind: 'amount', amounts: { EUR: 900 } } })).toEqual(['Jen na objednávky v EUR']);
    expect(texts({ minAmount: { CZK: 100_000 } })).toEqual(['Jen na objednávky v CZK']);
    expect(texts({ value: { kind: 'amount', amounts: { CZK: 20_000, EUR: 900 } } })).toEqual([]);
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
      'Does not combine with any other discount',
    ]);
    expect(conditionsText(all, words(cs), 'cs')).toHaveLength(texts.length);
  });

  test('a discount that applies alone goes with a quantity one at most, and a quantity one that does with none', () => {
    const last = (value: Discount['value'], stackable: boolean) => conditionsText({ ...base, value, stackable }, words(en), 'en').at(-1);
    const tiers = { kind: 'tiers', tiers: [{ minTracks: 5, rateBp: 500 }] } as const;
    expect(last(base.value, false)).toBe('Combines with the quantity discount at most');
    expect(last(tiers, false)).toBe('Does not combine with any other discount');
    for (const value of [base.value, tiers]) expect(last(value, true)).toBe('For: Mix');
  });

  test('one song and one order are said as one, in every language', () => {
    const one = { ...base, value: { kind: 'tiers', tiers: [{ minTracks: 1, rateBp: 300 }, { minTracks: 2, rateBp: 500 }] } as const, minTracks: 1, totalLimit: 1 };
    const of = (tree: object, locale: string, over: Partial<Discount> = {}) => conditionsText({ ...one, ...over }, words(tree), locale).map(plain);
    expect(of(en, 'en')).toEqual(['1 song or more: 3% off', '2 songs or more: 5% off', 'For: Mix', 'Number of songs: 1 or more', 'For one order in total']);
    expect(of(cs, 'cs')).toEqual(['Od 1 skladby: sleva 3 %', 'Od 2 skladeb: sleva 5 %', 'Na: Mix', 'Počet skladeb: od 1', 'Celkem jen na jednu objednávku']);
    expect(of(de, 'de')).toEqual(['Ab 1 Song: 3 % Rabatt', 'Ab 2 Songs: 5 % Rabatt', 'Für: Mix', 'Anzahl der Songs: ab 1', 'Insgesamt nur für eine Bestellung']);
    // Czech has another form for 2 to 4 than from 5 on.
    expect([3, 50].map((totalLimit) => of(cs, 'cs', { totalLimit }).at(-1))).toEqual(['Celkový počet objednávek se slevou: 3', 'Celkový počet objednávek se slevou: 50']);
  });

  test('an end is on the studio’s clock, and one at midnight is the day before', () => {
    expect(plain(momentText(Date.parse('2026-07-31T22:00:00Z'), 'cs', true))).toBe('31. července 2026');
    expect(plain(momentText(Date.parse('2026-07-31T22:00:00Z'), 'cs'))).toBe('1. srpna 2026');
    expect(plain(momentText(Date.parse('2026-07-31T10:30:00Z'), 'cs', true))).toBe('31. července 2026 v 12:30');
  });
});
