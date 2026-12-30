<script lang="ts">
  import how from '#lib/art/mix-how.webp';
  import quote from '#lib/art/mix-quote.webp';
  import Action from '#lib/Action.svelte';

  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<Action name="mix" {how} image={quote} order={data} refused={form?.code} />
