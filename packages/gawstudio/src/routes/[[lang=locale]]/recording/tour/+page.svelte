<script lang="ts">
  // A free tour of the studio: a day and a free half hour, who comes, and what they plan. It is the shared form spec's
  // card, sent as a plain form; the verification alone needs JavaScript.
  import { localeOf, pathOf } from '@gaw/i18n/locale.ts';
  import Field from '@gaw/ui/Field.svelte';
  import FormCard from '@gaw/ui/FormCard.svelte';
  import FormEnd from '@gaw/ui/FormEnd.svelte';
  import TextArea from '@gaw/ui/TextArea.svelte';
  import { GRADIENTS } from '@gaw/ui/icons.ts';
  import { FIELDS, TURNSTILE, script } from '@gaw/ui/scripts.ts';
  import { PUBLIC_GAWSTUDIO_TURNSTILE_SITE_KEY } from '$app/env/public';
  import { page } from '$app/state';

  import how from '#lib/art/recording-how.webp';
  import thanks from '#lib/art/thanks.webp';
  import { DAY_TIMES } from '#lib/day-times.ts';
  import HowCard from '#lib/HowCard.svelte';
  import MapCard from '#lib/MapCard.svelte';
  import Shell from '#lib/Shell.svelte';
  import { FORM_STYLES, PAGES } from '#lib/site.ts';
  import { TOUR_TIMES } from '#lib/tour-times.ts';
  import { get } from '#lib/translations/index.ts';

  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  const { t } = get();
  const locale = $derived(localeOf(page.url.pathname));
  const empty = $derived(t('form.required_empty'));
  /** The first and the last day to choose; none when everything is taken. */
  const open = $derived(data.days?.from && data.days.to ? { from: data.days.from, to: data.days.to, taken: data.days.taken } : undefined);
  const dayText = (date: string) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00Z`));
  const daysConfig = $derived(
    open && JSON.stringify({ locale, days: open, taken: t('form.taken'), pending: t('form.pending'), full: t('form.day_full', { day: '{}' }), held: t('form.day_held', { day: '{}' }), none: t('form.no_dates'), range: t('form.day_range', { from: dayText(open.from), to: dayText(open.to) }) }).replace(/</g, '\\u003c'),
  );
  // Sent twice, the second would say that the time is taken: by the first.
  const ONCE = `(function(f){var b=f&&f.querySelector('[type=submit]');if(!b)return;f.addEventListener('submit',function(){b.disabled=true});addEventListener('pageshow',function(){b.disabled=false})})(document.querySelector('.cform'))`;
</script>

<svelte:head>{@html FORM_STYLES}</svelte:head>
<!-- The thanks' check mark is painted with one. -->
{@html GRADIENTS}

<Shell name="tour" title={t('tour.page_title')} description={t('tour.meta_description')} claim={t('tour.claim')} tabs={{ info: 'recording', action: 'recording_action', label: t('common.book_now') }} noindex={data.sent}>
  {#snippet left()}
    <MapCard order={3} />
    <HowCard name="tour" image={how} order={2} />
  {/snippet}
  {#snippet right()}
    <!-- The error line is at the end of a long form, so the address after a refused request leads there. -->
    <FormCard class="plain" action="{page.url.pathname}#ferr" sent={data.sent} thanks={t('tour.thank_you')} reply={t('tour.reply')}>
      {#snippet picture()}<img src={thanks} alt="" width="1024" height="1024" loading="lazy" decoding="async" />{/snippet}
      <h2 class="big">{t('tour.heading')}</h2>
      <p>{t('tour.text')}</p>
      {#if open}
        <Field label={t('form.date')} name="date" type="date" min={open.from} max={open.to} value={form?.values.date} status={empty} />
        <p class="help fday" id="fday" aria-live="polite"></p>
        <!-- All stay in sight: one that is taken is faded, one not confirmed yet is hatched, and both say so to a screen reader. -->
        <fieldset class="ftimes fslots">
          <legend>{t('form.time')}</legend>
          {#each TOUR_TIMES as value (value)}<label><input type="radio" name="time" {value} checked={value === form?.values.time} required /><span><b>{value.replace(/^0/, '')}</b> <small class="sr"></small></span></label>{/each}
        </fieldset>
        <p class="help">{t('tour.hatched')} {t('tour.daily')}</p>
        <Field label={t('form.name')} name="name" autocomplete="name" maxlength={100} value={form?.values.name} status={empty} />
        <Field label={t('form.email')} name="email" type="email" autocomplete="email" pattern="[^@\s]+@[^@\s]+\.[^@\s]+" title="name@example.com" value={form?.values.email} status={empty} />
        <TextArea label={t('tour.message')} name="message" rows={4} maxlength={2000} required={false} value={form?.values.message} status={empty} />
        <noscript><p class="help">{t('tour.no_script')}</p></noscript>
        <FormEnd error={form ? t(`tour.${form.code}`) : undefined} verification={t('tour.check')} sitekey={PUBLIC_GAWSTUDIO_TURNSTILE_SITE_KEY}>{t('tour.send')}{#snippet note()}{t('tour.privacy_note')} <a class="ln" href={pathOf(PAGES.privacy.route, locale)}>{t('chrome.privacy')}</a>{/snippet}</FormEnd>
      {:else if !data.sent}
        {#if form}<p class="ferr" role="alert">{t(`tour.${form.code}`)}</p>{/if}
        <p><strong>{t(data.days ? 'form.no_dates' : 'form.dates_failed')}</strong></p>
      {/if}
    </FormCard>
  {/snippet}
</Shell>
{#if open}{@html script(FIELDS, { FILLED: t('form.filled'), INVALID: t('form.not_valid'), EMPTY: empty })}{@html script(TURNSTILE)}{@html `<script>${DAY_TIMES}(${daysConfig});${ONCE}</`+`script>`}{/if}
