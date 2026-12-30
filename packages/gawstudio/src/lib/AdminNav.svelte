<script lang="ts">
  // The admin's pages, on top of each: who does the work, what recording costs, and what is off a price.
  import { ADMIN, DISCOUNTS, RECORDING } from './admin.ts';
  import { get } from './translations/index.ts';

  let { current }: { current: string } = $props();
  const { t } = get();
</script>

<nav class="tabs" aria-label={t('admin.pages')}>
  {#each [[ADMIN, t('admin.technicians')], [RECORDING, t('admin.recording')], [DISCOUNTS, t('admin.discounts')]] as const as [href, label] (href)}{#if href === current}<a class="tag cur" {href} aria-current="page">{label}</a>{:else}<a class="tag" {href}>{label}</a>{/if}{/each}
</nav>
