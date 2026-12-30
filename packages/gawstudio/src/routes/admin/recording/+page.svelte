<script lang="ts">
  // What recording costs: the stored prices beside the form that changes them. A plain form as on the technicians'
  // page; nothing here needs JavaScript.
  import { FIELDS, script } from '@gaw/ui/scripts.ts';

  import { RECORDING } from '#lib/admin.ts';
  import AdminNav from '#lib/AdminNav.svelte';
  import AdminPriceList from '#lib/AdminPriceList.svelte';
  import AdminPrices from '#lib/AdminPrices.svelte';
  import Card from '#lib/Card.svelte';
  import Shell from '#lib/Shell.svelte';
  import { ADMIN_STYLES, FORM_STYLES } from '#lib/site.ts';
  import type { RecordingKind } from '#lib/server/orders/catalogue.ts';
  import { get } from '#lib/translations/index.ts';

  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  const { t } = get();
  const kindName = (kind: string) => t(`admin.kind_${kind as RecordingKind}`, { hours: kind.endsWith('day') ? data.hours.day : data.hours.block });
  /** Every kind, one without a price in either list too. */
  const prices = $derived(data.kinds.map(({ item, fields }) => data.prices.find((price) => price.item === item) ?? { item, amounts: [], missing: fields.map(({ currency }) => currency as 'CZK' | 'EUR') }));
</script>

<svelte:head>{@html FORM_STYLES}{@html ADMIN_STYLES}</svelte:head>

<Shell name="admin" title={t('admin.recording_page_title')} claim={t('admin.recording_claim')}>
  {#snippet nav()}<AdminNav current={RECORDING} />{/snippet}
  {#snippet left()}
    <Card free order={form ? 2 : 0}>
      <h2>{t('admin.recording')}</h2>
      {#if data.done && !form}<p class="note ok" role="status">{t('admin.done_saved')}</p>{/if}
      <div class="techs"><AdminPriceList {prices} name={kindName} /></div>
    </Card>
  {/snippet}
  {#snippet right()}
    <Card free order={1}>
      <!-- The fields' script finds the form by this id. -->
      <div class="fg" id="contact" style="align-self:stretch">
        <form class="cform" method="POST" action="{RECORDING}?/save">
          <h2 class="big">{t('admin.recording_title')}</h2>
          <p>{t('admin.recording_text')}</p>
          {#if form}<p class="note bad" role="alert">{t(form.reason === 'conflict' ? 'admin.recording_conflict' : 'admin.invalid')}</p>{/if}
          <input type="hidden" name="revision" value={form?.revision ?? data.revision} />
          <p class="help">{t('admin.recording_help')}</p>
          <AdminPrices items={data.kinds} name={kindName} typed={form?.typed ?? data.typed} errors={form?.errors ?? {}} rate={data.rate} vatRateBp={data.vatRateBp} />
          <button class="btn" type="submit">{t('admin.save')}</button>
        </form>
      </div>
    </Card>
  {/snippet}
</Shell>
{@html script(FIELDS, { FILLED: t('form.filled'), INVALID: t('form.not_valid'), EMPTY: t('form.required_empty') })}
