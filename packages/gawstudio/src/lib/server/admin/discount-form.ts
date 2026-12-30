// The discount's form: what is typed, in per cent, crowns, euros and the studio's wall clock, to and from what is
// stored (basis points, minor units, epoch ms). One form has the fields of every kind of discount; those that the
// chosen kind does not have are not read, whatever is in them.
import { normaliseEmail } from '../auth/index.ts';
import { instantOf, isLocalDate, isWallTime, localDateOf, MINUTE, minutesOf, wallMinutesOf } from '../booking/time.ts';
import { normaliseCode } from '../db/index.ts';
import type { DiscountDetails, DiscountProblem, DiscountRecord } from '../db/index.ts';
import { TIME_ZONE } from '../orders/dates.ts';
import { APPLICATIONS, AUDIENCES, CURRENCIES, DISCOUNTED_SERVICES, MOST_TRACKS } from '../orders/index.ts';
import type { Currency, DiscountValue } from '../orders/index.ts';
import { textOf, unitsOf } from './form.ts';
import type { Values } from './form.ts';

export const KINDS = ['percent', 'tiers', 'amount'] as const satisfies readonly DiscountValue['kind'][];

/** The inputs of the tiers: one for each number of tracks a customer can choose. */
export const TIERS: readonly { tracks: number; field: string }[] = Array.from({ length: MOST_TRACKS }, (_, i) => ({ tracks: i + 1, field: `tier:${i + 1}` }));

export const serviceField = (service: string): string => `service:${service}`;
export const requiredField = (service: string): string => `requires:${service}`;
/** The input of an amount in one currency: `amount_czk`. */
const currencyField = (name: string, currency: string): string => `${name}_${currency.toLowerCase()}`;

const FIELDS = [
  ...['name_cs', 'name_en', 'name_de', 'kind', 'rate', 'amount_czk', 'amount_eur', 'application', 'code', 'audience', 'customers', 'from', 'to'],
  ...['min_tracks', 'min_czk', 'min_eur', 'first_order', 'customer_limit', 'total_limit', 'stackable'],
  ...TIERS.map(({ field }) => field),
  ...DISCOUNTED_SERVICES.flatMap((service) => [serviceField(service), requiredField(service)]),
];

/** What is wrong with a field; the page words it (`discounts.error_…`). `at` is the part of it that is wrong. */
export interface FieldProblem {
  error: 'name_empty' | 'name_long' | 'rate' | 'amount' | 'tiers_empty' | 'tiers' | 'code_format' | 'code_taken' | 'application_fixed' | 'offer_chosen' | 'customers_empty' | 'customers_long' | 'customers_format' | 'time' | 'order' | 'services' | 'count' | 'first_automatic' | 'requires_never' | 'songs_never' | 'min_missing';
  at?: string;
}
export type FieldProblems = Record<string, FieldProblem>;

/** The known fields of a posted form, as typed. */
export function discountValuesOf(form: FormData): Values {
  return Object.fromEntries(
    FIELDS.map((field) => {
      const value = form.get(field);
      return [field, typeof value === 'string' ? value : ''];
    }),
  );
}

/** A moment as the browser writes it, `2027-02-01T00:00`, on the studio's wall clock; `NaN` when it is none. */
export function momentOf(text: string): number {
  const [date = '', time = '', ...rest] = text.trim().split('T');
  const minutes = time.slice(0, 5);
  // A browser may add the seconds; nothing here starts or ends within a minute.
  if (rest.length > 0 || !isLocalDate(date) || !isWallTime(minutes) || !/^(:\d{2}(\.\d+)?)?$/.test(time.slice(5))) return Number.NaN;
  return instantOf(date, minutesOf(minutes), TIME_ZONE);
}

/** The other way, for the input. */
export function wallClockOf(at: number): string {
  const minutes = wallMinutesOf(at, TIME_ZONE);
  const two = (n: number) => `${n}`.padStart(2, '0');
  return `${localDateOf(at, TIME_ZONE)}T${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** The addresses in a text, one a line or with commas between; one that is none stays as typed, to be refused. */
const addressesIn = (text: string): string[] => [...new Set(text.split(/[\s,;]+/).filter((part) => part !== '').map((part) => normaliseEmail(part) ?? part))];

const oneOf = <T extends string>(known: readonly T[], value: string | undefined): T | undefined => known.find((each) => each === value);

/**
 * What the typed values say; `undefined` when a choice is none of those the form gives. What cannot be read is `NaN`,
 * which the repository's validation refuses by name.
 */
export function discountDetailsOf(values: Values): DiscountDetails | undefined {
  const text = (field: string) => (values[field] ?? '').trim();
  const optional = <T>(field: string, read: (typed: string) => T): T | undefined => (text(field) === '' ? undefined : read(text(field)));
  const count = (typed: string) => unitsOf(typed, 7, 0);
  const price = (typed: string) => unitsOf(typed, 7, 2);
  const perCurrency = (name: string): Partial<Record<Currency, number>> =>
    Object.fromEntries(CURRENCIES.flatMap((currency) => (text(currencyField(name, currency)) === '' ? [] : [[currency, price(text(currencyField(name, currency)))]])));
  const kind = oneOf(KINDS, text('kind'));
  const application = oneOf(APPLICATIONS, text('application'));
  const audience = oneOf(AUDIENCES, text('audience'));
  if (!kind || !application || !audience) return undefined;

  const value: DiscountValue =
    kind === 'percent'
      ? { kind, rateBp: unitsOf(text('rate'), 3, 2) }
      : kind === 'amount'
        ? { kind, amounts: perCurrency('amount') }
        : { kind, tiers: TIERS.flatMap(({ tracks, field }) => (text(field) === '' ? [] : [{ minTracks: tracks, rateBp: unitsOf(text(field), 3, 2) }])) };
  const validTo = optional('to', momentOf);
  const [minTracks, customerLimit, totalLimit] = [optional('min_tracks', count), optional('customer_limit', count), optional('total_limit', count)];
  const minAmount = perCurrency('min');
  return {
    names: { cs: text('name_cs'), en: text('name_en'), de: text('name_de') },
    value,
    application,
    ...(application === 'code' ? { code: normaliseCode(text('code')) } : {}),
    audience,
    customers: audience === 'customers' ? addressesIn(text('customers')) : [],
    // No start is from the beginning of time.
    validFrom: optional('from', momentOf) ?? 0,
    ...(validTo === undefined ? {} : { validTo }),
    services: DISCOUNTED_SERVICES.filter((service) => values[serviceField(service)]),
    requires: DISCOUNTED_SERVICES.filter((service) => values[requiredField(service)]),
    ...(minTracks === undefined ? {} : { minTracks }),
    ...(Object.keys(minAmount).length === 0 ? {} : { minAmount }),
    firstOrder: Boolean(values.first_order),
    ...(customerLimit === undefined ? {} : { customerLimit }),
    ...(totalLimit === undefined ? {} : { totalLimit }),
    stackable: Boolean(values.stackable),
  };
}

/** A discount as the form shows it: a stored one, or what a template starts with. */
export function discountValuesFrom(discount: DiscountDetails | DiscountRecord): Values {
  const { names, value, minAmount = {} } = discount;
  const number = (n: number | undefined) => (n === undefined ? '' : `${n}`);
  const price = (n: number | undefined) => (n === undefined ? '' : textOf(n, 2));
  const rate = (rateBp: number) => textOf(rateBp, 2);
  const ticked = (yes: boolean, field: string): Values => (yes ? { [field]: 'on' } : {});
  return {
    name_cs: names.cs,
    name_en: names.en,
    name_de: names.de,
    kind: value.kind,
    ...(value.kind === 'percent' ? { rate: rate(value.rateBp) } : {}),
    ...(value.kind === 'amount' ? { amount_czk: price(value.amounts.CZK), amount_eur: price(value.amounts.EUR) } : {}),
    ...(value.kind === 'tiers' ? Object.fromEntries(value.tiers.map((tier) => [`tier:${tier.minTracks}`, rate(tier.rateBp)])) : {}),
    application: discount.application,
    code: discount.code ?? '',
    audience: discount.audience,
    customers: discount.customers.join('\n'),
    from: discount.validFrom < MINUTE ? '' : wallClockOf(discount.validFrom),
    to: discount.validTo === undefined ? '' : wallClockOf(discount.validTo),
    ...Object.assign({}, ...discount.services.map((service) => ticked(true, serviceField(service)))),
    ...Object.assign({}, ...discount.requires.map((service) => ticked(true, requiredField(service)))),
    min_tracks: number(discount.minTracks),
    min_czk: price(minAmount.CZK),
    min_eur: price(minAmount.EUR),
    ...ticked(discount.firstOrder, 'first_order'),
    customer_limit: number(discount.customerLimit),
    total_limit: number(discount.totalLimit),
    ...ticked(discount.stackable, 'stackable'),
  };
}

/** The repository's problems, each at its field; of several at one field the first. */
export function fieldProblemsOf(problems: readonly DiscountProblem[]): FieldProblems {
  const found: FieldProblems = {};
  for (const { field, code, at } of problems) {
    const [name, error] = ((): [string, FieldProblem['error']] => {
      switch (field) {
        case 'names':
          return [`name_${at}`, code === 'long' ? 'name_long' : 'name_empty'];
        case 'rate':
          return ['rate', 'rate'];
        // None at all is said at the first.
        case 'amount':
          return [currencyField('amount', at ?? 'CZK'), 'amount'];
        case 'tiers':
          return ['tiers', code === 'empty' ? 'tiers_empty' : code === 'never' ? 'songs_never' : 'tiers'];
        case 'code':
          return ['code', code === 'taken' ? 'code_taken' : 'code_format'];
        case 'application':
          return ['application', code === 'never' ? 'offer_chosen' : 'application_fixed'];
        case 'customers':
          return ['customers', code === 'empty' ? 'customers_empty' : code === 'long' ? 'customers_long' : 'customers_format'];
        case 'validFrom':
          return ['from', 'time'];
        case 'validTo':
          return ['to', code === 'order' ? 'order' : 'time'];
        case 'services':
          return ['services', 'services'];
        case 'requires':
          return ['requires', 'requires_never'];
        case 'firstOrder':
          return ['first_order', 'first_automatic'];
        case 'minTracks':
          return ['min_tracks', code === 'never' ? 'songs_never' : 'count'];
        case 'minAmount':
          return [currencyField('min', at ?? 'CZK'), code === 'never' ? 'min_missing' : 'amount'];
        case 'customerLimit':
          return ['customer_limit', 'count'];
        case 'totalLimit':
          return ['total_limit', 'count'];
      }
    })();
    found[name] ??= { error, ...(field === 'customers' && at !== undefined ? { at } : {}) };
  }
  return found;
}
