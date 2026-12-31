<script lang="ts">
  // The studio decides on a request for a tour. Whoever has the link from the mail can, once.
  import Card from '#lib/Card.svelte';
  import MapCard from '#lib/MapCard.svelte';
  import Shell from '#lib/Shell.svelte';
  import { FORM_STYLES } from '#lib/site.ts';
  import { get } from '#lib/translations/index.ts';

  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  const { t } = get();
  const pending = $derived(data.tour.status === 'pending');
  const state = $derived(pending && data.over ? 'past' : data.tour.status);
  /** Decided, but the visitor's mail did not go out: the same button once more, and a confirmation can still be taken back. */
  const untold = $derived(!pending && !data.tour.told && !data.over);
</script>

<svelte:head>{@html FORM_STYLES}</svelte:head>

<Shell name="tour" title={t('tour.decide_title')} claim={t('tour.decide_claim')} noindex>
  {#snippet left()}
    <Card free order={1}>
      <div class="fg">
        <form class="cform" method="post">
          <h2 class="big">{data.when}</h2>
          {#if data.note}<p class={data.note === 'settled' ? undefined : 'ferr'} role="alert">{t(`tour.decide_${data.note}`)}</p>{/if}
          <p>{t(`tour.decide_${state}`)}</p>
          <dl class="facts">
            <dt>{t('tour.decide_who')}</dt><dd>{data.tour.name}<br><a class="ln" href="mailto:{encodeURIComponent(data.tour.email)}">{data.tour.email}</a></dd>
            {#if data.tour.message}<dt>{t('tour.decide_message')}</dt><dd class="said">{data.tour.message}</dd>{/if}
          </dl>
          {#if state === 'pending'}
            <div class="fdecide">
              <button class="btn" formaction="?/confirm">{t('tour.decide_confirm')}</button>
              <button class="btn no" formaction="?/decline">{t('tour.decide_decline')}</button>
            </div>
          {:else if untold}
            <p>{t('tour.decide_untold')}</p>
            <div class="fdecide">
              <button class="btn" formaction="?/{state === 'confirmed' ? 'confirm' : 'decline'}">{t('tour.decide_tell')}</button>
              {#if state === 'confirmed'}<button class="btn no" formaction="?/decline">{t('tour.decide_decline')}</button>{/if}
            </div>
          {/if}
        </form>
      </div>
    </Card>
  {/snippet}
  {#snippet right()}
    <MapCard order={2} />
  {/snippet}
</Shell>
