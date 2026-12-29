import { describe, expect, test } from 'bun:test';

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();
const base = await read('../../../../common/ui/src/styles/base.css');
const site = await read('./styles/site.css');
const shell = await read('./Shell.svelte');

/** What the rules for exactly this selector declare. */
const rules = (css: string, selector: string) =>
  [...css.replace(/\/\*.*?\*\//gs, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) => selectors!.split(',').some((s) => s.trim() === selector)).map(([, , body]) => body);

// The dark shape is drawn taller than a short page. It must not make the page longer than its grain and its footer.
describe('the page ends where its content does', () => {
  test('the frame clips the shape, and is never shorter than the window', () => {
    const frame = rules(base, '.frame').join(';');
    expect(frame).toContain('overflow:clip');
    expect(frame).toContain('position:relative');
    expect(frame).toContain('min-height');
    expect(rules(site, '.frame').join(';')).not.toContain('overflow');
    expect(site).not.toContain('overflow-x');
  });

  test('the shape, the content, the footer and the grain are all in the frame', () => {
    const frame = shell.slice(shell.indexOf('<div class="frame">'), shell.lastIndexOf('</div>'));
    for (const part of ['<Header ', '<main ', '<Footer ', '<div class="noise">']) expect(frame).toContain(part);
    expect(rules(base, '.noise').join(';')).toContain('inset:0');
  });

  test('a short page’s columns take up the rest of the window, so the footer is at its foot', () => {
    expect(rules(site, '.frame').join(';')).toContain('flex-direction:column');
    expect(rules(site, '.cols').join(';')).toContain('flex:1 0 auto');
  });
});
