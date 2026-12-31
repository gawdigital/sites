<script lang="ts">
  // The current offer: what it is, what it asks for, and the button that takes it, a plain form. Once the visitor has
  // it, the page says so first and leads to the services it is for; what applies follows below.
  import { localeOf, pathOf } from '@gaw/i18n/locale.ts';
  import { page } from '$app/state';

  import sale from '#lib/art/sale.webp';
  import Card from '#lib/Card.svelte';
  import { conditionsText, momentText, valueText } from '#lib/discount-text.ts';
  import type { OfferPageData } from '#lib/server/offer-page.ts';
  import Shell from '#lib/Shell.svelte';
  import { FORM_STYLES, PAGES } from '#lib/site.ts';
  import { get } from '#lib/translations/index.ts';

  let { offer, taken, changed = false }: OfferPageData & { /** The offer the visitor asked for is no longer the current one. */ changed?: boolean } = $props();

  const { t } = get();
  const locale = $derived(localeOf(page.url.pathname));
  // The services with a page to go on to; all of them when there is no offer to be for one.
  const services = $derived((['mix', 'mastering', 'recording'] as const).filter((service) => !offer || offer.services.includes(service)));
  const value = $derived(offer && valueText(offer, locale));
</script>

<svelte:head>{@html FORM_STYLES}</svelte:head>

{#snippet links()}
  <h2>{t('offer.choose')}</h2>
  <div class="olinks">{#each services as service (service)}<a class="btn" href={pathOf((offer ? PAGES[`${service}_action`] : PAGES[service]).route, locale)}>{t(`common.${service}`)}</a>{/each}</div>
{/snippet}

{#snippet conditions(of: NonNullable<typeof offer>)}
  <ul class="olist">{#each conditionsText(of, t, locale) as condition (condition)}<li>{condition}</li>{/each}</ul>
{/snippet}

<Shell name="offer" noindex title={t('offer.page_title')} claim={t('offer.claim')}>
  {#snippet left()}
    <Card image={sale} square eager order={1}>
      {#if offer}
        <span class="tag go">{t('offer.kicker')}</span>
        <h2>{offer.names[locale as 'en']}{#if value}<br /><em>{value}</em>{/if}</h2>
        {#if offer.validTo !== undefined}<p>{t('discount.until', { day: momentText(offer.validTo, locale, true) })}</p>{/if}
      {:else}
        <h2>{t('offer.none_title')}</h2>
      {/if}
    </Card>
  {/snippet}
  {#snippet right()}
    <Card free order={2}>
      <div class="fg">
        <div class="cform">
          {#if changed}<p class="note bad" role="alert">{t('offer.changed')}</p>{/if}
          {#if offer}
            {#if taken}
              {@const kind = offer.application === 'automatic' ? 'automatic' : 'active'}
              <div class="otaken" role="status">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 12.5l3.7 3.7 7.3-8" /></svg>
                <h2 class="big">{t(`offer.${kind}_title`)}</h2>
                <p>{t(`offer.${kind}`)}</p>
              </div>
              {@render links()}
              <div class="oterms">
                <h2>{t('offer.conditions')}</h2>
                {@render conditions(offer)}
              </div>
            {:else}
              <h2 class="big">{t('offer.conditions')}</h2>
              {@render conditions(offer)}
              <form class="cform" method="POST">
                <input type="hidden" name="offer" value={offer.id} />
                <button class="btn" type="submit">{t('offer.activate')}</button>
                <p class="help">{t('offer.cookie')}</p>
              </form>
            {/if}
          {:else}
            <p>{t('offer.none')}</p>
            {@render links()}
          {/if}
        </div>
      </div>
    </Card>
  {/snippet}
</Shell>
