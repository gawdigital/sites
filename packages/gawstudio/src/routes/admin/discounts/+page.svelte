<script lang="ts">
  // The studio's discounts: the list with a switch for each, beside the form that adds one, from a template
  // (`?new=`), or edits the one named in the address (`?edit=`). Plain forms as on the technicians' page; which
  // fields the chosen kind of discount has is told by the stylesheet, so nothing here needs JavaScript.
  import Field from '@gaw/ui/Field.svelte';
  import Select from '@gaw/ui/Select.svelte';
  import TextArea from '@gaw/ui/TextArea.svelte';
  import { FIELDS, script } from '@gaw/ui/scripts.ts';

  import { DISCOUNTS } from '#lib/admin.ts';
  import AdminNav from '#lib/AdminNav.svelte';
  import Card from '#lib/Card.svelte';
  import { conditionsText, momentText, serviceText, valueText } from '#lib/discount-text.ts';
  import Shell from '#lib/Shell.svelte';
  import { ADMIN_STYLES, FORM_STYLES } from '#lib/site.ts';
  import { get } from '#lib/translations/index.ts';

  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  const i18n = get();
  const { t } = i18n;
  type Key = Parameters<typeof t>[0];
  /** A word chosen by an id of the server's; `discounts.test.ts` checks that every one there can be exists. */
  const word = (name: string) => t(`discounts.${name}` as Extract<Key, `discounts.kind_${string}`>);
  const locale = $derived(i18n.locale ?? 'en');
  const empty = $derived(t('form.required_empty'));
  const editing = $derived(data.editing);
  // A refused form comes back as it was typed.
  const typed = $derived(form?.form === 'discount' ? form : undefined);
  const values = $derived(typed?.values ?? data.values);
  const problems = $derived(typed?.problems ?? {});
  const field = $derived((name: string) => ({ name, value: values[name] ?? '', status: empty, error: problems[name] ? `err-${name}` : undefined }));
  const choice = $derived((name: string, options: readonly string[]) => ({ name, status: empty, placeholder: '–', value: values[name] || options[0], options: options.map((value) => ({ value, label: word(`${name}_${value}`) })) }));
  const action = $derived(editing ? `${DISCOUNTS}?edit=${editing.id}&/save` : `${DISCOUNTS}?${data.template ? `new=${data.template}&` : ''}/add`);
</script>

<svelte:head>{@html FORM_STYLES}{@html ADMIN_STYLES}</svelte:head>

{#snippet wrong(name: string)}
  {@const problem = problems[name]}
  {#if problem}<p class="ferr" id="err-{name}">{word(`error_${problem.error}`)}{#if problem.at} ({problem.at}){/if}</p>{/if}
{/snippet}

{#snippet ticks(name: string, legend: string, fields: { id: string; field: string }[])}
  <fieldset class="ticks" aria-describedby={problems[name] ? `err-${name}` : undefined}>
    <legend>{legend}</legend>
    {#each data.choices.services as service, i (service.id)}
      <label><input type="checkbox" name={fields[i]!.field} checked={Boolean(values[fields[i]!.field])} />{serviceText(service.id, t)}</label>
    {/each}
    {@render wrong(name)}
  </fieldset>
{/snippet}

{#snippet toggle(name: string, title: string, text: string)}
  <label class="fsw"><input type="checkbox" {name} checked={Boolean(values[name])} aria-describedby={problems[name] ? `err-${name}` : undefined} /><span class="sw" aria-hidden="true"></span><span><b>{title}</b>{text}</span></label>
{/snippet}

<Shell name="admin" title={t('discounts.page_title')} claim={t('discounts.claim')}>
  {#snippet nav()}<AdminNav current={DISCOUNTS} />{/snippet}
  {#snippet left()}
    <!-- On a phone the form comes first only while it is the one being worked on: what was done is told in the list. -->
    <Card free order={editing || typed || data.template ? 2 : 0}>
      <h2>{t('admin.discounts')}</h2>
      {#if form && form.form !== 'discount'}<p class="note bad" role="alert">{t(form.reason === 'used' ? 'discounts.used_conflict' : 'discounts.switch_conflict')}</p>{/if}
      {#if data.done && !form}<p class="note ok" role="status">{word(`done_${data.done}`)}</p>{/if}
      <ul class="techs">
        {#each data.discounts as discount (discount.id)}
          {@const name = discount.names[locale as 'en']}
          {@const value = valueText(discount, locale)}
          <li class={{ off: discount.state === 'off' || discount.state === 'ended' }}>
            <h3>{name}{#if value}<span class="cut">{value}</span>{/if}<span class={['tag', discount.state === 'running' && 'on']}>{word(`state_${discount.state}`)}</span>{#if discount.offered}<span class="tag">{t('discounts.offered')}</span>{/if}</h3>
            <p>{word(`application_${discount.application}`)}{#if discount.code}: <b class="code">{discount.code}</b>{/if}</p>
            {#if discount.audience === 'customers'}<p>{t('discounts.chosen', { count: discount.customers })}</p>{/if}
            {#if discount.validFrom > 0}<p>{t('discount.from', { day: momentText(discount.validFrom, locale) })}</p>{/if}
            <ul class="terms">{#each conditionsText(discount, t, locale) as condition (condition)}<li>{condition}</li>{/each}</ul>
            <p>{discount.totalLimit === undefined ? t('discounts.uses', { count: discount.inUse }) : t('discounts.uses_of', { count: discount.inUse, limit: discount.totalLimit })}</p>
            <div class="acts">
              {#if editing?.id === discount.id}
                <strong>{t('admin.editing')}</strong>
              {:else}
                <a class="btn" href="{DISCOUNTS}?edit={discount.id}" aria-label="{t('admin.edit')}: {name}">{t('admin.edit')}</a>
              {/if}
              <form method="POST" action="{DISCOUNTS}?/switch">
                <input type="hidden" name="id" value={discount.id} />
                <input type="hidden" name="revision" value={discount.revision} />
                <button class="btn quiet" name="active" value={discount.active ? 'off' : 'on'} aria-label="{t(discount.active ? 'admin.switch_off' : 'admin.switch_on')}: {name}">{t(discount.active ? 'admin.switch_off' : 'admin.switch_on')}</button>
              </form>
              <!-- Deleting asks for two steps without a script: only what is switched off already can go. -->
              {#if discount.used === 0 && !discount.active}
                <form method="POST" action="{DISCOUNTS}?/remove">
                  <input type="hidden" name="id" value={discount.id} />
                  <input type="hidden" name="revision" value={discount.revision} />
                  <button class="btn quiet" aria-label="{t('discounts.remove')}: {name}">{t('discounts.remove')}</button>
                </form>
              {/if}
            </div>
          </li>
        {:else}
          <li><p>{t('discounts.nobody')}</p></li>
        {/each}
      </ul>
    </Card>
  {/snippet}
  {#snippet right()}
    <Card free order={1}>
      <!-- The fields' script finds the form by this id. -->
      <div class="fg" id="contact" style="align-self:stretch">
        <form class="cform" method="POST" {action}>
          <h2 class="big">{editing ? t('discounts.edit_title') : t('discounts.add_title')}</h2>
          <p>{t(editing ? 'discounts.edit_text' : 'discounts.add_text')}</p>
          {#if !editing}
            <ul class="temps" aria-label={t('discounts.templates')}>
              {#each data.templates as template (template)}<li><a class={['tag', template === (data.template ?? 'campaign') && 'cur']} href="{DISCOUNTS}?new={template}" aria-current={template === (data.template ?? 'campaign') ? 'true' : undefined}>{word(`template_${template}`)}</a></li>{/each}
            </ul>
            <p class="help">{word(`about_${data.template ?? 'campaign'}`)}</p>
          {/if}
          {#if editing && !editing.active}<p>{t('discounts.edit_off')}</p>{/if}
          {#if typed}<p class="note bad" role="alert">{t(typed.reason === 'conflict' ? 'discounts.conflict' : 'admin.invalid')}</p>{/if}
          {#if editing}<input type="hidden" name="revision" value={typed?.revision ?? editing.revision} />{/if}

          <h2>{t('discounts.name')}</h2>
          <p class="help">{t('discounts.name_help')}</p>
          {#each ['cs', 'en', 'de'] as const as code (code)}
            <div><Field label={word(`name_${code}`)} {...field(`name_${code}`)} maxlength={80} />{@render wrong(`name_${code}`)}</div>
          {/each}

          <h2>{t('discounts.value')}</h2>
          <Select label={t('discounts.kind')} {...choice('kind', data.choices.kinds)} />
          <div class="only-percent"><Field label={t('discounts.rate')} {...field('rate')} required={false} inputmode="decimal" />{@render wrong('rate')}</div>
          <div class="frow only-amount">
            <div><Field label={t('discounts.amount', { currency: 'CZK' })} {...field('amount_czk')} required={false} inputmode="decimal" />{@render wrong('amount_czk')}</div>
            <div><Field label={t('discounts.amount', { currency: 'EUR' })} {...field('amount_eur')} required={false} inputmode="decimal" />{@render wrong('amount_eur')}</div>
          </div>
          <p class="help only-amount">{t('discounts.amount_help')}</p>
          <div class="only-tiers">
            <div class="tiers">
              {#each data.choices.tiers as tier (tier.field)}<Field label={t('discounts.tier', { count: tier.tracks })} {...field(tier.field)} required={false} inputmode="decimal" />{/each}
            </div>
            {@render wrong('tiers')}
          </div>
          <p class="help only-tiers">{t('discounts.tiers_help')}</p>
          {@render ticks('services', t('discounts.services'), data.choices.services)}

          <h2>{t('discounts.how')}</h2>
          <div><Select label={t('discounts.application')} {...choice('application', data.choices.applications)} />{@render wrong('application')}</div>
          <div class="only-code"><Field label={t('discount.code')} {...field('code')} required={false} maxlength={60} />{@render wrong('code')}</div>
          <p class="help only-code">{t('discounts.code_help')}</p>
          <Select label={t('discounts.audience')} {...choice('audience', data.choices.audiences)} />
          <div class="only-customers"><TextArea label={t('discounts.customers')} {...field('customers')} rows={4} required={false} />{@render wrong('customers')}</div>
          <p class="help only-customers">{t('discounts.customers_help')}</p>

          <h2>{t('discounts.when')}</h2>
          <div><Field label={t('discounts.from')} type="datetime-local" {...field('from')} required={false} />{@render wrong('from')}</div>
          <div><Field label={t('discounts.to')} type="datetime-local" {...field('to')} required={false} />{@render wrong('to')}</div>
          <p class="help">{t('discounts.when_help')}</p>

          <h2>{t('discounts.conditions')}</h2>
          <p class="help">{t('discounts.conditions_help')}</p>
          <div><Field label={t('discounts.min_tracks')} {...field('min_tracks')} required={false} inputmode="numeric" />{@render wrong('min_tracks')}</div>
          <div class="frow">
            <div><Field label={t('discounts.min_amount', { currency: 'CZK' })} {...field('min_czk')} required={false} inputmode="decimal" />{@render wrong('min_czk')}</div>
            <div><Field label={t('discounts.min_amount', { currency: 'EUR' })} {...field('min_eur')} required={false} inputmode="decimal" />{@render wrong('min_eur')}</div>
          </div>
          <p class="help">{t('discounts.min_amount_help')}</p>
          {@render ticks('requires', t('discounts.requires'), data.choices.services.map(({ id, required }) => ({ id, field: required })))}
          <div>{@render toggle('first_order', t('discounts.first_order'), t('discounts.first_order_text'))}{@render wrong('first_order')}</div>
          <div><Field label={t('discounts.customer_limit')} {...field('customer_limit')} required={false} inputmode="numeric" />{@render wrong('customer_limit')}</div>
          <div><Field label={t('discounts.total_limit')} {...field('total_limit')} required={false} inputmode="numeric" />{@render wrong('total_limit')}</div>
          {@render toggle('stackable', t('discounts.stackable'), t('discounts.stackable_text'))}

          <button class="btn" type="submit">{t(editing ? 'admin.save' : 'admin.add')}</button>
          {#if editing}<a class="back" href={DISCOUNTS}>{t('discounts.cancel')}</a>{/if}
        </form>
      </div>
    </Card>
  {/snippet}
</Shell>
{@html script(FIELDS, { FILLED: t('form.filled'), INVALID: t('form.not_valid'), EMPTY: empty })}
