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
  import { FIT, FIT_HEAD, MENU, SPECULATION, THEME, TOUCH, inline } from '@gaw/ui/scripts.ts';
  import type { LangLink, NavItem } from '@gaw/ui/types.ts';
  import { page } from '$app/state';

  import { isAdmin } from './admin.ts';
  import cart from './art/cart.svg?raw';
  import logo from './art/logo.svg?raw';
  import user from './art/user.svg?raw';
  import { accent, claimLength } from './claim.ts';
  import { LAUNCHED, NAV, ORIGIN, PAGES, STYLES, type PageName } from './site.ts';
  import { get } from './translations/index.ts';

  let {
    name,
    title,
    claim,
    tabs,
    left,
    right,
  }: {
    name: PageName;
    title: string;
    /** The page's claim, with its line breaks. */
    claim: string;
    /** A service's two pages under its claim: Info, and the way to book or order it. */
    tabs?: { info: PageName; action: PageName; label: string };
    left: Snippet;
    right: Snippet;
  } = $props();

  // The shared one also picks a favicon for the theme; this site has one for both.
  const THEME_HEAD = `(function(){try{var t=localStorage.getItem("theme");if(t)document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;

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
          href: pathOf(route, code),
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
  <!-- Before the first paint: the day or night the visitor chose (localStorage `theme`, as on the other sites). -->
  {@html inline(THEME_HEAD)}
  <title>{title}</title>
  {@html STYLES}
  <!-- After the styles, before the page: the desktop design scaled to the window. -->
  {@html inline(FIT_HEAD)}
  {@html SPECULATION}
  {#if LAUNCHED && name !== 'error' && !admin}<Alternates origin={ORIGIN} route={meta.route} {locale} />{:else}<meta name="robots" content="noindex" />{/if}
</svelte:head>

<div class="frame">
  <Header badge={logo} name="G.A.W.Studio" home={pathOf('/', locale)} {items} {langs} {labels}>
    <!-- The cart and the account come with the orders (issue #29); until then they are only drawn. -->
    <span class="icons" aria-hidden="true"><span class="ico">{@html user}</span><span class="ico cart">{@html cart}<b>2</b></span></span>
  </Header>
  <main class="cols">
    <div class="head">
      <h1 style="--n:{claimLength(claim)}">{@html accent(claim)}</h1>
      {#if tabs}<div class="tabs">{#each [[tabs.info, t('common.info')], [tabs.action, tabs.label]] as const as [id, label] (id)}{#if id === name}<span class="tag cur" aria-current="page">{label}</span>{:else}<a class="tag" href={pathOf(PAGES[id].route, locale)}>{label}</a>{/if}{/each}</div>{/if}
    </div>
    <div class="col a">{@render left()}</div>
    <div class="col b">{@render right()}</div>
  </main>
  <Footer {langs} themeLabel={labels.theme}><span>{t('chrome.copyright')}</span></Footer>
  <div class="noise"></div>
</div>
{@html inline(FIT, THEME, MENU, TOUCH, LANG)}
