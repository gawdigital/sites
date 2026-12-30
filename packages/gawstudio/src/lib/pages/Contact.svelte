<script lang="ts">
  import { COMPANY } from '@gaw/company/company.ts';
  import type { FormState } from '@gaw/contact/states.ts';
  import { localeOf } from '@gaw/i18n/locale.ts';
  import { page } from '$app/state';

  import sale from '#lib/art/sale.webp';
  import Card from '#lib/Card.svelte';
  import ContactForm from '#lib/ContactForm.svelte';
  import MapCard from '#lib/MapCard.svelte';
  import Shell from '#lib/Shell.svelte';
  import { addressHtml, FORM_STYLES } from '#lib/site.ts';
  import { get } from '#lib/translations/index.ts';

  /** The form's outcome, on the page the endpoint sends a visitor without JavaScript to. */
  let { state }: { state?: FormState } = $props();

  const { t } = get();
</script>

<svelte:head>{@html FORM_STYLES}</svelte:head>

<Shell name="contact" noindex={state !== undefined} title={t('contact.page_title')} description={state === undefined ? t('contact.meta_description') : undefined} claim={t('contact.claim')}>
  {#snippet left()}
    <MapCard order={1} />
    <Card image={sale} square order={3}>
      <h2>{t('contact.billing')}</h2>
      <!-- The company's details are shared data (`@gaw/company`); only their labels are this page's copy. -->
      <p><strong>{COMPANY.name}</strong><br />{t('contact.vat', { dic: COMPANY.dic })}<br /><br />{@html addressHtml(COMPANY, t('common.country'))}</p>
    </Card>
  {/snippet}
  {#snippet right()}
    <div class="place" style="--o:2"><ContactForm locale={localeOf(page.url.pathname)} {state} /></div>
  {/snippet}
</Shell>
