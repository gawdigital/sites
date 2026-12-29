<script lang="ts">
  // The hatch at the foot of a column. It takes what the column has left under its last card, which is nothing in
  // the longer one, and the stylesheet draws the hatch only where that is room enough (a container query), whatever
  // the language or the size of the window. Both columns have one, so no page has to know which will be shorter.
  import hatch from './art/hatch.svg?raw';

  let { side }: { side: 'a' | 'b' } = $props();

  // Each drawing refers to its own pattern: one in a drawing that is not displayed would paint nothing.
  const art = $derived(hatch.replaceAll('hx', `hx-${side}`));
</script>

<div class="room" aria-hidden="true"><div class="hatch">{@html art}</div></div>
