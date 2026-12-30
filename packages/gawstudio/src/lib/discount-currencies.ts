// Shared by the pages that word a discount and by what prices one, so it is outside `server/`.
import type { Discount } from './server/orders/discounts.ts';
import type { Currency } from './server/shared/money.ts';

/** The currencies an order can be in for the discount to apply: those its fixed amount and its least amount are set in. */
export const appliesIn = ({ value, minAmount }: Pick<Discount, 'value' | 'minAmount'>): Currency[] =>
  (['CZK', 'EUR'] as const satisfies readonly Currency[]).filter((currency) => (value.kind !== 'amount' || value.amounts[currency] !== undefined) && (!minAmount || minAmount[currency] !== undefined));
