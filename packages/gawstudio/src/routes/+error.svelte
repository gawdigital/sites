<script lang="ts">
  import { page } from '$app/state';
  import { DEFAULT_LOCALE, localeOf, pathOf } from '@gaw/i18n/locale.ts';

  import { isAdmin } from '#lib/admin.ts';
  import Card from '#lib/Card.svelte';
  import Shell from '#lib/Shell.svelte';
  import { get } from '#lib/translations/index.ts';

  // The error page renders without any page `load`, so its strings are base translations, in the failing
  // address's own language; the admin's address has none, so its error is in the browser's.
  const i18n = get();
  const { t } = i18n;
  const locale = $derived(isAdmin(page.url.pathname) ? (i18n.locale ?? DEFAULT_LOCALE) : localeOf(page.url.pathname));
  const missing = $derived(page.status === 404);
  const kind = $derived(missing ? '_404' : page.status === 403 ? '_403' : '');
</script>

<Shell name="error" title={t(missing ? 'error.page_title' : 'error.page_title_other')} claim={t(`error.title${kind}`)}>
  {#snippet left()}
    <Card square>
      <span class="tag">{t('error.kicker', { status: page.status })}</span>
      <p>{t(`error.text${kind}`)}</p>
      <a class="btn" href={pathOf('/', locale)}>{t('error.home')}</a>
    </Card>
  {/snippet}
  {#snippet right()}{/snippet}
</Shell>
