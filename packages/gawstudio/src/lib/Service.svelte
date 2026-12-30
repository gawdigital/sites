<script lang="ts">
  // A service's page: its card with the way to book, the sound sample, how it works and the offer. Recording adds
  // the studio's card on top of the right column, and the studio's rental without our engineer at its end.
  import { localeOf, pathOf } from '@gaw/i18n/locale.ts';
  import { page } from '$app/state';

  import Card from './Card.svelte';
  import HowCard from './HowCard.svelte';
  import Player from './Player.svelte';
  import Sale from './Sale.svelte';
  import Shell from './Shell.svelte';
  import { PAGES, type Service } from './site.ts';
  import { get } from './translations/index.ts';

  let {
    name,
    images,
    studio,
    producers,
  }: { name: Service; images: { main: string; sample: string; how: string }; studio?: string; producers?: string } = $props();

  const { t } = get();
  // Recording is booked, the online services are ordered.
  const action = $derived(t(name === 'recording' ? 'common.book_now' : 'common.order_now'));
  const locale = $derived(localeOf(page.url.pathname));
  const contact = $derived(pathOf('/contact', locale));
  const tour = $derived(pathOf(PAGES.tour.route, locale));
  const form = $derived(pathOf(PAGES[`${name}_action`].route, locale));
</script>

{#snippet main()}
  <Card image={images.main} eager order={1}>
    {#if name !== 'recording'}<span class="tag">{t('common.online')}</span>{/if}
    <h2>{t(`common.${name}`)}</h2>
    <p>{t(`common.${name}_text`)}</p>
    <a class="btn" href={form}>{action}</a>
    {#if name === 'recording'}<a class="ln tour" href={tour}>{t('common.tour')}</a>{/if}
  </Card>
{/snippet}

{#snippet sample()}
  <Card image={images.sample} square order={3}>
    <p>{t(`${name}.sample_text`)}</p>
    <Player {name} />
  </Card>
{/snippet}

<Shell {name} title={t(`${name}.page_title`)} description={t(`${name}.meta_description`)} claim={t(`${name}.claim`)} tabs={{ info: name, action: `${name}_action`, label: action }}>
  {#snippet left()}
    {@render main()}
    {#if studio}{@render sample()}{/if}
    <Sale order={6} />
  {/snippet}
  {#snippet right()}
    {#if studio}
      <Card image={studio} eager order={2}>
        <h2>{t('recording.the_studio')}</h2>
        <p>{t('recording.studio_text')}</p>
        <a class="btn" href={contact}>{t('common.show_more')}<span class="sr"> – {t('recording.the_studio')}</span></a>
      </Card>
    {:else}
      {@render sample()}
    {/if}
    <HowCard {name} image={images.how} order={4} href={form} />
    {#if producers}
      <Card image={producers} order={5}>
        <h2>{@html t('recording.producers')}</h2>
        <p>{t('recording.producers_text')}</p>
        <a class="btn" href="{form}?rental">{t('recording.producers_action')}</a>
        <a class="ln tour" href={tour}>{t('common.tour')}</a>
      </Card>
    {/if}
  {/snippet}
</Shell>
