import { describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';

import { claimLength } from './claim.ts';
import { LEGAL } from './legal.ts';

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();
const HEAD = ['page_title', 'meta_description', 'claim', 'draft', 'in_force'];
const copyOf = async (page: string, locale: string) => JSON.parse(await read(`./translations/${page}/${locale}.json`)) as Record<string, string>;
const site = (await read('./site.ts')) + (await read('./studio.ts'));
const shell = await read('./Shell.svelte');
const legal = await read('./Legal.svelte');

for (const [page, columns] of Object.entries(LEGAL))
  describe(`/${page}`, () => {
    for (const locale of ['en', 'de', 'cs']) {
      test(`${locale}: shows every text of its translation file, and asks for none that is missing`, async () => {
        const copy = JSON.parse(await read(`./translations/${page}/${locale}.json`)) as Record<string, string>;
        const shown = columns.flat().flatMap(([id, count]) => [`${id}_title`, ...Array.from({ length: count }, (_, i) => `${id}_${i + 1}`)]);
        expect([...HEAD, ...shown].sort()).toEqual(Object.keys(copy).sort());
      });

      test(`${locale}: every value it takes is given, its claim is as large as the menu pages'`, async () => {
        const copy = JSON.parse(await read(`./translations/${page}/${locale}.json`)) as Record<string, string>;
        for (const [, name] of Object.values(copy).join().matchAll(/\{\{(\w+)\}\}/g)) expect(legal).toMatch(name === 'from' ? /\{ \.\.\.values, from \}/ : new RegExp(`^    ${name}: `, 'm'));
        expect(claimLength(copy.claim!)).toBe(12);
      });
    }

    test('is prerendered, has a route, and every page links to it', async () => {
      expect(await read('../../vite.config.ts')).toMatch(new RegExp(`const PAGES = \\[.*'/${page}'`));
      expect(readdirSync(new URL('../routes/[[lang=locale]]', import.meta.url))).toContain(page);
      expect(site).toMatch(new RegExp(`FOOT: readonly LegalPage\\[\\] = \\[.*'${page}'`));
      expect(shell).toMatch(/<nav class="fm" aria-label=\{t\('chrome\.legal'\)\}>\{#each FOOT as id/);
    });
  });

// The two texts name what the visitor's browser keeps and how long; the code decides it.
test('the privacy page names what the site really stores', async () => {
  const cookie = await read('./server/discount-cookie.ts');
  const [, name] = cookie.match(/DISCOUNT_COOKIE = '([^']+)'/)!;
  const [, days] = cookie.match(/DAYS = (\d+)/)!;
  for (const locale of ['en', 'de', 'cs']) {
    const { storage_2 } = JSON.parse(await read(`./translations/privacy/${locale}.json`));
    expect(storage_2).toContain(`<strong>${name}:`);
    expect(storage_2).toMatch(new RegExp(`\\b${days}\\b`));
  }
  // The localStorage keys of the shared scripts and of the order pages' own, each with a paragraph of its own.
  const scripts = await Promise.all(['ui/src/scripts/theme.js', 'ui/src/scripts/theme-head.js', 'i18n/src/scripts/choice.js', 'i18n/src/scripts/redirect.js'].map((path) => read(`../../../../common/${path}`)));
  scripts.push(await read('./order-price.ts'));
  const kept = new Set(scripts.flatMap((code) => [...code.matchAll(/localStorage\.[gs]etItem\(['"](\w+)/g)].map((m) => m[1]!)));
  expect([...kept].sort()).toEqual(['currency', 'lang', 'theme']);
  for (const locale of ['en', 'de', 'cs']) {
    const copy = await copyOf('privacy', locale);
    for (const key of kept) expect([copy.storage_3, copy.storage_4, copy.storage_5].some((text) => text!.startsWith(`<strong>${key}:`))).toBe(true);
  }
});

test('the site is not launched with drafts', () => {
  expect(site.includes('LAUNCHED = true') && /LEGAL_FROM: string \| undefined = undefined/.test(site)).toBe(false);
});

// Civil Code § 1830a: from 2027 a consumer withdraws on the site itself, by a function named so.
test('the terms name the withdrawal function of the site, before the other ways', async () => {
  for (const [locale, label] of [['en', '“Withdraw from contract”'], ['de', '„Vertrag widerrufen“'], ['cs', '„Odstoupit od&nbsp;smlouvy“']] as const)
    expect((await copyOf('terms', locale)).withdrawal_2!.replace('od smlouvy', 'od&nbsp;smlouvy')).toContain(label);
});

// The pages print a note only beside a discount that does not combine (`discount-text.ts`), never beside each.
test('the terms promise a note on combining only where there is one', async () => {
  for (const [locale, when] of [['en', /^If a discount cannot/], ['de', /^Lässt sich ein Rabatt nicht/], ['cs', /^Nelze-li slevu/]] as const)
    expect((await copyOf('terms', locale)).discount_2).toMatch(when);
});

test('the legal pages stay formal', async () => {
  const informal = { de: /(?<!\p{L})(?:du|dich|dir|dein\p{L}*)(?!\p{L})/iu, cs: /(?<!\p{L})(?:ty|tě|tebe|tobě|tebou|tvůj|tv(?:á|é|ou|oje|ého|ému|ých|ým|ými)|jsi|sis|můžeš|najdeš)(?!\p{L})/iu };
  for (const page of Object.keys(LEGAL)) for (const [locale, words] of Object.entries(informal)) expect(Object.values(await copyOf(page, locale)).join('\n')).not.toMatch(words);
});

// Agreed with the owner: moved free of charge until 48 hours before, all money back until 7 days before, half until 48 hours.
test('the terms say what moving and cancelling a recording slot costs', async () => {
  for (const locale of ['en', 'de', 'cs']) {
    const { recording_2: move, recording_3: cancel } = await copyOf('terms', locale);
    expect([move!.match(/\d+/g), cancel!.match(/\d+/g)]).toEqual([['48'], ['7', '48']]);
  }
});

// The one exception from "no e-mail address of ours": the law asks for both in the terms.
test('the e-mail address and the phone number are in the legal pages alone', async () => {
  const [, mail, phone] = site.match(/REACH = \{ mail: '([^']+)', phone: '([^']+)' \}/)!;
  const using: string[] = [];
  for (const path of new Bun.Glob('**/*.{ts,svelte,json}').scanSync(new URL('..', import.meta.url).pathname)) {
    if (path.endsWith('.test.ts')) continue;
    const text = await read(`../${path}`);
    if (/\bREACH\b/.test(text) || text.includes(mail!) || text.includes(phone!)) using.push(path);
  }
  expect(using.sort()).toEqual(['lib/Legal.svelte', 'lib/site.ts']);
  for (const locale of ['en', 'de', 'cs']) {
    expect((await copyOf('terms', locale)).provider_3).toMatch(/\{\{mail\}\}.*\{\{phone\}\}/);
    expect((await copyOf('privacy', locale)).controller_2).toContain('{{mail}}');
  }
});
