<script lang="ts">
  // The offer's card, on every page but the contact one. The pages it is on are prerendered, so it says nothing of the
  // offer itself, which can change at any moment: it leads to the page that reads the current one (`/offer`).
  import { localeOf, pathOf } from '@gaw/i18n/locale.ts';
  import { page } from '$app/state';

  import sale from './art/sale.webp';
  import Card from './Card.svelte';
  import { accent, PAGES } from './site.ts';
  import { get } from './translations/index.ts';

  let { order }: { order: number } = $props();

  const { t } = get();
</script>

<Card image={sale} square {order}>
  <h2>{@html accent(t('common.sale_title'))}</h2>
  <a class="btn go" href={pathOf(PAGES.offer.route, localeOf(page.url.pathname))}>{t('common.sale_action')}</a>
</Card>
