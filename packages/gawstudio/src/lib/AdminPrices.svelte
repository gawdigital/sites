<script lang="ts">
  // The price fields of an admin form: both price lists side by side, typed with VAT or without it. Under each price
  // is what it is the other way and, as a hint only, what the other currency's price is by the bank's rate; a script
  // keeps both current while typing, and the server writes the same.
  import Field from '@gaw/ui/Field.svelte';
  import { script } from '@gaw/ui/scripts.ts';

  import { moneyText } from './discount-text.ts';
  import { OTHER_PRICE } from './other-price.ts';
  import type { CnbRate } from './server/admin/cnb.ts';
  import type { Errors } from './server/admin/form.ts';
  import type { Typed } from './server/admin/page.ts';
  import { get } from './translations/index.ts';

  let { items, name, typed, errors, rate, vatRateBp }: { /** What has a price, each with its inputs. */ items: { item: string; fields: { field: string; currency: string }[] }[]; name: (item: string) => string; typed: Typed; errors: Errors; rate?: CnbRate; vatRateBp: number } = $props();

  const i18n = get();
  const { t } = i18n;
  const locale = $derived(i18n.locale ?? 'en');
  const empty = $derived(t('form.required_empty'));
  const withVat = $derived(Boolean(typed.values.vat));
  /** What a typed price is the other way; `{}` stands for the amount in the script's text. */
  const otherText = (price: string, gross: boolean) => t(gross ? 'admin.other_net' : 'admin.other_gross', { price });
  /** A whole amount without its zeros, as the script writes it. */
  const short = (amount: number, currency: string) => new Intl.NumberFormat(locale, { style: 'currency', currency, ...(amount % 100 ? {} : { minimumFractionDigits: 0 }) }).format(amount / 100);
  const counterpart = (fields: { field: string; currency: string }[], field: string) => fields.find((each) => each.field !== field)!;
  const config = $derived({
    rate: vatRateBp,
    locale,
    net: otherText('{}', true),
    gross: otherText('{}', false),
    ...(rate ? { cnb: rate.rate, at: t('admin.at_rate', { price: '{}', here: '{}' }) } : {}),
  });
</script>

{#if rate}<p class="help">{t('admin.rate_help', { day: new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${rate.day}T00:00:00Z`)), rate: new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(rate.rate / 1000) })}</p>{/if}
<label class="fsw"><input type="checkbox" name="vat" checked={withVat} /><span class="sw" aria-hidden="true"></span><span><b>{t('admin.with_vat')}</b>{t('admin.with_vat_text', { percent: new Intl.NumberFormat(locale).format(vatRateBp / 100) })}</span></label>
{#each items as { item, fields } (item)}
  <h3>{name(item)}</h3>
  <div class="frow">
    {#each fields as { field, currency } (field)}
      {@const other = typed.others[field]}
      {@const hint = typed.hints[field]}
      {@const from = counterpart(fields, field)}
      <div>
        <Field label="{currency} · {name(item)}" name={field} value={typed.values[field] ?? ''} status={empty} error={errors[field] && `err-${field}`} required={false} inputmode="decimal" />
        {#if errors[field]}<p class="ferr" id="err-{field}">{t(`admin.error_${errors[field]}`)}</p>{/if}
        <div class="others">
          <p class="other" data-price={field} data-currency={currency}>{other === undefined ? '' : otherText(moneyText(other, currency, locale), withVat)}</p>
          {#if rate}<p class="other" data-from={from.field} data-currency={currency}>{hint ? t('admin.at_rate', { price: short(hint.price, from.currency), here: short(hint.here, currency) }) : ''}</p>{/if}
        </div>
      </div>
    {/each}
  </div>
{/each}
{@html script(OTHER_PRICE, { VAT: config })}
