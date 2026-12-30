<script lang="ts">
  // A service's second page: the form that books a recording session or orders a mix or mastering, beside where the
  // studio is or what a listener says, and how it works. The fields are the shared form spec's (`@gaw/ui`). Until bookings, orders and
  // payments exist (issue #29) the form is only drawn, as it will be once they do. Its button is disabled meanwhile,
  // with the form given no method or action: sent, it would put the name, e-mail and note in the page's URL and
  // look as if something had gone out. Wiring the form means dropping `disabled` and giving it its endpoint.
  // An order page's engineers, prices and discounts come from the database (`order`), with the request. Every price it
  // can show is worked out there, for each engineer and number of songs, by what charges the order; the script here
  // only looks one up.
  import { localeOf } from '@gaw/i18n/locale.ts';
  import Field from '@gaw/ui/Field.svelte';
  import Select from '@gaw/ui/Select.svelte';
  import TextArea from '@gaw/ui/TextArea.svelte';
  import { FIELDS, script } from '@gaw/ui/scripts.ts';
  import { page } from '$app/state';

  import Card from './Card.svelte';
  import { moneyText, rateText } from './discount-text.ts';
  import DiscountCard from './DiscountCard.svelte';
  import HowCard from './HowCard.svelte';
  import MapCard from './MapCard.svelte';
  import Shell from './Shell.svelte';
  import type { ANYONE } from './server/orders/catalogue.ts';
  import type { CodeFailure, OrderPageData } from './server/order-page.ts';
  import { FORM_STYLES, type Service } from './site.ts';
  import { get } from './translations/index.ts';

  let { name, how, image, order, refused }: { name: Service; /** The picture behind the steps. */ how: string; /** The picture behind the listener's words. */ image?: string; /** What the service offers and for how much: an order page's. */ order?: OrderPageData; /** Why the last discount code was not taken. */ refused?: CodeFailure['code'] } = $props();

  const { t } = get();
  /** Nobody chosen: whose row has the lowest price. */
  const anyone: typeof ANYONE = 'anyone';
  const locale = $derived(localeOf(page.url.pathname));
  const ordered = $derived(name === 'recording' ? undefined : name);
  const offer = $derived(order?.offer);
  const action = $derived(t(offer ? 'common.order_now' : 'common.book_now'));
  const empty = $derived(t('form.required_empty'));
  const times = $derived((['morning', 'afternoon'] as const).map((value) => ({ value, label: t(`form.${value}`) })));
  const songs = Array.from({ length: 10 }, (_, i) => ({ value: `${i + 1}`, label: `${i + 1}` }));
  /** The lowest price of one song, which the page starts with. */
  const first = $derived(order?.prices.rows[anyone]?.[0]);
  const money = (amount: number) => moneyText(amount, order?.prices.currency ?? 'EUR', locale);
  const rate = $derived(rateText(order?.prices.vatRateBp ?? 0, locale));
  /** The discounts beside the order: those open to the visitor here, and any other they have taken. */
  const discounts = $derived(order ? [...order.prices.discounts, ...order.taken.filter(({ id }) => !order.prices.discounts.some((each) => each.id === id))] : []);
  // Without a script the price stays the lowest one; with it, it follows the engineer, the switch and the songs, and
  // the switch can be used only with an engineer who prepares the tracks too. `{}` stands for an amount in a text.
  const PRICE = `(function(c){var f=document.querySelector('.cform'),e=f.elements,s=f.querySelector('.fsum'),n=new Intl.NumberFormat(c.locale,{style:'currency',currency:c.currency});function m(a){return n.format(a/100)}function q(k){return s.querySelector(k)}function put(k,t){q(k).textContent=t}function u(){var id=e.engineer.value||c.anyone,p=e.preprocess;if(p){p.disabled=!c.prepared[id];if(p.disabled)p.checked=false}var r=(p&&p.checked?c.prepared:c.rows)[id][e.tracks.value-1];put('.fprice',e.engineer.value?m(r.total):c.from.replace('{}',m(r.total)));put('.fvat',c.vat.replace('{}',m(r.net)).replace('{}',m(r.vat)));put('.feach',c.each.replace('{}',m(r.each)));q('.fwas').hidden=r.before===undefined;put('.fwas s',m(r.before||0));[].forEach.call(s.querySelectorAll('.fcuts li'),function(l){var d=r.discounts.filter(function(x){return x.id===l.dataset.id})[0];l.hidden=!d;l.lastElementChild.textContent=d?'\u2212'+m(d.amount):''});q('.flow').hidden=r.lowest===undefined;put('.flow',c.lowest.replace('{}',m(r.lowest||0)))}f.addEventListener('change',u);u()})`;
  const config = $derived(
    order &&
      first &&
      JSON.stringify({
        locale,
        currency: order.prices.currency,
        anyone,
        rows: order.prices.rows,
        prepared: order.prices.prepared,
        from: t('form.from', { price: '{}' }),
        vat: t('form.with_vat', { net: '{}', percent: rate, vat: '{}' }),
        each: t('form.each', { price: '{}' }),
        lowest: t('form.lowest', { price: '{}' }),
      }).replace(/</g, '\\u003c'),
  );
</script>

<svelte:head>{@html FORM_STYLES}</svelte:head>

<Shell name={`${name}_action`} title={t(`${name}.action_title`)} description={t(`${name}.action_description`)} claim={t(`${name}.claim`)} tabs={{ info: name, action: `${name}_action`, label: action }}>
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
          {#if order && offer}
            <h2 class="big">{t('form.order')}</h2>
            <p>{t(`common.${name}_text`)}</p>
            {#if first}
              <Select label={t('form.engineer')} name="engineer" options={offer.engineers.map((e) => ({ value: e.id, label: e.name }))} placeholder={t('form.choose_option')} status={empty} />
              {#if offer.engineers.some((e) => e.prepared !== undefined)}
                <label class="fsw"><input type="checkbox" name="preprocess" /><span class="sw" aria-hidden="true"></span><span><b>{t('form.preprocess')}</b>{t('form.preprocess_text')}</span></label>
              {/if}
              <Select label={t('form.tracks')} name="tracks" options={songs} placeholder="–" value="1" status={empty} />
              <!-- The files themselves come after the payment (issue #46), on the order's own page. -->
              <p class="help">{t('form.upload')}</p>
              <TextArea label={t('form.notes')} name="note" rows={4} maxlength={2000} required={false} status={empty} />
              <!-- The price with VAT is the one that counts; what it is made of is under it. -->
              <div class="fsum" aria-live="polite" aria-atomic="true">
                <p class="fwas" hidden={first.before === undefined}>{t('form.before')} <s>{first.before === undefined ? '' : money(first.before)}</s></p>
                <ul class="fcuts">
                  {#each order.prices.discounts as { id, names } (id)}
                    {@const cut = first.discounts.find((each) => each.id === id)}
                    <li data-id={id} hidden={!cut}><span>{names[locale as 'en']}</span> <span>{cut ? `−${money(cut.amount)}` : ''}</span></li>
                  {/each}
                </ul>
                <p class="fprice">{t('form.from', { price: money(first.total) })}</p>
                <p class="fvat">{t('form.with_vat', { net: money(first.net), percent: rate, vat: money(first.vat) })}</p>
                <p class="feach">{t('form.each', { price: money(first.each) })}</p>
                <p class="flow" hidden={first.lowest === undefined}>{first.lowest === undefined ? '' : t('form.lowest', { price: money(first.lowest) })}</p>
              </div>
            {:else}
              <!-- Nobody offers the service at the moment: there is no price to name and nothing to fill in. -->
              <p><strong>{t('form.unavailable')}</strong></p>
            {/if}
          {:else}
            <h2>{t('form.when')}</h2>
            <div class="frow">
              <Field label={t('form.date')} name="date" type="date" status={empty} />
              <Select label={t('form.time')} name="time" options={times} placeholder={t('form.choose_time')} status={empty} />
            </div>
            <h2>{t('form.details')}</h2>
            <Field label={t('form.name')} name="name" autocomplete="name" status={empty} />
            <div class="frow">
              <Field label={t('form.email')} name="email" type="email" autocomplete="email" pattern="[^@\s]+@[^@\s]+\.[^@\s]+" title="name@example.com" status={empty} />
              <Field label={t('form.phone')} name="phone" type="tel" autocomplete="tel" required={false} status={empty} />
            </div>
            <TextArea label={t('form.note')} name="note" rows={4} maxlength={2000} required={false} status={empty} />
          {/if}
          <!-- Disabled until the form is wired (issue #29): nothing can be sent, by the button or by Enter. -->
          {#if !offer || first}<button class="btn" type="submit" disabled>{offer ? t('form.add_to_cart') : action}</button>{/if}
        </form>
      </div>
    </Card>
    {#if order && first}<DiscountCard {discounts} taken={order.taken.map(({ id }) => id)} {locale} {refused} order={1} />{/if}
  {/snippet}
</Shell>
{@html script(FIELDS, { FILLED: t('form.filled'), INVALID: t('form.not_valid'), EMPTY: empty })}
{#if config}{@html `<script>${PRICE}(${config})</`+`script>`}{/if}
