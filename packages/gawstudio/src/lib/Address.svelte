<script lang="ts">
  // An address as every site prints it: whose it is, the street, the postcode with the town, the country. A line each,
  // and no line breaks inside itself.
  import { get } from './translations/index.ts';

  let { of }: { of: { readonly name: string; readonly street: string; readonly city: string } } = $props();

  const { t } = get();
</script>

<p class="adr"><strong>{of.name}</strong><span>{of.street}</span><span>{of.city}</span><span>{t('common.country')}</span></p>
