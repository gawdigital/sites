import { describe, expect, test } from 'bun:test';

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();
const base = await read('../../../../common/ui/src/styles/base.css');
const fields = await read('../../../../common/ui/src/styles/form-fields.css');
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

  test('a short page’s footer takes up the rest of the window, so it is at its foot', () => {
    expect(rules(site, '.frame').join(';')).toContain('flex-direction:column');
    expect(rules(site, '.footer').join(';')).toContain('margin-top:auto');
  });
});

// Both columns end with the hatch's room; the stylesheet shows the hatch only where the column is the shorter one.
describe('the hatch at the foot of the shorter column', () => {
  test('is at the end of both columns of every page, hidden from screen readers', async () => {
    expect(shell).toContain('{@render left()}<Hatch side="a" /></div>');
    expect(shell).toContain('{@render right()}<Hatch side="b" /></div>');
    expect(await read('./Hatch.svelte')).toContain('<div class="room" aria-hidden="true">');
  });

  test('takes only the room there is, adds none, and is drawn where there is enough of it', () => {
    const [room, phone] = rules(site, '.room');
    for (const part of ['flex:1 1 0', 'min-height:0', 'container-type:size', 'z-index:-1']) expect(room).toContain(part);
    expect(phone).toBe('display:none');
    expect(rules(site, '.hatch').join(';')).toContain('display:none;position:absolute');
    expect(site).toMatch(/@container \(min-height:\d+px\)\{\.hatch\{display:block\}\}/);
  });
});

test('a card casts the shared shadow, none of its own, and a plain one clips nothing', () => {
  expect(rules(base, '.card').join(';')).toContain('box-shadow:');
  for (const selector of ['.card', '.card.plain', '.card.sq', '.card.map', '.card.free']) expect(rules(site, selector).join(';')).not.toContain('box-shadow');
  expect(rules(site, '.card.plain').join(';')).toContain('overflow:visible');
});

test('a date is a field like any other, aligned to the left', () => {
  const selector = '.fg .cform .fbox input::-webkit-date-and-time-value';
  expect(rules(fields, selector).join(';')).toContain('text-align:left');
});

test('the icons are the ones the page and its manifest ask for', async () => {
  const app = await read('../app.html');
  const manifest = await Bun.file(new URL('../../static/manifest.webmanifest', import.meta.url)).json();
  const linked = [...app.matchAll(/href="(\/[^"]+)"/g)].map(([, href]) => href!);
  const icons = [...linked, '/favicon-light.png', '/favicon.ico', ...manifest.icons.map((icon: { src: string }) => icon.src)];
  for (const icon of icons) expect(await Bun.file(new URL(`../../static${icon}`, import.meta.url)).exists()).toBe(true);
});

// The logo, the claims, the menu, the quotes and the hatch are one orange. Each theme names it once; the glows need it as r,g,b.
describe('one orange in each theme', () => {
  const themes = { dark: ':root', light: ':root[data-theme="light"]' };
  const value = (body: string, name: string) => body.match(new RegExp(`(?:^|;|\\s)${name}:([^;]+)`))?.[1];

  for (const [theme, selector] of Object.entries(themes))
    test(theme, () => {
      const [root] = rules(site, selector);
      const orange = value(root!, '--orange')!;
      expect(orange).toMatch(/^#[0-9a-f]{6}$/);
      const rgb = [1, 3, 5].map((at) => parseInt(orange.slice(at, at + 2), 16)).join();
      for (const name of ['--xr', '--xr2', '--xm']) expect(value(root!, name)).toBe(rgb);
      for (const name of ['--x', '--xt', '--xg', '--sel']) expect(value(root!, name)).toBe('var(--orange)');
    });

  test('and nothing else sets it', async () => {
    const css = site + (await read('./styles/form.css')) + (await read('./styles/admin.css'));
    for (const name of ['--orange', '--x', '--xt', '--xg']) expect([...css.matchAll(new RegExp(`${name}:`, 'g'))]).toHaveLength(2);
  });

  test('the colours written out by day are the tokens', () => {
    const [root] = rules(site, themes.light);
    const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join();
    const fade = rules(site, ':root[data-theme="light"] .card>img+.in>:first-child::after').join();
    const panel = value(root!, '--panel')!;
    expect(fade).toContain(`${panel} 290px`);
    const stops = [...fade.matchAll(/rgba\((\d+,\d+,\d+),/g)].map(([, stop]) => stop);
    expect(new Set(stops)).toEqual(new Set([rgb(panel)]));
    expect(value(rules(site, ':root[data-theme="light"] .btn.go')[0]!, '--br')).toBe(rgb(value(root!, '--green')!));
  });
});
