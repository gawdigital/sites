// The technician's form, and the price fields every price list of the admin is made of (`recording.ts` has the other):
// what is typed, in the units people use (mixes a week, euros and crowns), to and from what is stored (load units,
// minor units). Numbers are read as text, digit by digit, so no float touches an amount.
import { atRate } from './cnb.ts';
import type { CnbRate } from './cnb.ts';
import type { PriceEntry, TechnicianDetails, TechnicianProblem, TechnicianRecord } from '../db/index.ts';
import { CURRENCIES, STUDIO_RULES } from '../orders/index.ts';
import type { Currency, Prices } from '../orders/index.ts';
import { grossOfNet, netOfGross } from '../shared/money.ts';

/** The form as typed, by field name. */
export type Values = Record<string, string>;

/** What is wrong with a field, by its name; the page words it (`admin.error_…`). */
export type FieldError = 'id_format' | 'id_reserved' | 'id_taken' | 'name_empty' | 'name_long' | 'capacity' | 'position' | 'price' | 'needs_mix';
export type Errors = Record<string, FieldError>;

/** The input of one price, of a service or of a kind of recording. */
export const priceField = (item: string, currency: string): string => `price:${item}:${currency}`;

/** A price input: what it is the price of, and in which of the two lists. */
export interface PriceInput<Item extends string = string> {
  item: Item;
  currency: Currency;
  field: string;
}

/** Every item in every currency, the two of an item side by side. */
export const inputsOf = <Item extends string>(items: readonly Item[]): PriceInput<Item>[] =>
  items.flatMap((item) => (['EUR', 'CZK'] as const satisfies readonly Currency[]).map((currency) => ({ item, currency, field: priceField(item, currency) })));

/** The prices the form asks for, in its order: every service in every currency. */
export const PRICE_FIELDS = inputsOf(STUDIO_RULES.services.map(({ id }) => id));

/** The switch: whether the prices are typed with VAT. One for the whole form, kept with each price. */
export const VAT = 'vat';

const FIELDS = ['id', 'name', 'capacity', 'position', VAT, ...PRICE_FIELDS.map(({ field }) => field)];

/** The known fields of a posted form, as typed. Anything else, a file too, is left out. */
export function valuesOf(form: FormData, fields: readonly string[] = FIELDS): Values {
  return Object.fromEntries(
    fields.map((field) => {
      const value = form.get(field);
      return [field, typeof value === 'string' ? value : ''];
    }),
  );
}

/**
 * A typed number of at most `whole` digits and `decimals` decimals, after a comma or a point, as an integer of the
 * smallest unit: `199,5` with two decimals is 19950. `NaN` when it is anything else; spaces do not matter.
 */
export function unitsOf(text: string, whole: number, decimals: number): number {
  const [, digits, , fraction = ''] = /^(\d+)([.,](\d+))?$/.exec(text.replace(/\s/g, '')) ?? [];
  if (digits === undefined || digits.length > whole || fraction.length > decimals) return Number.NaN;
  return Number(digits + fraction.padEnd(decimals, '0'));
}

/** The other way, for the form: 19950 with two decimals is `199.50`, 6000 with three `6`. */
export function textOf(units: number, decimals: number): string {
  const digits = `${units}`.padStart(decimals + 1, '0');
  const fraction = digits.slice(-decimals);
  return /^0+$/.test(fraction) ? digits.slice(0, -decimals) : `${digits.slice(0, -decimals)}.${decimals === 2 ? fraction : fraction.replace(/0+$/, '')}`;
}

/** The typed prices of a form, one for each field that is not empty; `NaN` for one that cannot be read. */
export const pricesIn = <Item extends string>(values: Values, inputs: readonly PriceInput<Item>[]): { item: Item; currency: Currency; amount: number; withVat?: true }[] =>
  inputs.flatMap(({ item, currency, field }) => {
    const text = values[field] ?? '';
    return text.trim() === '' ? [] : [{ item, currency, amount: unitsOf(text, 7, 2), ...(values[VAT] ? { withVat: true as const } : {}) }];
  });

/** What the typed values say. What cannot be read is `NaN`, which the repository's validation refuses by name. */
export function detailsOf(values: Values): TechnicianDetails {
  const prices = pricesIn(values, PRICE_FIELDS).map(({ item, ...price }): PriceEntry => ({ service: item, ...price }));
  return { name: values.name ?? '', weeklyCapacity: unitsOf(values.capacity ?? '', 4, 3), position: unitsOf(values.position ?? '', 4, 0), prices };
}

/** What a price typed without VAT is with it, and the other way round, as the order pages round it. */
export const otherOf = (amount: number, withVat: boolean): number => (withVat ? netOfGross : grossOfNet)(amount, STUDIO_RULES.vatRateBp);

/** The other amount of every price in the form, by its field; none for one that is empty or cannot be read. */
export function othersOf(values: Values, inputs: readonly PriceInput[] = PRICE_FIELDS): Record<string, number> {
  return Object.fromEntries(
    inputs.flatMap(({ field }) => {
      const amount = unitsOf(values[field] ?? '', 7, 2);
      return amount > 0 ? [[field, otherOf(amount, Boolean(values[VAT]))]] : [];
    }),
  );
}

/** By the field of a price: the other currency's price as typed, and what it is in this one by the bank's rate. */
export type Hints = Record<string, { price: number; here: number }>;

/** The hint at every field whose other currency has a price; none without a rate. Both are typed the same way, so the VAT does not matter. */
export function hintsOf(values: Values, inputs: readonly PriceInput[], rate: CnbRate | undefined): Hints {
  if (!rate) return {};
  return Object.fromEntries(
    inputs.flatMap(({ item, currency, field }) => {
      const price = unitsOf(values[priceField(item, currency === 'CZK' ? 'EUR' : 'CZK')] ?? '', 7, 2);
      return price > 0 ? [[field, { price, here: atRate(price, currency, rate.rate) }]] : [];
    }),
  );
}

/** Prices as they are stored: by item, and in which currencies each was set with VAT. */
export interface StoredPrices {
  prices: Readonly<Record<string, Prices | undefined>>;
  withVat?: Readonly<Record<string, readonly Currency[] | undefined>>;
}

/**
 * Stored prices as the form shows them. The form writes them all one way; were they stored both ways (by hand, in the
 * database), it shows them all with VAT.
 */
export function priceValues({ prices, withVat = {} }: StoredPrices, inputs: readonly PriceInput[]): Values {
  const isGross = ({ item, currency }: PriceInput) => withVat[item]?.includes(currency) ?? false;
  const gross = inputs.some(isGross);
  return {
    ...(gross ? { [VAT]: 'on' } : {}),
    ...Object.fromEntries(
      inputs.map((input) => {
        const amount = prices[input.item]?.[input.currency];
        return [input.field, amount === undefined ? '' : textOf(gross && !isGross(input) ? otherOf(amount, false) : amount, 2)];
      }),
    ),
  };
}

/** The price of an item as a list shows it, both ways, in each currency it has one in; amounts in minor units. */
export interface ListedPrice {
  item: string;
  amounts: { currency: Currency; net: number; gross: number; /** Whether it was typed with VAT. */ withVat: boolean }[];
  /** The currencies it has no price in while it has one in the other: it cannot be ordered in them. */
  missing: Currency[];
}

export function listedPrices({ prices, withVat = {} }: StoredPrices, inputs: readonly PriceInput[]): ListedPrice[] {
  return [...new Set(inputs.map(({ item }) => item))].flatMap((item) => {
    const own = inputs.filter((input) => input.item === item).map(({ currency }) => currency);
    const amounts = own.flatMap((currency) => {
      const amount = prices[item]?.[currency];
      if (amount === undefined) return [];
      const typedGross = withVat[item]?.includes(currency) ?? false;
      const other = otherOf(amount, typedGross);
      return [{ currency, net: typedGross ? other : amount, gross: typedGross ? amount : other, withVat: typedGross }];
    });
    return amounts.length > 0 ? [{ item, amounts, missing: own.filter((currency) => !amounts.some((each) => each.currency === currency)) }] : [];
  });
}

/** A form's price fields in its order: an item with its inputs. */
export const fieldsets = (inputs: readonly PriceInput[]): { item: string; fields: { field: string; currency: string }[] }[] =>
  [...new Set(inputs.map(({ item }) => item))].map((item) => ({ item, fields: inputs.filter((input) => input.item === item).map(({ field, currency }) => ({ field, currency })) }));

/** The input of the rental's deposit in a currency. A deposit is no price: there is no VAT in it. */
export const depositField = (currency: Currency): string => `deposit:${currency}`;
export const DEPOSIT_FIELDS = CURRENCIES.toReversed().map((currency) => ({ currency, field: depositField(currency) }));

/** The typed deposits, one for each field that is not empty; `NaN` for one that cannot be read. */
export const depositIn = (values: Values): { currency: Currency; amount: number }[] =>
  DEPOSIT_FIELDS.flatMap(({ currency, field }) => (values[field]?.trim() ? [{ currency, amount: unitsOf(values[field], 7, 2) }] : []));

export const depositValues = (deposit: Prices): Values =>
  Object.fromEntries(DEPOSIT_FIELDS.map(({ currency, field }) => [field, deposit[currency] === undefined ? '' : textOf(deposit[currency], 2)]));

/** A stored technician as the form shows them. */
export function valuesFrom(technician: TechnicianRecord): Values {
  return {
    id: technician.id,
    name: technician.name,
    capacity: textOf(technician.weeklyCapacity, 3),
    position: `${technician.position}`,
    ...priceValues(technician, PRICE_FIELDS),
  };
}

/** The repository's problems, each at its field. */
export function errorsOf(problems: readonly TechnicianProblem[]): Errors {
  return Object.fromEntries(
    problems.map((problem): [string, FieldError] => {
      switch (problem.field) {
        case 'id':
          return ['id', `id_${problem.code}`];
        case 'name':
          return ['name', `name_${problem.code}`];
        case 'weeklyCapacity':
          return ['capacity', 'capacity'];
        case 'position':
          return ['position', 'position'];
        case 'price':
          return [priceField(problem.service, problem.currency), problem.code === 'needs-mix' ? 'needs_mix' : 'price'];
      }
    }),
  );
}

