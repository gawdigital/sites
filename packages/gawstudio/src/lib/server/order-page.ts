// The pages that name a price, the two orders and the booking of a recording: what the service offers right now and
// what it comes to for this visitor in each of the two price lists, read from the database on every request, so a change in the admin shows at once and the page and the checkout go by one
// calculation; and the action of the field for a discount's code.
import { localeOf } from '@gaw/i18n/locale.ts';
import { fail, redirect } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';

import { DiscountRepository } from './db/index.ts';
import { laterDelivery } from './delivery.ts';
import { take } from './discount-cookie.ts';
import { asSold, CURRENCIES, isOpenTo, isPublic, offerOf, priceListOf, soldIn, STUDIO_RULES, withLowest } from './orders/index.ts';
import type { Currency, Discount, PagedService, PriceList } from './orders/index.ts';
import { codeLimiter } from './platform.ts';
import { keptAs, reading, visitorOf } from './visitor.ts';

export interface OrderPageData {
  /** What it comes to in each currency somebody offers it in; empty when nobody does. */
  lists: PriceList[];
  /** The currency the page starts in: crowns on the Czech page, euros on the others, unless there is no price in it. */
  currency: Currency;
  /** Who offers it in either currency, in catalogue order, and whether they prepare the tracks too; nobody for a recording. */
  engineers: { id: string; name: string; prepares: boolean }[];
  /** The discounts open to the visitor that can take from it, in either currency. */
  discounts: Discount[];
  /** The discounts the visitor has taken that still run, for another service too. */
  taken: Discount[];
  /** When a mix or a mastering is done if its sources arrive today, only when blocked days make that later than usual. `YYYY-MM-DD`. */
  delivery?: string;
}

export const orderPage =
  (service: PagedService) =>
  async ({ setHeaders, cookies, url }: Pick<RequestEvent, 'setHeaders' | 'cookies' | 'url'>): Promise<OrderPageData> => {
    const data = await reading(async (db): Promise<OrderPageData> => {
      const later = service === 'recording' ? undefined : laterDelivery(db, service, Date.now());
      const { catalogue, buyer } = await visitorOf(db, cookies);
      const offers = service === 'recording' ? [] : CURRENCIES.map((currency) => offerOf(catalogue, service, currency));
      const lists = await Promise.all(
        CURRENCIES.map((currency) => priceListOf(catalogue, service, currency, buyer))
          .filter(({ rows }) => Object.keys(rows).length > 0)
          // What was before is read only when there is a discount to compare with it.
          .map(async (prices) => (prices.discounts.some(isPublic) ? withLowest(prices, service, { ...(await new DiscountRepository(db).past(prices.currency)), rules: STUDIO_RULES }, buyer.now) : prices)),
      );
      const usual: Currency = localeOf(url.pathname) === 'cs' ? 'CZK' : 'EUR';
      const sold = soldIn(catalogue);
      const delivery = await later;
      return {
        lists,
        currency: lists.some(({ currency }) => currency === usual) ? usual : (lists[0]?.currency ?? usual),
        engineers: catalogue.technicians.flatMap(({ id, name }) => {
          const own = offers.flatMap(({ engineers }) => engineers.filter((engineer) => engineer.id === id));
          return own.length > 0 ? [{ id, name, prepares: own.some(({ prepared }) => prepared !== undefined) }] : [];
        }),
        discounts: catalogue.discounts.filter(({ id }) => lists.some(({ discounts }) => discounts.some((discount) => discount.id === id))),
        taken: catalogue.discounts.flatMap((discount) => (buyer.unlocked?.includes(discount.id) && isOpenTo(discount, buyer) ? (asSold(discount, sold) ?? []) : [])),
        ...(delivery === undefined ? {} : { delivery }),
      };
    });
    setHeaders(keptAs(cookies));
    return data;
  };

/** Why a code was not taken. One answer for a code that is wrong and one that no longer applies: a guess learns nothing. */
export interface CodeFailure {
  code: 'unknown' | 'rate' | 'failed';
}

/** Takes the discount a typed code stands for. The code itself goes no further than this. */
export async function codeAction({ request, cookies, url }: Pick<RequestEvent, 'request' | 'cookies' | 'url'>) {
  const no = (status: 400 | 429 | 503, code: CodeFailure['code']) => fail(status, { code } satisfies CodeFailure);
  const limiter = await codeLimiter();
  if (!limiter) {
    // Without the limit a code could be guessed: none is taken.
    console.error('order page: the Worker has no rate limit binding "CODE_LIMITER"');
    return no(503, 'failed');
  }
  if (!(await limiter.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' })).success) return no(429, 'rate');

  const typed = (await request.formData()).get('code');
  const id = await reading(async (db) => {
    const found = typeof typed === 'string' ? await new DiscountRepository(db).byCode(typed) : undefined;
    if (found === undefined) return undefined;
    const { catalogue, buyer } = await visitorOf(db, cookies);
    const discount = catalogue.discounts.find((each) => each.id === found);
    return discount && asSold(discount, soldIn(catalogue)) && isOpenTo(discount, { ...buyer, unlocked: [found] }) ? found : undefined;
  });
  if (id === undefined) return no(400, 'unknown');
  take(cookies, { code: id });
  // The producers' link stays what it was: the page starts without our technician.
  redirect(303, `${url.pathname}${url.searchParams.has('rental') ? '?rental' : ''}#discounts`);
}
