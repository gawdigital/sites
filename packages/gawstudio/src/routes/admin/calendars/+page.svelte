<script lang="ts">
  // The calendars that block bookings: what blocks what now, beside the form that says so. A plain form as on the
  // other pages of the admin; nothing here needs JavaScript.
  import { CALENDARS } from '#lib/admin.ts';
  import AdminNav from '#lib/AdminNav.svelte';
  import Card from '#lib/Card.svelte';
  import Shell from '#lib/Shell.svelte';
  import { ADMIN_STYLES, FORM_STYLES } from '#lib/site.ts';
  import { get } from '#lib/translations/index.ts';

  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  const { t } = get();
  const ticked = (field: string, stored: boolean) => (form ? form.typed.includes(field) : stored);
</script>

<svelte:head>{@html FORM_STYLES}{@html ADMIN_STYLES}</svelte:head>

<Shell name="admin" title={t('admin.calendars_page_title')} claim={t('admin.calendars_claim')}>
  {#snippet nav()}<AdminNav current={CALENDARS} />{/snippet}
  {#snippet left()}
    <Card free order={form ? 2 : 0}>
      <h2>{t('admin.calendars')}</h2>
      {#if data.done && !form}<p class="note ok" role="status">{t('admin.calendars_saved')}</p>{/if}
      <ul class="cals">
        {#if data.studio}<li><b>{data.studio}</b> <span>{t('admin.calendars_studio')}</span></li>{/if}
        {#each data.blocking as { id, name, services } (id)}<li><b>{name}</b> <span>{services.map((service) => t(`admin.blocks_${service}`)).join(', ')}</span></li>{/each}
      </ul>
      {#if data.blocking.length === 0}<p>{t('admin.calendars_none')}</p>{/if}
    </Card>
  {/snippet}
  {#snippet right()}
    <Card free order={1}>
      <div class="fg" style="align-self:stretch">
        <form class="cform" method="POST" action="{CALENDARS}?/save">
          <h2 class="big">{t('admin.calendars_title')}</h2>
          <p>{t('admin.calendars_text')}</p>
          {#if form}<p class="note bad" role="alert">{t(`admin.calendars_${form.reason}`, { max: data.max })}</p>{/if}
          {#if data.listing !== 'listed'}<p class="note bad">{t(data.listing === 'unset' ? 'admin.calendars_unset' : 'admin.calendars_failed')}</p>{/if}
          <input type="hidden" name="revision" value={form?.revision ?? data.revision} />
          {#each data.calendars as { id, name, services, gone, fields } (id)}
            <fieldset class="ticks">
              <legend>{name}</legend>
              {#each fields as { service, field } (field)}
                <label><input type="checkbox" name={field} checked={ticked(field, services.includes(service))} />{t(`admin.blocks_${service}`)}</label>
              {/each}
              {#if gone}<p class="ferr">{t('admin.calendars_gone')}</p>{/if}
            </fieldset>
          {:else}
            {#if data.listing === 'listed'}<p>{t('admin.calendars_empty')}</p>{/if}
          {/each}
          <p class="help">{t('admin.calendars_delivery')}</p>
          <p class="help">{t('admin.calendars_help', { max: data.max })}</p>
          {#if data.calendars.length > 0}<button class="btn" type="submit">{t('admin.save')}</button>{/if}
        </form>
      </div>
    </Card>
  {/snippet}
</Shell>
