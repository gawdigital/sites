<script lang="ts">
  import how from '#lib/art/recording-how.webp';
  import Action from '#lib/Action.svelte';

  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<Action name="recording" {how} order={data} days={data.days} deposit={data.deposit} refused={form?.code} />
