<script lang="ts">
  import quote from '#lib/art/mix-quote.webp';
  import Action from '#lib/Action.svelte';

  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<Action name="mix" image={quote} offer={data.offer} />
