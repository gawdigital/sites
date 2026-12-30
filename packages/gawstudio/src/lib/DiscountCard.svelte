<script lang="ts">
  // The discounts beside an order: each one open to this visitor with what it asks for, and the field for a code. It
  // is a form of its own, posted to the page's `code` action, and works without JavaScript. The code typed is never
  // on the page again, and no code is ever shown.
  import Field from '@gaw/ui/Field.svelte';

  import Card from './Card.svelte';
  import { conditionsText, valueText } from './discount-text.ts';
  import type { CodeFailure } from './server/order-page.ts';
  import type { Discount } from './server/orders/discounts.ts';
  import { get } from './translations/index.ts';

  let { discounts, taken, locale, refused, rental = false, order }: { discounts: readonly Discount[]; /** The ids of those the visitor has taken. */ taken: readonly string[]; locale: string; /** Why the last code was not taken. */ refused?: CodeFailure['code']; /** The page starts without our technician, and is to do so again. */ rental?: boolean; order: number } = $props();

  const { t } = get();
</script>

<Card free {order}>
  <div class="fg" id="discounts">
    <div class="cform">
      <h2 class="big">{t('discount.title')}</h2>
      {#if discounts.length}
        <p>{t('discount.best')}</p>
        <ul class="fdisc">
          {#each discounts as discount (discount.id)}
            <li>
              <h3>{discount.names[locale as 'en']} <span>{valueText(discount, locale)}</span>{#if taken.includes(discount.id)} <small>{t('discount.activated')}</small>{/if}</h3>
              <ul>{#each conditionsText(discount, t, locale) as condition (condition)}<li>{condition}</li>{/each}</ul>
            </li>
          {/each}
        </ul>
      {:else}
        <p>{t('discount.none')}</p>
      {/if}
    </div>
    <form class="cform fcode" method="POST" action="?/code{rental ? '&rental' : ''}#discounts">
      <h2>{t('discount.code_title')}</h2>
      <div>
        <Field label={t('discount.code')} name="code" autocomplete="off" required={false} maxlength={60} status="" error={refused && 'err-code'} />
        {#if refused}<p class="ferr" id="err-code" role="alert">{t(`discount.code_${refused}`)}</p>{/if}
      </div>
      <button class="btn" type="submit">{t('discount.use_code')}</button>
    </form>
  </div>
</Card>
