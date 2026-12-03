import { describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = import.meta.dir;
const read = async (path: string) => (await Bun.file(join(dir, path)).json()) as Record<string, unknown>;

/** One namespace per page, each a folder of `en`, `de` and `cs`. */
const namespaces = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);

describe('the page translations', () => {
  for (const ns of namespaces) {
    test(`${ns}: every locale has a plain meta description of search-result length`, async () => {
      for (const locale of ['en', 'de', 'cs']) {
        const description = (await read(join(ns, `${locale}.json`))).meta_description;
        expect(typeof description).toBe('string');
        expect((description as string).length).toBeGreaterThanOrEqual(100);
        expect((description as string).length).toBeLessThanOrEqual(165);
        expect(description).not.toMatch(/[<>@]|&\w+;/);
      }
    });
  }

  test('no page is left without a namespace', () => {
    expect(namespaces.sort()).toEqual(['contact', 'home', 'midi', 'midisupport', 'privacy', 'support', 'web']);
  });
});
