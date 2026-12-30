<script lang="ts">
  // Stored prices as an admin list shows them: both ways, the one that was typed bold, and a mark where one of the
  // two price lists has none, because then nobody can order it in that currency.
  import { moneyText } from './discount-text.ts';
  import type { ListedPrice } from './server/admin/form.ts';
  import { get } from './translations/index.ts';

  let { prices, name }: { prices: ListedPrice[]; name: (item: string) => string } = $props();

  const i18n = get();
  const { t } = i18n;
  const money = (amount: number, currency: string) => moneyText(amount, currency, i18n.locale ?? 'en');
</script>

<p class="basis">{t('admin.prices_basis')}</p>
<dl>
  {#each prices as { item, amounts, missing } (item)}
    <dt>{name(item)}</dt>
    <dd>
      {#each amounts as { net, gross, withVat, currency } (currency)}<span>{#if withVat}{money(net, currency)} / <b>{money(gross, currency)}</b>{:else}<b>{money(net, currency)}</b> / {money(gross, currency)}{/if}</span>{/each}
      {#each missing as currency (currency)}<span class="miss">{t('admin.missing', { currency })}</span>{/each}
    </dd>
  {/each}
</dl>
