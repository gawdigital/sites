<script lang="ts">
  // A service's second page: the form that books a recording session or orders a mix or mastering, beside where the
  // studio is or what a listener says, and how it works. The fields are the shared form spec's (`@gaw/ui`). Until bookings, orders and
  // payments exist (issue #29) the form is only drawn, as it will be once they do. Its button is disabled meanwhile,
  // with the form given no method or action: sent, it would put the name, e-mail and note in the page's URL and
  // look as if something had gone out. Wiring the form means dropping `disabled` and giving it its endpoint.
  // An order page's engineers and prices come from the database (`offer`), with the request.
  import { localeOf } from '@gaw/i18n/locale.ts';
  import Field from '@gaw/ui/Field.svelte';
  import Select from '@gaw/ui/Select.svelte';
  import TextArea from '@gaw/ui/TextArea.svelte';
  import { FIELDS, script } from '@gaw/ui/scripts.ts';
  import { page } from '$app/state';

  import Card from './Card.svelte';
  import HowCard from './HowCard.svelte';
  import MapCard from './MapCard.svelte';
  import Shell from './Shell.svelte';
  import type { Offer } from './server/orders/offers.ts';
  import { FORM_STYLES, type Service } from './site.ts';
  import { get } from './translations/index.ts';

  let { name, how, image, offer }: { name: Service; /** The picture behind the steps. */ how: string; /** The picture behind the listener's words. */ image?: string; /** What the service offers: an order page's. */ offer?: Offer } = $props();

  const { t } = get();
  const locale = $derived(localeOf(page.url.pathname));
  const ordered = $derived(name === 'recording' ? undefined : name);
  const action = $derived(t(offer ? 'common.order_now' : 'common.book_now'));
  const empty = $derived(t('form.required_empty'));
  const times = $derived((['morning', 'afternoon'] as const).map((value) => ({ value, label: t(`form.${value}`) })));
  const songs = Array.from({ length: 10 }, (_, i) => ({ value: `${i + 1}`, label: `${i + 1}` }));
  // Amounts are in minor units, a hundred to the euro and to the crown.
  const price = $derived(offer?.from === undefined ? undefined : new Intl.NumberFormat(locale, { style: 'currency', currency: offer.currency }).format(offer.from / 100));
  // Without a script the price stays the lowest one; with it, it follows the engineer, the switch and the songs, and
  // the switch can be used only with an engineer who prepares the tracks too.
  const PRICE = `(function(c){var f=document.querySelector('.cform'),p=f.querySelector('.fprice'),n=new Intl.NumberFormat(c.locale,{style:'currency',currency:c.currency});function u(){var v=f.elements.engineer.value,e=c.engineers.filter(function(o){return o.id===v})[0],s=f.elements.preprocess;if(s){s.disabled=!!e&&!e.prepared;if(s.disabled)s.checked=false}p.textContent=e?n.format((s&&s.checked?e.prepared:e.price)*f.elements.tracks.value/100):c.from}f.addEventListener('change',u);u()})`;
  const config = $derived(price && JSON.stringify({ ...offer, locale, from: t('form.from', { price }) }).replace(/</g, '\\u003c'));
</script>

<svelte:head>{@html FORM_STYLES}</svelte:head>

<Shell name={`${name}_action`} title={t(`${name}.action_title`)} claim={t(`${name}.claim`)} tabs={{ info: name, action: `${name}_action`, label: action }}>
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
          {#if offer}
            <h2 class="big">{t('form.order')}</h2>
            <p>{t(`common.${name}_text`)}</p>
            {#if price}
              <Select label={t('form.engineer')} name="engineer" options={offer.engineers.map((e) => ({ value: e.id, label: e.name }))} placeholder={t('form.choose_option')} status={empty} />
              {#if offer.engineers.some((e) => e.prepared !== undefined)}
                <label class="fsw"><input type="checkbox" name="preprocess" /><span class="sw" aria-hidden="true"></span><span><b>{t('form.preprocess')}</b>{t('form.preprocess_text')}</span></label>
              {/if}
              <Select label={t('form.tracks')} name="tracks" options={songs} placeholder="–" value="1" status={empty} />
              <Field label={t('form.link')} name="link" type="url" title="https://wetransfer.com/downloads/…" status={empty} />
              <TextArea label={t('form.notes')} name="note" rows={4} maxlength={2000} required={false} status={empty} />
              <p class="fprice">{t('form.from', { price })}</p>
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
          {#if !offer || price}<button class="btn" type="submit" disabled>{offer ? t('form.add_to_cart') : action}</button>{/if}
        </form>
      </div>
    </Card>
  {/snippet}
</Shell>
{@html script(FIELDS, { FILLED: t('form.filled'), INVALID: t('form.not_valid'), EMPTY: empty })}
{#if config}{@html `<script>${PRICE}(${config})</`+`script>`}{/if}
