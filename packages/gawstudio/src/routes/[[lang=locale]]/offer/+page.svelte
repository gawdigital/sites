<script lang="ts">
  import Offer from '#lib/pages/Offer.svelte';

  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<Offer {...data} changed={form?.changed} />
