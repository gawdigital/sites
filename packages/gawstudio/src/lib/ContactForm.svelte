<script lang="ts">
  // The contact form: the shared form spec of `@gaw/ui`, posting to the contact endpoint. It works without
  // JavaScript (the endpoint answers with a redirect to the form's result page), except that Turnstile needs it.
  import type { FormState } from '@gaw/contact/states.ts';
  import { pathOf } from '@gaw/i18n/locale.ts';
  import Field from '@gaw/ui/Field.svelte';
  import FormCard from '@gaw/ui/FormCard.svelte';
  import FormEnd from '@gaw/ui/FormEnd.svelte';
  import Pills from '@gaw/ui/Pills.svelte';
  import TextArea from '@gaw/ui/TextArea.svelte';
  import { GRADIENTS } from '@gaw/ui/icons.ts';
  import { FIELDS, SUBMIT, TURNSTILE, script } from '@gaw/ui/scripts.ts';
  import { PUBLIC_GAWSTUDIO_TURNSTILE_SITE_KEY } from '$app/env/public';

  import thanks from './art/thanks.webp';
  import { PAGES } from './site.ts';
  import { TOPICS, type Topic } from './topics.ts';
  import { get } from './translations/index.ts';

  let { locale, state }: { locale: string; state?: FormState } = $props();

  const { t } = get();
  const error = $derived(state === undefined || state === 'sent' ? undefined : t(`contact.${state}`));
  const messages = $derived({
    invalid: t('contact.invalid'),
    verification: t('contact.verification'),
    rate: t('contact.rate'),
    failed: t('contact.failed'),
  });
  const empty = $derived(t('form.required_empty'));
  const topics = $derived(
    (Object.keys(TOPICS) as Topic[]).map((value) => ({ value, label: value === 'other' ? t('contact.other') : t(`common.${value}`) })),
  );
</script>

<!-- The thanks' check mark is painted with one. -->
{@html GRADIENTS}
<!-- `plain`: a card without a picture, as the order forms' are. -->
<FormCard class="plain" sent={state === 'sent'} thanks={t('contact.thank_you')} reply={t('contact.reply')}>{#snippet picture()}<img src={thanks} alt="" width="1024" height="1024" loading="lazy" decoding="async" />{/snippet}<input type="hidden" name="locale" value={locale}><input type="hidden" name="source" value="contact">
  <h2 class="big">{t('contact.write')}</h2>
  <p>{t('contact.write_text')}</p>
  <Field label={t('form.email')} name="email" type="email" autocomplete="email" pattern="[^@\s]+@[^@\s]+\.[^@\s]+" title="name@example.com" status={empty} />
  <Pills label={t('contact.topic')} name="topic" options={topics} value="other" />
  <TextArea label={t('contact.message')} name="message" maxlength={5000} status={empty} />
  <FormEnd {error} verification={t('contact.check')} sitekey={PUBLIC_GAWSTUDIO_TURNSTILE_SITE_KEY}>{t('contact.send')}{#snippet note()}{t('contact.privacy_note')} <a class="ln" href={pathOf(PAGES.privacy.route, locale)}>{t('chrome.privacy')}</a>{/snippet}</FormEnd>
</FormCard>
{@html script(FIELDS, { FILLED: t('form.filled'), INVALID: t('form.not_valid'), EMPTY: empty })}{@html script(TURNSTILE)}{@html script(SUBMIT, { MESSAGES: messages })}
