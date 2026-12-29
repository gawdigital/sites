import { describe, expect, test } from 'bun:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const read = (path: string) => Bun.file(new URL(path, import.meta.url));
const source = await read('./scripts/player.js').text();
const SERVICES = ['recording', 'mix', 'mastering'];
const LOCALES = ['en', 'de', 'cs'];

const script = (from: string, strings: Record<string, string>) => `<script>${from.replace(/%([A-Z_]+)%/g, (whole, key) => (key in strings ? JSON.stringify(strings[key]) : whole))}</script>`;

/** What an MP3 file is made of: the format of its frames and how many there are. */
function mp3(bytes: Uint8Array) {
  const RATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  let at = String.fromCharCode(...bytes.slice(0, 3)) === 'ID3' ? 10 + ((bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!) : 0;
  const formats = new Set<string>();
  let frames = 0;
  // MPEG 1, layer III
  while (at + 4 <= bytes.length && bytes[at] === 0xff && (bytes[at + 1]! & 0xfe) === 0xfa) {
    const rate = [44_100, 48_000, 32_000][(bytes[at + 2]! >> 2) & 3]!;
    formats.add(`${rate} Hz, ${bytes[at + 3]! >> 6 === 3 ? 'mono' : 'stereo'}`);
    at += Math.floor((144_000 * RATES[bytes[at + 2]! >> 4]!) / rate) + ((bytes[at + 2]! >> 1) & 1);
    frames++;
  }
  // The encoder's own delay and padding, in the first frame's tag: what a browser cuts off.
  const info = Buffer.from(bytes).indexOf('Info');
  return { formats: [...formats], frames, trim: info < 0 ? [] : [...bytes.slice(info + 141, info + 144)] };
}

describe('the samples', () => {
  for (const name of SERVICES) {
    test(`${name}: both versions are of one length and format`, async () => {
      const [before, after] = await Promise.all(['before', 'after'].map(async (v) => mp3(await read(`./audio/${name}-${v}.mp3`).bytes())));
      expect(before!.frames).toBeGreaterThan(100);
      expect(before!.formats).toHaveLength(1);
      expect(before!.trim).toHaveLength(3);
      expect(after).toEqual(before!);
    });
  }
});

/** The script on a page and an audio clock of our own. */
function player({ fetches = () => Promise.resolve({ ok: true, arrayBuffer: async () => 18 }) }: { fetches?: () => Promise<unknown> } = {}) {
  const element = (dataset = {}) => {
    const classes = new Set<string>();
    const on: Record<string, () => void> = {};
    const attributes: Record<string, string> = {};
    return {
      dataset, attributes, textContent: '',
      classList: { contains: (c: string) => classes.has(c), toggle: (c: string, v: boolean) => void (v ? classes.add(c) : classes.delete(c)) },
      setAttribute: (k: string, v: string) => void (attributes[k] = v),
      addEventListener: (type: string, f: () => void) => void (on[type] = f),
      click: () => on.click!(),
    };
  };
  const parts = { '.toggle': element(), '.player': element(), '.note': element(), '.now': element(), '.next': element() };
  const find = (selector: string) => parts[selector as keyof typeof parts];
  const root = Object.assign(element({ before: 'b', after: 'a' }), { querySelector: find });
  Object.assign(parts['.toggle'], { querySelector: find });
  parts['.note'].classList.toggle('sr', true);

  const started: { when: number; from: number; gain: number; stopped?: number; ended?: () => void }[] = [];
  const page: Record<string, () => void> = {};
  let clock: Clock;
  let requests = 0;
  class Clock {
    currentTime = 0;
    state = 'suspended';
    onstatechange?: () => void;
    destination = {};
    constructor() {
      clock = this;
    }
    resume = async () => void ((this.state = 'running'), this.onstatechange?.());
    suspend = async () => void ((this.state = 'suspended'), this.onstatechange?.());
    decodeAudioData = (seconds: number, done: (b: unknown) => void) => done({ duration: seconds });
    createGain = () => {
      const gain = { value: 1, setValueAtTime: (v: number) => void (gain.value = v), setTargetAtTime: (v: number) => void (gain.value = v) };
      return { gain, connect() {} };
    };
    createBufferSource = () => {
      const node = {
        stopped: undefined as undefined | number,
        g: undefined as undefined | { gain: { value: number } },
        onended: undefined as undefined | (() => void),
        connect() {},
        start: (when: number, from: number) =>
          void started.push({ when, from, get gain() { return node.g!.gain.value; }, get stopped() { return node.stopped; }, get ended() { return node.onended; } }),
        stop: (when: number) => void (node.stopped = when),
      };
      return node;
    };
  }
  const strings = Object.fromEntries([...source.matchAll(/%([A-Z_]+)%/g)].map(([, key]) => [key!, key!]));
  new Function('document', 'window', 'navigator', 'fetch', 'addEventListener', script(source, strings).slice(8, -9))(
    { querySelector: () => root }, { AudioContext: Clock }, {}, () => (requests++, fetches()), (type: string, f: () => void) => void (page[type] = f),
  );
  return {
    started,
    leave: () => page.pagehide!(),
    get clock() { return clock; },
    get requests() { return requests; },
    get playing() { return root.classList.contains('on'); },
    label: () => parts['.now'].textContent,
    note: () => (parts['.note'].classList.contains('sr') ? '' : parts['.note'].textContent),
    toggle: () => parts['.toggle'].click(),
    press: async () => {
      parts['.player'].click();
      await Bun.sleep(1);
    },
  };
}

describe('the player', () => {
  test('loads on the first press only, and starts both versions together, the processed one heard', async () => {
    const p = player();
    expect(p.requests).toBe(0);
    await p.press();
    expect(p.requests).toBe(2);
    expect(p.playing).toBe(true);
    const [before, after] = p.started;
    expect([before!.when, before!.from]).toEqual([after!.when, after!.from]);
    expect([before!.gain, after!.gain]).toEqual([0, 1]);
  });

  test('a switch while it plays trades the volumes and restarts nothing', async () => {
    const p = player();
    await p.press();
    p.clock.currentTime = 5;
    p.toggle();
    expect(p.label()).toBe('BEFORE');
    expect(p.started.map((s) => s.gain)).toEqual([1, 0]);
    p.toggle();
    expect(p.label()).toBe('AFTER');
    expect(p.started.map((s) => s.gain)).toEqual([0, 1]);
    expect(p.started).toHaveLength(2);
  });

  test('a pause keeps the place, through a switch too', async () => {
    const p = player();
    await p.press();
    p.clock.currentTime = p.started[0]!.when + 7;
    await p.press();
    expect(p.playing).toBe(false);
    p.toggle();
    p.clock.currentTime += 60;
    await p.press();
    expect(p.requests).toBe(2);
    expect(p.started.slice(2).map((s) => s.from)).toEqual([7, 7]);
    expect(p.started.slice(2).map((s) => s.gain)).toEqual([1, 0]);
  });

  test('it pauses when the system stops the clock, and goes on from there', async () => {
    const p = player();
    await p.press();
    p.clock.currentTime = p.started[0]!.when + 3;
    await p.clock.suspend();
    expect(p.playing).toBe(false);
    await p.press();
    expect(p.playing).toBe(true);
    expect(p.started[2]!.from).toBe(3);
  });

  test('after the end it starts again from the beginning', async () => {
    const p = player();
    await p.press();
    p.clock.currentTime = 19;
    p.started[0]!.ended!();
    expect(p.playing).toBe(false);
    await p.press();
    expect(p.started[2]!.from).toBe(0);
  });

  /** A player whose two files arrive when told to. */
  function slow() {
    const waiting: ((v: unknown) => void)[] = [];
    const p = player({ fetches: () => new Promise((ok) => waiting.push(ok)) });
    const arrive = async () => {
      expect(waiting).toHaveLength(2);
      for (const ok of waiting) ok({ ok: true, arrayBuffer: async () => 18 });
      await Bun.sleep(1);
    };
    return { p, arrive };
  }

  test('it plays once both files arrive', async () => {
    const { p, arrive } = slow();
    await p.press();
    expect(p.started).toHaveLength(0);
    await arrive();
    expect(p.started).toHaveLength(2);
  });

  test('a press while it loads cancels', async () => {
    const { p, arrive } = slow();
    await p.press();
    expect(p.playing).toBe(true);
    await p.press();
    expect(p.playing).toBe(false);
    await arrive();
    expect(p.started).toHaveLength(0);
  });

  test('a clock stopped while it loads is not shown as playing, and the next press plays', async () => {
    const { p, arrive } = slow();
    await p.press();
    await p.clock.suspend();
    await arrive();
    expect(p.playing).toBe(false);
    expect(p.started).toHaveLength(0);
    await p.press();
    expect(p.playing).toBe(true);
    expect(p.started).toHaveLength(2);
  });

  test('a pause and leaving the page stop both sources and let the clock rest', async () => {
    for (const leave of [false, true]) {
      const p = player();
      await p.press();
      p.clock.currentTime = 2;
      if (leave) p.leave();
      else await p.press();
      expect(p.playing).toBe(false);
      for (const { stopped } of p.started) expect(stopped).toBeCloseTo(2.04);
      await Bun.sleep(130);
      expect(p.clock.state).toBe('suspended');
    }
  });

  test('a clock the system wakes with nothing to play is put to rest again', async () => {
    const p = player();
    await p.press();
    await p.press();
    await Bun.sleep(130);
    await p.clock.resume();
    await Bun.sleep(130);
    expect(p.clock.state).toBe('suspended');
  });

  test('a failed load says so, and the next press tries again', async () => {
    let broken = true;
    const p = player({ fetches: async () => ({ ok: !broken, status: 500, arrayBuffer: async () => 18 }) });
    await p.press();
    expect(p.playing).toBe(false);
    expect(p.note()).toBe('FAILED');
    broken = false;
    await p.press();
    expect(p.playing).toBe(true);
    expect(p.note()).toBe('');
  });
});

describe('the markup', async () => {
  // Svelte's own runtime for compiled components: it has no types.
  const server = await import('svelte/internal/server' as string);
  // The component as the server renders it, with what it imports handed in.
  const js = compile(await read('./Player.svelte').text(), { generate: 'server', filename: 'Player.svelte' }).js.code;
  const imports = [...js.matchAll(/^import (\w+) from '(.+)';$/gm)].map(([, name, path]) => ({ name: name!, path: path! }));
  const body = js.replace(/^import .*;$/gm, '').replace('export default function', 'return function');
  const values = imports.map(({ path }) => (path.includes('player.js') ? source : path.replace('?raw', '')));

  for (const locale of LOCALES) {
    test(`${locale}: two named buttons, the version heard, and the browser's players without JavaScript`, async () => {
      const { common } = (await read(`./translations/${locale}.json`).json()) as { common: Record<string, string> };
      const get = () => ({ t: (key: string) => common[key.replace('common.', '')] ?? `MISSING ${key}` });
      const Player = new Function('$', 'script', 'get', ...imports.map((i) => i.name), body)(server, script, get, ...values);
      for (const name of SERVICES) {
        const html = render(Player, { props: { name } }).body.replace(/<!--.*?-->/g, '');
        expect(html).not.toContain('MISSING');
        expect(html).not.toMatch(/%[A-Z_]+%/);
        expect(html).toContain(`data-before="./audio/${name}-before.mp3" data-after="./audio/${name}-after.mp3"`);
        expect(html).toContain(`<span class="now">${common.processed}</span><span class="sr next"> ${common.to_unprocessed}</span></button>`);
        expect(html).toContain(`<button class="player" type="button" aria-label="${common.play}">`);
        const fallback = html.match(/<noscript>.*<\/noscript>/s)![0];
        expect(fallback.match(/<audio controls/g)).toHaveLength(2);
        expect(fallback).not.toContain('<button');
      }
      expect(common.processed).not.toBe(common.unprocessed!);
    });
  }
});
