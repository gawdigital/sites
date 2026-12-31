<script lang="ts">
  // A legal page: numbered sections, a card each, down the left column and then the right one. The text is one
  // translation file (`<section>_title`, `<section>_1`, …); `legal.ts` holds the order. The company's details are
  // shared data (`@gaw/company`), put into the text here.
  import { COMPANY } from '@gaw/company/company.ts';
  import { localeOf, prefixOf } from '@gaw/i18n/locale.ts';
  import { EXT } from '@gaw/ui/icons.ts';
  import { page } from '$app/state';

  import Card from './Card.svelte';
  import { LEGAL, type LegalPage, type Section } from './legal.ts';
  import Shell from './Shell.svelte';
  import { LEGAL_FROM, REACH, STUDIO } from './site.ts';
  import { get } from './translations/index.ts';

  let { name }: { name: LegalPage } = $props();

  const { t } = get();
  const [first, second] = $derived(LEGAL[name]);
  const values = $derived({
    p: prefixOf(localeOf(page.url.pathname)),
    ext: EXT,
    company: COMPANY.name,
    seat: `${COMPANY.street}, ${COMPANY.city}, ${t('common.country')}`,
    ico: COMPANY.ico,
    dic: COMPANY.dic,
    file: COMPANY.registerFile,
    mail: `<a class="ln nw" href="mailto:${REACH.mail}">${REACH.mail}</a>`,
    phone: `<a class="ln nw" href="tel:${REACH.phone.replaceAll(' ', '')}">${REACH.phone}</a>`,
    studio: `${STUDIO.street}, ${STUDIO.city}`,
  });
  const from = $derived(LEGAL_FROM && new Intl.DateTimeFormat(localeOf(page.url.pathname).replace(/^en$/, 'en-GB'), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(LEGAL_FROM)));
  // The keys are put together, which the typed `t` cannot follow; `legal.test.ts` checks that each exists.
  const text = (key: string): string => t(`${name}.${key}` as never, { ...values, from } as never);
</script>

{#snippet sections(of: readonly Section[], before: number)}
  {#each of as [id, paragraphs], i (id)}
    <Card free order={before + i + 1}>
      <h2 class="sec">{before + i + 1}. {text(`${id}_title`)}</h2>
      {#each { length: paragraphs }, n (n)}<p>{@html text(`${id}_${n + 1}`)}</p>{/each}
    </Card>
  {/each}
{/snippet}

<Shell {name} title={text('page_title')} description={text('meta_description')} claim={text('claim')}>
  {#snippet note()}<p class="lead draft">{text(from ? 'in_force' : 'draft')}</p>{/snippet}
  {#snippet left()}{@render sections(first, 0)}{/snippet}
  {#snippet right()}{@render sections(second, first.length)}{/snippet}
</Shell>
