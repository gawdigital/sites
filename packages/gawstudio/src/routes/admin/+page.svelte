<script lang="ts">
  // The studio's technicians: the list with a switch for each, beside the form that adds one or edits the one
  // named in the address (`?edit=`). Plain forms, posted to the page's actions; nothing here needs JavaScript.
  import Field from '@gaw/ui/Field.svelte';
  import { FIELDS, script } from '@gaw/ui/scripts.ts';

  import { ADMIN } from '#lib/admin.ts';
  import AdminNav from '#lib/AdminNav.svelte';
  import Card from '#lib/Card.svelte';
  import Shell from '#lib/Shell.svelte';
  import { ADMIN_STYLES, FORM_STYLES } from '#lib/site.ts';
  import { get } from '#lib/translations/index.ts';
  import { OTHER_PRICE } from '#lib/other-price.ts';

  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  const i18n = get();
  const { t } = i18n;
  const empty = $derived(t('form.required_empty'));
  const editing = $derived(data.editing);
  // A refused form comes back as it was typed.
  const typed = $derived(form?.form === 'technician' ? form : undefined);
  const values = $derived(typed?.values ?? data.values);
  const others = $derived(typed?.others ?? data.others);
  const errors = $derived(typed?.errors ?? {});
  const money = (amount: number, currency: string) => new Intl.NumberFormat(i18n.locale, { style: 'currency', currency }).format(amount / 100);
  const number = (n: number) => new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 3 }).format(n);
  /** Every service has its words (`page.test.ts` checks it), but its id comes as a plain string. */
  const serviceName = (id: string) => t(`admin.service_${id}` as Extract<Parameters<typeof t>[0], `admin.service_${string}`>);
  /** What a typed price is the other way; `{}` stands for the amount in the script's text. */
  const otherText = (price: string, withVat: boolean) => t(withVat ? 'admin.other_net' : 'admin.other_gross', { price });
  const vat = $derived({ rate: data.vatRateBp, locale: i18n.locale, net: otherText('{}', true), gross: otherText('{}', false) });
  const field = $derived((name: string) => ({ name, value: values[name] ?? '', status: empty, error: errors[name] ? `err-${name}` : undefined }));
</script>

<svelte:head>{@html FORM_STYLES}{@html ADMIN_STYLES}</svelte:head>

{#snippet wrong(name: string)}
  {@const error = errors[name]}
  {#if error}<p class="ferr" id="err-{name}">{t(`admin.error_${error}`)}</p>{/if}
{/snippet}

<Shell name="admin" title={t('admin.page_title')} claim={t('admin.claim')}>
  {#snippet nav()}<AdminNav current={ADMIN} />{/snippet}
  {#snippet left()}
    <!-- On a phone the form comes first only while it is the one being worked on: what was done is told in the list. -->
    <Card free order={editing || typed ? 2 : 0}>
      <h2>{t('admin.technicians')}</h2>
      {#if form?.form === 'switch'}<p class="note bad" role="alert">{t('admin.switch_conflict')}</p>{/if}
      {#if data.done && !form}<p class="note ok" role="status">{t(`admin.done_${data.done}`)}</p>{/if}
      <ul class="techs">
        {#each data.technicians as technician (technician.id)}
          <li class={{ off: !technician.active }}>
            <h3>{technician.name} <small>{technician.id}</small>{#if !technician.active}<span class="tag">{t('admin.off')}</span>{/if}</h3>
            <p>{t('admin.capacity_of', { mixes: number(technician.capacity) })}</p>
            {#if technician.prices.length}
              <p class="basis">{t('admin.prices_basis')}</p>
              <dl>
                {#each technician.prices as price (price.service)}
                  <dt>{serviceName(price.service)}</dt>
                  <dd>{#each price.amounts as { net, gross, withVat, currency } (currency)}<span>{#if withVat}{money(net, currency)} / <b>{money(gross, currency)}</b>{:else}<b>{money(net, currency)}</b> / {money(gross, currency)}{/if}</span>{/each}</dd>
                {/each}
              </dl>
            {:else}
              <p>{t('admin.no_prices')}</p>
            {/if}
            <div class="acts">
              {#if editing?.id === technician.id}
                <strong>{t('admin.editing')}</strong>
              {:else}
                <a class="btn" href="{ADMIN}?edit={technician.id}" aria-label="{t('admin.edit')}: {technician.name}">{t('admin.edit')}</a>
              {/if}
              <form method="POST" action="{ADMIN}?/switch">
                <input type="hidden" name="id" value={technician.id} />
                <input type="hidden" name="revision" value={technician.revision} />
                <button class="btn quiet" name="active" value={technician.active ? 'off' : 'on'} aria-label="{t(technician.active ? 'admin.switch_off' : 'admin.switch_on')}: {technician.name}">{t(technician.active ? 'admin.switch_off' : 'admin.switch_on')}</button>
              </form>
            </div>
          </li>
        {:else}
          <li><p>{t('admin.nobody')}</p></li>
        {/each}
      </ul>
    </Card>
  {/snippet}
  {#snippet right()}
    <Card free order={1}>
      <!-- The fields' script finds the form by this id. -->
      <div class="fg" id="contact" style="align-self:stretch">
        <form class="cform" method="POST" action={editing ? `${ADMIN}?edit=${editing.id}&/save` : `${ADMIN}?/add`}>
          <h2 class="big">{editing ? t('admin.edit_title', { name: editing.name }) : t('admin.add_title')}</h2>
          <p>{t(editing ? 'admin.edit_text' : 'admin.add_text')}</p>
          {#if editing && !data.technicians.find((technician) => technician.id === editing.id)?.active}<p>{t('admin.edit_off')}</p>{/if}
          {#if typed}<p class="note bad" role="alert">{t(typed.reason === 'conflict' ? 'admin.conflict' : 'admin.invalid')}</p>{/if}
          {#if editing}
            <input type="hidden" name="revision" value={typed?.revision ?? editing.revision} />
          {:else}
            <div><Field label={t('admin.id')} {...field('id')} maxlength={32} />{@render wrong('id')}</div>
            <p class="help">{t('admin.id_help')}</p>
          {/if}
          <div><Field label={t('admin.name')} {...field('name')} maxlength={60} />{@render wrong('name')}</div>
          <div class="frow">
            <div><Field label={t('admin.capacity')} {...field('capacity')} inputmode="decimal" />{@render wrong('capacity')}</div>
            <div><Field label={t('admin.position')} {...field('position')} inputmode="numeric" />{@render wrong('position')}</div>
          </div>
          <p class="help">{t('admin.capacity_help', { mastering: number(data.masteringLoad) })}</p>
          <h2>{t('admin.prices')}</h2>
          <p class="help">{t('admin.prices_help')}</p>
          <label class="fsw"><input type="checkbox" name="vat" checked={Boolean(values.vat)} /><span class="sw" aria-hidden="true"></span><span><b>{t('admin.with_vat')}</b>{t('admin.with_vat_text', { percent: number(data.vatRateBp / 100) })}</span></label>
          {#each data.services as service (service.id)}
            {@const name = serviceName(service.id)}
            <h3>{name}</h3>
            <div class="frow">
              {#each service.fields as price (price.field)}
                <div><Field label="{price.currency} · {name}" {...field(price.field)} required={false} inputmode="decimal" />{@render wrong(price.field)}<p class="other" data-price={price.field} data-currency={price.currency}>{others[price.field] === undefined ? '' : otherText(money(others[price.field]!, price.currency), Boolean(values.vat))}</p></div>
              {/each}
            </div>
          {/each}
          <button class="btn" type="submit">{t(editing ? 'admin.save' : 'admin.add')}</button>
          {#if editing}<a class="back" href={ADMIN}>{t('admin.cancel')}</a>{/if}
        </form>
      </div>
    </Card>
  {/snippet}
</Shell>
{@html script(FIELDS, { FILLED: t('form.filled'), INVALID: t('form.not_valid'), EMPTY: empty })}
{@html script(OTHER_PRICE, { VAT: vat })}
