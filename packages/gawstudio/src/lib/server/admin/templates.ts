// The discounts people ask for, as the form starts with them (`?new=…`). Every value can be changed before it is
// added; what a template sets is what makes it that kind of discount, and a number that is only an example.
import { addDays, instantOf, localDateOf } from '../booking/time.ts';
import type { DiscountDetails } from '../db/index.ts';
import { TIME_ZONE } from '../orders/dates.ts';
import type { DiscountNames } from '../orders/index.ts';

export const TEMPLATES = ['campaign', 'offer', 'coupon', 'personal', 'customer', 'quantity', 'bundle', 'first'] as const;
export type Template = (typeof TEMPLATES)[number];

/** Without the letters and digits that are taken for one another. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** A code nobody can guess: ten characters of 31 are about 49 bits. */
export function randomCode(): string {
  const letters: string[] = [];
  while (letters.length < 10) for (const byte of crypto.getRandomValues(new Uint8Array(16))) if (byte < 248 && letters.length < 10) letters.push(ALPHABET[byte % 31]!);
  return `${letters.slice(0, 5).join('')}-${letters.slice(5).join('')}`;
}

const percent = (rateBp: number) => ({ value: { kind: 'percent', rateBp } }) as const;
const named = (cs: string, en: string, de: string): { names: DiscountNames } => ({ names: { cs, en, de } });

export function templateOf(template: Template, now: number): DiscountDetails {
  /** The start of the day in two weeks: the campaign's last day is the one before. */
  const end = instantOf(addDays(localDateOf(now, TIME_ZONE), 15), 0, TIME_ZONE);
  const plain = {
    application: 'automatic',
    audience: 'everyone',
    customers: [],
    validFrom: now,
    services: ['mix', 'mastering'],
    requires: [],
    firstOrder: false,
    stackable: false,
  } as const;
  switch (template) {
    case 'campaign':
      return { ...plain, ...named('Akce', 'Special offer', 'Aktion'), ...percent(2000), validTo: end };
    case 'offer':
      return { ...plain, ...named('Časově omezená nabídka', 'Limited time offer', 'Zeitlich begrenztes Angebot'), ...percent(1500), application: 'offer', validTo: end };
    case 'coupon':
      return { ...plain, ...named('Slevový kód', 'Discount code', 'Rabattcode'), ...percent(1000), application: 'code', code: randomCode(), customerLimit: 1 };
    case 'personal':
      return { ...plain, ...named('Sleva pro tebe', 'A discount for you', 'Ein Rabatt für dich'), ...percent(1000), application: 'code', code: randomCode(), audience: 'customers', customerLimit: 1, totalLimit: 1 };
    case 'customer':
      return { ...plain, ...named('Sleva pro stálé zákazníky', 'Regular customer discount', 'Stammkundenrabatt'), ...percent(1000), audience: 'customers' };
    case 'quantity':
      return { ...plain, ...named('Množstevní sleva', 'Quantity discount', 'Mengenrabatt'), value: { kind: 'tiers', tiers: [{ minTracks: 5, rateBp: 500 }, { minTracks: 10, rateBp: 1000 }] }, stackable: true };
    case 'bundle':
      return { ...plain, ...named('Mix a mastering dohromady', 'Mix and mastering together', 'Mix und Mastering zusammen'), ...percent(1000), requires: ['mix', 'mastering'] };
    case 'first':
      return { ...plain, ...named('Sleva na první objednávku', 'First order discount', 'Rabatt auf die erste Bestellung'), ...percent(1000), application: 'offer', firstOrder: true, customerLimit: 1 };
  }
}
