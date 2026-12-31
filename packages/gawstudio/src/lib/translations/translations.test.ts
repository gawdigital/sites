import { describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = import.meta.dir;
const read = async (path: string) => (await Bun.file(join(dir, path)).json()) as Record<string, unknown>;

/** Every key of a translation file, nested ones as `a.b`. */
const keys = (o: Record<string, unknown>, prefix = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    typeof v === 'string' ? [prefix + k] : keys(v as Record<string, unknown>, `${prefix}${k}.`),
  );

/** The `{{placeholders}}` of every string, by key. */
const params = (o: Record<string, unknown>, prefix = ''): Record<string, string[]> =>
  Object.assign(
    {},
    ...Object.entries(o).map(([k, v]) =>
      typeof v === 'string'
        ? { [prefix + k]: [...v.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort() }
        : params(v as Record<string, unknown>, `${prefix}${k}.`),
    ),
  );

const namespaces = ['', ...readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)];

/** Who is not on first-name terms: the admin, for the studio's own people, and the legal pages. */
const FORMAL = ['admin', 'discounts', 'terms', 'privacy'];

describe('the translation files', () => {
  for (const ns of namespaces) {
    test(`${ns || 'the base strings'}: German and Czech have English's keys and placeholders`, async () => {
      const en = await read(join(ns, 'en.json'));
      for (const locale of ['de', 'cs']) {
        const other = await read(join(ns, `${locale}.json`));
        expect(keys(other).sort()).toEqual(keys(en).sort());
        expect(params(other)).toEqual(params(en));
      }
    });
  }

  // The studio is on first-name terms with its customers in Czech, but for `FORMAL`.
  test('Czech addresses the customer informally', async () => {
    const texts = (tree: object): string[] => Object.values(tree).flatMap((v) => (typeof v === 'string' ? v : texts(v)));
    const formalIn = (copy: string) =>
      copy.match(/(?<!\p{L})(?:vás|vám|vámi|váš|vaš\p{L}*|\p{L}+te)(?!\p{L})/giu) ?? [];
    for (const word of ['Vyberte', 'zkuste', 'Nechte', 'svěřte', 'Buďte', 'jste', 'napíšete', 'vaše', 'Vám']) expect(formalIn(`A ${word}.`)).toEqual([word]);
    expect(formalIn('Tvoje věta je ještě text, vyber.')).toEqual([]);
    for (const ns of namespaces.filter((n) => !FORMAL.includes(n))) {
      const copy = texts(await read(join(ns, 'cs.json'))).join('\n');
      expect({ ns, formal: formalIn(copy) }).toEqual({ ns, formal: [] });
    }
  });

  test('German is on first-name terms too', async () => {
    const formalIn = (copy: string) => copy.match(/(?<!\p{L})(?:Ihr(?:e[nmrs]?)?|Ihnen|\p{L}+en Sie)(?!\p{L})/gu) ?? [];
    for (const words of ['Ihre', 'Ihnen', 'Hören Sie']) expect(formalIn(`Ja, ${words}.`)).toEqual([words]);
    for (const ns of namespaces.filter((n) => !FORMAL.includes(n))) {
      // A listener's quote speaks of the studio: `Ihre Master` is theirs, not yours.
      const { quote: _, ...copy } = await read(join(ns, 'de.json'));
      expect({ ns, formal: formalIn(JSON.stringify(copy)) }).toEqual({ ns, formal: [] });
    }
  });

  test('files go through the site itself, and no page is titled with a slogan', async () => {
    for (const locale of ['en', 'de', 'cs']) {
      for (const ns of namespaces) expect(JSON.stringify(await read(join(ns, `${locale}.json`)))).not.toMatch(/wetransfer/i);
      expect((await read(`home/${locale}.json`)).page_title).toBe('G.A.W.Studio');
      for (const ns of ['recording', 'mix', 'mastering', 'contact', 'terms', 'privacy', 'tour']) expect((await read(`${ns}/${locale}.json`)).page_title).toMatch(/^[^·]+ · G\.A\.W\.Studio$/);
    }
  });

  test('no page is left without a namespace', () => {
    expect(namespaces.sort()).toEqual(['', 'admin', 'contact', 'discounts', 'home', 'mastering', 'mix', 'offer', 'privacy', 'recording', 'terms', 'tour']);
  });
});
