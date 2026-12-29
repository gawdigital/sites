<script lang="ts">
  import how from '#lib/art/mastering-how.webp';
  import quote from '#lib/art/mastering-quote.webp';
  import Action from '#lib/Action.svelte';

  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<Action name="mastering" {how} image={quote} offer={data.offer} />
