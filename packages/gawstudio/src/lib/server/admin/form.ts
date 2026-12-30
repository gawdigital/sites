// The technician's form: what is typed, in the units people use (mixes a week, euros and crowns), to and from what
// is stored (load units, minor units). Numbers are read as text, digit by digit, so no float touches an amount.
import type { PriceEntry, TechnicianDetails, TechnicianProblem, TechnicianRecord } from '../db/index.ts';
import { STUDIO_RULES } from '../orders/index.ts';
import type { Currency } from '../orders/index.ts';
import { grossOfNet, netOfGross } from '../shared/money.ts';

/** The form as typed, by field name. */
export type Values = Record<string, string>;

/** What is wrong with a field, by its name; the page words it (`admin.error_…`). */
export type FieldError = 'id_format' | 'id_reserved' | 'id_taken' | 'name_empty' | 'name_long' | 'capacity' | 'position' | 'price' | 'needs_mix';
export type Errors = Record<string, FieldError>;

/** The input of one price. */
export const priceField = (service: string, currency: string): string => `price:${service}:${currency}`;

/** The prices the form asks for, in its order: every service in every currency. */
export const PRICE_FIELDS: readonly { service: string; currency: Currency; field: string }[] = STUDIO_RULES.services.flatMap(({ id }) =>
  (['EUR', 'CZK'] as const satisfies readonly Currency[]).map((currency) => ({ service: id, currency, field: priceField(id, currency) })),
);

/** The switch: whether the prices are typed with VAT. One for the whole form, kept with each price. */
export const VAT = 'vat';

const FIELDS = ['id', 'name', 'capacity', 'position', VAT, ...PRICE_FIELDS.map(({ field }) => field)];

/** The known fields of a posted form, as typed. Anything else, a file too, is left out. */
export function valuesOf(form: FormData): Values {
  return Object.fromEntries(
    FIELDS.map((field) => {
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

/** What the typed values say. What cannot be read is `NaN`, which the repository's validation refuses by name. */
export function detailsOf(values: Values): TechnicianDetails {
  const prices = PRICE_FIELDS.flatMap(({ service, currency, field }): PriceEntry[] => {
    const text = values[field] ?? '';
    return text.trim() === '' ? [] : [{ service, currency, amount: unitsOf(text, 7, 2), ...(values[VAT] ? { withVat: true } : {}) }];
  });
  return { name: values.name ?? '', weeklyCapacity: unitsOf(values.capacity ?? '', 4, 3), position: unitsOf(values.position ?? '', 4, 0), prices };
}

/** What a price typed without VAT is with it, and the other way round, as the order pages round it. */
export const otherOf = (amount: number, withVat: boolean): number => (withVat ? netOfGross : grossOfNet)(amount, STUDIO_RULES.vatRateBp);

/** The other amount of every price in the form, by its field; none for one that is empty or cannot be read. */
export function othersOf(values: Values): Record<string, number> {
  return Object.fromEntries(
    PRICE_FIELDS.flatMap(({ field }) => {
      const amount = unitsOf(values[field] ?? '', 7, 2);
      return amount > 0 ? [[field, otherOf(amount, Boolean(values[VAT]))]] : [];
    }),
  );
}

/**
 * A stored technician as the form shows them. The form writes all their prices one way; were they stored both ways
 * (by hand, in the database), it shows them all with VAT.
 */
export function valuesFrom(technician: TechnicianRecord): Values {
  const isGross = (service: string, currency: Currency) => technician.withVat?.[service]?.includes(currency) ?? false;
  const withVat = PRICE_FIELDS.some(({ service, currency }) => isGross(service, currency));
  return {
    id: technician.id,
    name: technician.name,
    capacity: textOf(technician.weeklyCapacity, 3),
    position: `${technician.position}`,
    ...(withVat ? { [VAT]: 'on' } : {}),
    ...Object.fromEntries(
      PRICE_FIELDS.map(({ service, currency, field }) => {
        const amount = technician.prices[service]?.[currency];
        return [field, amount === undefined ? '' : textOf(withVat && !isGross(service, currency) ? otherOf(amount, false) : amount, 2)];
      }),
    ),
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

