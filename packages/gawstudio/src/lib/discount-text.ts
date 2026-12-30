// A discount in words, for the pages that show one: what it takes off and everything it asks for. The words are the
// `discount` section of the base strings, the numbers and dates the page language's own.
import type { Discount, DiscountedService } from './server/orders/discounts.ts';
import type { get } from './translations/index.ts';

type Translate = ReturnType<typeof get>['t'];

const TIME_ZONE = 'Europe/Prague';

/** Amounts are in minor units, a hundred to the euro and to the crown. */
export const moneyText = (amount: number, currency: string, locale: string): string => new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount / 100);

export const rateText = (rateBp: number, locale: string): string => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(rateBp / 10_000);

/** What it takes off, `−10 %`; empty for tiers, whose every step is one of the conditions. */
export function valueText({ value }: Pick<Discount, 'value'>, locale: string): string {
  if (value.kind === 'tiers') return '';
  return `−${value.kind === 'percent' ? rateText(value.rateBp, locale) : moneyText(value.amount, 'CZK', locale)}`;
}

/** A moment on the studio's wall clock; an end at midnight is told as the day before, which is the last one. */
export function momentText(at: number, locale: string, end = false): string {
  const midnight = new Intl.DateTimeFormat('en-GB', { timeStyle: 'short', timeZone: TIME_ZONE }).format(at) === '00:00';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', ...(midnight ? {} : { timeStyle: 'short' }), timeZone: TIME_ZONE }).format(midnight && end ? at - 1 : at);
}

export const serviceText = (service: DiscountedService, t: Translate): string => t(service === 'mix' || service === 'mastering' || service === 'recording' ? `common.${service}` : `discount.${service}`);

/** What must be met, one condition a line. */
export function conditionsText(discount: Omit<Discount, 'active'>, t: Translate, locale: string): string[] {
  const { value, services, requires, minTracks, minAmount, customerLimit, totalLimit } = discount;
  const names = (list: readonly DiscountedService[]) => list.map((service) => serviceText(service, t));
  const least = Object.entries(minAmount ?? {}).map(([currency, amount]) => moneyText(amount, currency, locale));
  return [
    ...(value.kind === 'tiers' ? value.tiers.map((tier) => t(tier.minTracks === 1 ? 'discount.tier_one' : 'discount.tier', { count: tier.minTracks, percent: rateText(tier.rateBp, locale) })) : []),
    t('discount.services', { services: names(services).join(', ') }),
    ...(value.kind === 'amount' ? [t('discount.czk')] : []),
    ...(minTracks === undefined ? [] : [t('discount.songs', { count: minTracks })]),
    ...(least.length ? [t('discount.amount', { amount: least.join(` ${t('discount.or')} `) })] : []),
    ...(requires.length ? [t('discount.together', { services: names(requires).join(' + ') })] : []),
    ...(discount.firstOrder ? [t('discount.first_order')] : []),
    ...(discount.audience === 'customers' ? [t('discount.customers')] : []),
    ...(discount.validTo === undefined ? [] : [t('discount.until', { day: momentText(discount.validTo, locale, true) })]),
    // A first order is one order: a limit of one adds nothing to it.
    ...(customerLimit === undefined || (discount.firstOrder && customerLimit === 1) ? [] : [t('discount.per_customer', { count: customerLimit })]),
    ...(totalLimit === undefined ? [] : [totalLimit === 1 ? t('discount.total_one') : t('discount.total', { count: totalLimit })]),
    ...(discount.stackable ? [] : [t(value.kind === 'tiers' ? 'discount.alone_tiers' : 'discount.alone')]),
  ];
}
