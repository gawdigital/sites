<script lang="ts">
  // Every page's document, built as the other sites' are: the frame with the shared header, the page's two columns
  // under its claim, the shared footer and the grain, then the small inline scripts. Pages ship without client-side
  // rendering, so this is the whole of what is sent.
  import type { Snippet } from 'svelte';

  import Alternates from '@gaw/i18n/Alternates.svelte';
  import { DEFAULT_LOCALE, localeOf, pathOf, routeOf } from '@gaw/i18n/locale.ts';
  import { LANG, LANG_HEAD } from '@gaw/i18n/scripts.ts';
  import Footer from '@gaw/ui/Footer.svelte';
  import Header from '@gaw/ui/Header.svelte';
  import { FIT, FIT_HEAD, MENU, SPECULATION, THEME, THEME_HEAD, TILT, TOUCH, inline } from '@gaw/ui/scripts.ts';
  import type { LangLink, NavItem } from '@gaw/ui/types.ts';
  import { page } from '$app/state';

  import { isAdmin } from './admin.ts';
  import cart from './art/cart.svg?raw';
  import logo from './art/logo.svg?raw';
  import { accent, claimLength } from './claim.ts';
  import Hatch from './Hatch.svelte';
  import { FOOT, LAUNCHED, NAV, ORIGIN, PAGES, STYLES, type PageName } from './site.ts';
  import { get } from './translations/index.ts';

  let {
    name,
    title,
    description,
    claim,
    tabs,
    nav,
    note,
    noindex = false,
    query = '',
    left,
    right,
  }: {
    name: PageName;
    title: string;
    /** One sentence for a search result or a shared link. */
    description?: string;
    /** The page's claim, with its line breaks. */
    claim: string;
    /** A service's two pages under its claim: Info, and the way to book or order it. */
    tabs?: { info: PageName; action: PageName; label: string };
    /** Links of its own under the claim: the admin's. */
    nav?: Snippet;
    /** A line under the claim: since when a legal page is in force, or that it is a draft. */
    note?: Snippet;
    /** A form's result page: never for a search engine. */
    noindex?: boolean;
    /** What the address has to keep in another language, with its `?`. */
    query?: string;
    left: Snippet;
    right: Snippet;
  } = $props();

  const i18n = get();
  const { t } = i18n;
  const meta = $derived(PAGES[name]);
  // The admin has one address in every language, so its language is the browser's and there is none to switch to.
  const admin = $derived(isAdmin(page.url.pathname));
  const locale = $derived(admin ? (i18n.locale ?? DEFAULT_LOCALE) : localeOf(page.url.pathname));
  const route = $derived(routeOf(page.url.pathname, locale));
  const langs: LangLink[] = $derived(
    admin
      ? []
      : (['en', 'de', 'cs'] as const).map((code) => ({
          code,
          label: code.toUpperCase(),
          href: pathOf(route, code) + query,
          current: code === locale,
        })),
  );
  const items: NavItem[] = $derived(
    NAV.map((id) => ({ label: t(`chrome.${id}`), href: pathOf(PAGES[id].route, locale), current: id === meta.nav })),
  );
  const labels = $derived({ menu: t('chrome.menu'), close: t('chrome.close_menu'), theme: t('chrome.theme'), soon: '' });
</script>

<svelte:head>
  <!-- Before anything renders: an English page sends a visitor who prefers German or Czech to that locale. -->
  {#if locale === DEFAULT_LOCALE && !admin}{@html inline(LANG_HEAD)}{/if}
  <!-- Before the first paint: the day or night the visitor chose (localStorage `theme`, as on the other sites), and its favicon. -->
  {@html inline(THEME_HEAD)}
  <title>{title}</title>
  {#if description}
    <meta name="description" content={description} />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="G.A.W.Studio" />
    <meta property="og:title" content={title} />
    <meta property="og:description" content={description} />
  {/if}
  {@html STYLES}
  <!-- After the styles, before the page: the desktop design scaled to the window. -->
  {@html inline(FIT_HEAD)}
  {@html SPECULATION}
  {#if LAUNCHED && name !== 'error' && !admin && !noindex}<Alternates origin={ORIGIN} route={meta.route} {locale} />{:else}<meta name="robots" content="noindex" />{/if}
</svelte:head>

<div class="frame">
  <Header badge={logo} name="G.A.W.Studio" home={pathOf('/', locale)} {items} {langs} {labels}>
    <!-- The cart comes with the orders (issue #29); until then it is only drawn. -->
    <span class="icons" aria-hidden="true"><span class="ico">{@html cart}</span></span>
  </Header>
  <!-- A phone has no room for the menu, so the cart stands beside its three dots. -->
  <span class="ico mcart" aria-hidden="true">{@html cart}</span>
  <main class="cols">
    <div class="head">
      <h1 style="--n:{claimLength(claim)}">{@html accent(claim)}</h1>
      {#if tabs}<div class="tabs">{#each [[tabs.info, t('common.info')], [tabs.action, tabs.label]] as const as [id, label] (id)}{#if id === name}<span class="tag cur" aria-current="page">{label}</span>{:else}<a class="tag" href={pathOf(PAGES[id].route, locale)}>{label}</a>{/if}{/each}</div>{/if}
      {@render nav?.()}
      {@render note?.()}
    </div>
    <div class="col a">{@render left()}<Hatch side="a" /></div>
    <div class="col b">{@render right()}<Hatch side="b" /></div>
  </main>
  <Footer {langs} themeLabel={labels.theme}><span>{@html t('chrome.copyright')}</span><nav class="fm" aria-label={t('chrome.legal')}>{#each FOOT as id (id)}<a href={pathOf(PAGES[id].route, locale)} aria-current={id === name ? 'page' : undefined}>{t(`chrome.${id}`)}</a>{/each}</nav></Footer>
  <div class="noise"></div>
</div>
{@html inline(FIT, THEME, MENU, TILT, TOUCH, LANG)}
