<script lang="ts">
  // A service's second page: the form that books a recording session or orders a mix or mastering, beside where the
  // studio is or what a listener says, and how it works. The fields are the shared form spec's (`@gaw/ui`). Until bookings, orders and
  // payments exist (issue #29) the form is only drawn, as it will be once they do. Its button is disabled meanwhile,
  // with the form given no method or action: sent, it would put the name, e-mail and note in the page's URL and
  // look as if something had gone out. Wiring the form means dropping `disabled` and giving it its endpoint.
  // The engineers, prices and discounts come from the database (`order`), with the request. Every price the page can show
  // is worked out there, for each currency, engineer and number of songs, or for a block and a day of recording, by what
  // charges the order; the script here only looks one up. Crowns and euros are two price lists, never converted: the visitor chooses one of them, and
  // the choice is kept in this browser for the next page.
  import { localeOf, pathOf } from '@gaw/i18n/locale.ts';
  import Field from '@gaw/ui/Field.svelte';
  import Select from '@gaw/ui/Select.svelte';
  import TextArea from '@gaw/ui/TextArea.svelte';
  import { FIELDS, script } from '@gaw/ui/scripts.ts';
  import { page } from '$app/state';

  import { rowsByTime, timesSold, waysSold, type BookableDays, type Taken, type Way } from './booking-times.ts';
  import Card from './Card.svelte';
  import { DAY_TIMES } from './day-times.ts';
  import { moneyText, rateText } from './discount-text.ts';
  import DiscountCard from './DiscountCard.svelte';
  import HowCard from './HowCard.svelte';
  import MapCard from './MapCard.svelte';
  import { ORDER_PRICE } from './order-price.ts';
  import Shell from './Shell.svelte';
  import type { ANYONE } from './server/orders/catalogue.ts';
  import type { Prices } from './server/orders/money.ts';
  import type { PriceRow } from './server/orders/price-list.ts';
  import type { CodeFailure, OrderPageData } from './server/order-page.ts';
  import { FORM_STYLES, PAGES, type Service } from './site.ts';
  import { get } from './translations/index.ts';

  let { name, how, image, order, days, deposit = {}, refused }: { name: Service; /** The picture behind the steps. */ how: string; /** The picture behind the listener's words. */ image?: string; /** What the service offers and for how much. */ order: OrderPageData; /** When a recording can be booked; absent when that could not be read. */ days?: BookableDays; /** What is held on the card for the rental, by currency. */ deposit?: Prices; /** Why the last discount code was not taken. */ refused?: CodeFailure['code'] } = $props();

  const { t } = get();
  /** Nobody chosen: whose row has the lowest price. */
  const anyone: typeof ANYONE = 'anyone';
  const locale = $derived(localeOf(page.url.pathname));
  const ordered = $derived(name === 'recording' ? undefined : name);
  const action = $derived(t(ordered ? 'common.order_now' : 'common.book_now'));
  const empty = $derived(t('form.required_empty'));
  /** The times a recording can be booked for. */
  const times = $derived(ordered ? [] : timesSold(order.lists).map((value) => ({ value, label: t(`form.${value}`) })));
  /** With our technician or without: what is sold, and which of them the page starts with (`?rental` is the producers' link). */
  const ways = $derived(ordered ? [] : waysSold(order.lists));
  const rental = $derived(!ordered && page.url.searchParams.has('rental'));
  const way = $derived(ways.length > 1 && !rental ? '' : (ways.at(-1) ?? ''));
  const songs = Array.from({ length: 10 }, (_, i) => ({ value: `${i + 1}`, label: `${i + 1}` }));
  /** The first and the last day to book; none when everything is taken. */
  const open = $derived(days?.from && days.to ? { from: days.from, to: days.to, taken: days.taken } : undefined);
  const dayText = (date: string, style: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' }) => new Intl.DateTimeFormat(locale, { ...style, timeZone: 'UTC' }).format(new Date(`${date}T00:00Z`));
  /** What cannot be booked, for that reason, in words: all that says so where no script runs. */
  const listed = (reason: Taken, way: Way) =>
    Object.entries(open?.taken ?? {})
      .flatMap(([date, taken]) => {
        const own = times.filter(({ value }) => taken[`${way}${value}`] === reason);
        const short = dayText(date, { day: 'numeric', month: 'numeric' });
        return own.length === 0 ? [] : own.length === times.length ? [short] : [`${short} (${own.map(({ label }) => label).join(', ')})`];
      })
      .join('; ')
      // The sentence around it ends with a full stop of its own.
      .replace(/\.$/, '');
  /** The same for each way that is sold; once and without its name when it does not matter which. */
  const lists = (reason: Taken) => {
    const each = (ways.length > 0 ? ways : ([''] as const)).map((way) => ({ list: listed(reason, way), label: t(way ? 'form.without_engineer' : 'form.with_engineer') }));
    return each.every(({ list }) => list === each[0]!.list) ? [each[0]!.list] : each.filter(({ list }) => list).map(({ list, label }) => `${label}: ${list}`);
  };
  /** The deposit in every currency that has one; none while the rental is not sold. */
  const deposits = $derived(ways.includes('rental-') ? order.lists.flatMap(({ currency }) => (deposit[currency] === undefined ? [] : [moneyText(deposit[currency], currency, locale)])) : []);
  /** The price list the page starts with; none when nobody offers the service. */
  const list = $derived(order.lists.find(({ currency }) => currency === order.currency));
  /** The lowest price, of one song or of a session, which the page starts with. */
  const first = $derived((list?.rows[way + anyone] ?? list?.rows[anyone] ?? list?.rows[`rental-${anyone}`])?.[0]);
  const money = (amount: number) => moneyText(amount, list?.currency ?? 'EUR', locale);
  const rate = $derived(rateText(list?.vatRateBp ?? 0, locale));
  /** The discounts beside the order: those open to the visitor here, and any other they have taken. */
  const discounts = $derived([...order.discounts, ...order.taken.filter(({ id }) => !order.discounts.some((each) => each.id === id))]);
  // Without a script the price stays the lowest one in the page's currency, so the choice of the other one is hidden.
  const only = (currency: string) => t('form.only_in', { currency });
  const lowest = $derived(ordered ? 'form.lowest' : 'form.lowest_session');
  const config = $derived(
    first &&
      JSON.stringify({
        locale,
        currency: order.currency,
        anyone,
        lists: Object.fromEntries(order.lists.map(({ currency, rows, prepared }) => [currency, { rows: ordered ? rows : rowsByTime(rows), prepared }])),
        only: { CZK: only('EUR'), EUR: only('CZK') },
        unsold: t('form.unsold'),
        from: t('form.from', { price: '{}' }),
        vat: t('form.with_vat', { net: '{}', percent: rate, vat: '{}' }),
        each: t('form.each', { price: '{}' }),
        lowest: t(lowest, { price: '{}' }),
      }).replace(/</g, '\\u003c'),
  );
  const daysConfig = $derived(
    first && open && JSON.stringify({ locale, days: open, taken: t('form.taken'), pending: t('form.pending'), full: t('form.day_full', { day: '{}' }), held: t('form.day_held', { day: '{}' }), none: t('form.no_dates'), range: t('form.day_range', { from: dayText(open.from), to: dayText(open.to) }) }).replace(/</g, '\\u003c'),
  );
</script>

<svelte:head>{@html FORM_STYLES}</svelte:head>

{#snippet currencies()}
  {#if order.lists.length > 1}
    <fieldset class="fcur" hidden>
      <legend>{t('form.currency')}</legend>
      {#each order.lists as { currency } (currency)}<label><input type="radio" name="currency" value={currency} checked={currency === order.currency} /><span>{currency}</span></label>{/each}
    </fieldset>
  {/if}
{/snippet}
{#snippet price(first: PriceRow)}
  <!-- The price with VAT is the one that counts; what it is made of is under it. -->
  <div class="fsum" aria-live="polite" aria-atomic="true">
    <p class="fwas" hidden={first.before === undefined}>{t('form.before')} <s>{first.before === undefined ? '' : money(first.before)}</s></p>
    <ul class="fcuts">
      {#each order.discounts as { id, names } (id)}
        {@const cut = first.discounts.find((each) => each.id === id)}
        <li data-id={id} hidden={!cut}><span>{names[locale as 'en']}</span> <span>{cut ? `−${money(cut.amount)}` : ''}</span></li>
      {/each}
    </ul>
    <p class="fprice">{t('form.from', { price: money(first.total) })}</p>
    <p class="fvat">{t('form.with_vat', { net: money(first.net), percent: rate, vat: money(first.vat) })}</p>
    {#if ordered}<p class="feach">{t('form.each', { price: money(first.each) })}</p>{/if}
    <p class="flow" hidden={first.lowest === undefined}>{first.lowest === undefined ? '' : t(lowest, { price: money(first.lowest) })}</p>
  </div>
{/snippet}

<Shell name={`${name}_action`} title={t(`${name}.action_title`)} description={t(`${name}.action_description`)} claim={t(`${name}.claim`)} tabs={{ info: name, action: `${name}_action`, label: action }} query={rental ? '?rental' : ''}>
  {#snippet left()}
    {#if ordered && image}
      <Card {image} eager order={3}>
        <blockquote class="quote"><p>❝ {t(`${ordered}.quote`)}</p><footer>– {t(`${ordered}.quote_by`)}</footer></blockquote>
      </Card>
    {:else}
      <MapCard order={3} />
    {/if}
    <!-- On a phone it follows the form at once; the words or the map come last. -->
    <HowCard {name} image={how} order={2} />
  {/snippet}
  {#snippet right()}
    <Card free order={1}>
      <!-- The fields' script finds the form by this id. -->
      <div class="fg" id="contact" style="align-self:stretch">
        <form class="cform">
          {#if ordered}
            <h2 class="big">{t('form.order')}</h2>
            <p>{t(`common.${name}_text`)}</p>
            {#if first}
              {@render currencies()}
              <Select label={t('form.engineer')} name="engineer" options={order.engineers.map((e) => ({ value: e.id, label: e.name }))} placeholder={t('form.choose_option')} status={empty} />
              {#if order.engineers.some((e) => e.prepares)}
                <label class="fsw"><input type="checkbox" name="preprocess" /><span class="sw" aria-hidden="true"></span><span><b>{t('form.preprocess')}</b>{t('form.preprocess_text')}</span></label>
              {/if}
              <Select label={t('form.tracks')} name="tracks" options={songs} placeholder="–" value="1" status={empty} />
              <!-- The files themselves come after the payment (issue #46), on the order's own page. -->
              <p class="help">{t('form.upload')}</p>
              {#if order.delivery}<p class="help">{t(`form.later_${ordered}`, { day: dayText(order.delivery) })}</p>{/if}
              <TextArea label={t('form.notes')} name="note" rows={4} maxlength={2000} required={false} status={empty} />
              {@render price(first)}
            {/if}
          {:else if first}
            {#if ways.length > 1}
              <fieldset class="fcur fway">
                <legend>{t('form.way')}</legend>
                {#each ways as value (value)}<label><input type="radio" name="rental" {value} checked={value === way} /><span>{t(value ? 'form.without_engineer' : 'form.with_engineer')}</span></label>{/each}
              </fieldset>
              <p class="help">{t('form.way_text')}</p>
              {@const [engineer, without] = [list?.rows[anyone]?.[0], list?.rows[`rental-${anyone}`]?.[0]]}
              <!-- The price below follows the choice only with a script. -->
              {#if engineer && without}<noscript><p class="help">{t('form.way_prices', { with: money(engineer.total), without: money(without.total) })}</p></noscript>{/if}
            {:else if way}
              <input type="hidden" name="rental" value={way} />
              <p class="help">{t('form.way_text')}</p>
            {/if}
            <h2>{t('form.when')}</h2>
            {#if open}
              <Field label={t('form.date')} name="date" type="date" min={open.from} max={open.to} status={empty} />
              <p class="help fday" id="fday" aria-live="polite"></p>
              <!-- All three stay in sight: one that is taken says so, one not confirmed yet is hatched. -->
              <fieldset class="ftimes">
                <legend>{t('form.time')}</legend>
                {#each times as { value, label } (value)}<label><input type="radio" name="time" {value} required /><span><b>{label}</b> <small></small></span></label>{/each}
              </fieldset>
              <noscript>
                {#each lists('taken').filter(Boolean) as list (list)}<p class="help">{t('form.taken_list', { list })}</p>{/each}
                {#each lists('pending').filter(Boolean) as list (list)}<p class="help">{t('form.pending_list', { list })}</p>{/each}
              </noscript>
            {:else}
              <!-- Nothing to choose from. Once the form is wired, its button stays disabled here. -->
              <p><strong>{t(days ? 'form.no_dates' : 'form.dates_failed')}</strong></p>
            {/if}
            <h2>{t('form.details')}</h2>
            <Field label={t('form.name')} name="name" autocomplete="name" status={empty} />
            <div class="frow">
              <Field label={t('form.email')} name="email" type="email" autocomplete="email" pattern="[^@\s]+@[^@\s]+\.[^@\s]+" title="name@example.com" status={empty} />
              <Field label={t('form.phone')} name="phone" type="tel" autocomplete="tel" required={false} status={empty} />
            </div>
            <TextArea label={t('form.note')} name="note" rows={4} maxlength={2000} required={false} status={empty} />
            {@render currencies()}
            {@render price(first)}
            <!-- Out of sight only while our technician is chosen. -->
            {#if deposits.length > 0}<p class="help fdep">{t('form.deposit', { amount: new Intl.ListFormat(locale, { type: 'disjunction' }).format(deposits) })}</p>{/if}
          {/if}
          {#if !first}
            <!-- The service is not sold at the moment: there is no price to name and nothing to fill in. -->
            <p><strong>{t('form.unavailable')}</strong></p>
          {/if}
          <!-- Disabled until the form is wired (issue #29): nothing can be sent, by the button or by Enter. -->
          {#if first}<button class="btn" type="submit" disabled>{ordered ? t('form.add_to_cart') : action}</button>{/if}
          {#if !ordered}<a class="ln tour" href={pathOf(PAGES.tour.route, locale)}>{t('common.tour')}</a>{/if}
        </form>
      </div>
    </Card>
    {#if first}<DiscountCard {discounts} taken={order.taken.map(({ id }) => id)} {locale} {refused} {rental} order={1} />{/if}
  {/snippet}
</Shell>
{@html script(FIELDS, { FILLED: t('form.filled'), INVALID: t('form.not_valid'), EMPTY: empty })}
{#if config}{@html `<script>${ORDER_PRICE}(${config})</`+`script>`}{/if}
{#if daysConfig}{@html `<script>${DAY_TIMES}(${daysConfig})</`+`script>`}{/if}
