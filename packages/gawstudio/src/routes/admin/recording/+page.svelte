<script lang="ts">
  // What recording costs: the stored prices beside the form that changes them. A plain form as on the technicians'
  // page; nothing here needs JavaScript.
  import Field from '@gaw/ui/Field.svelte';
  import { FIELDS, script } from '@gaw/ui/scripts.ts';

  import { RECORDING } from '#lib/admin.ts';
  import AdminNav from '#lib/AdminNav.svelte';
  import AdminPriceList from '#lib/AdminPriceList.svelte';
  import AdminPrices from '#lib/AdminPrices.svelte';
  import Card from '#lib/Card.svelte';
  import { moneyText } from '#lib/discount-text.ts';
  import Shell from '#lib/Shell.svelte';
  import { ADMIN_STYLES, FORM_STYLES } from '#lib/site.ts';
  import type { RecordingKind } from '#lib/server/orders/catalogue.ts';
  import { get } from '#lib/translations/index.ts';

  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  const i18n = get();
  const { t } = i18n;
  const errors = $derived(form?.errors ?? {});
  const deposits = $derived(data.depositFields.flatMap(({ currency }) => (data.deposit[currency] === undefined ? [] : [moneyText(data.deposit[currency], currency, i18n.locale ?? 'en')])));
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
      <p>{deposits.length > 0 ? t('admin.deposit_now', { amount: deposits.join(' · ') }) : t('admin.deposit_none')}</p>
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
          <AdminPrices items={data.kinds} name={kindName} typed={form?.typed ?? data.typed} {errors} rate={data.rate} vatRateBp={data.vatRateBp} />
          <h3>{t('admin.deposit')}</h3>
          <p class="help">{t('admin.deposit_help')}</p>
          <div class="frow">
            {#each data.depositFields as { currency, field } (field)}
              <div>
                <Field label="{currency} · {t('admin.deposit')}" name={field} value={(form?.typed ?? data.typed).values[field] ?? ''} status={t('form.required_empty')} error={errors[field] && `err-${field}`} required={false} inputmode="decimal" />
                {#if errors[field]}<p class="ferr" id="err-{field}">{t(`admin.error_${errors[field]}`)}</p>{/if}
              </div>
            {/each}
          </div>
          <button class="btn" type="submit">{t('admin.save')}</button>
        </form>
      </div>
    </Card>
  {/snippet}
</Shell>
{@html script(FIELDS, { FILLED: t('form.filled'), INVALID: t('form.not_valid'), EMPTY: t('form.required_empty') })}
