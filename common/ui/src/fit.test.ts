import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { fitScale, narrowDesktop } from './fit.ts';

// The head script is shipped verbatim (`?raw`), so the test runs its very source against stand-ins for the browser.
const source = readFileSync(new URL('./scripts/fit-head.js', import.meta.url), 'utf8');

/** The head script in a window `width` px wide (less its scrollbar): the classes and properties it sets on <html>. */
function load(width: number) {
  const props = new Map<string, string>();
  const classes = new Set<string>();
  const root = {
    clientWidth: width,
    classList: { toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)) },
    style: {
      setProperty: (k: string, v: unknown) => props.set(k, String(v)),
      getPropertyValue: (k: string) => props.get(k) ?? '',
    },
  };
  const window = { matchMedia: () => ({ matches: width >= 769 }), ResizeObserver: class {} };
  new Function('document', 'window', 'matchMedia', 'addEventListener', 'innerWidth', source)(
    { documentElement: root, querySelector: () => null },
    window,
    window.matchMedia,
    () => {},
    width,
  );
  return { fit: classes.has('fit'), props };
}

describe('the gutters shrink faster than the content', () => {
  test('120 px at the design’s width, 32 px at the narrowest desktop window, linearly between', () => {
    expect(fitScale(1440)).toEqual({ scale: 1, gutter: 120 });
    expect(fitScale(769).gutter).toBe(32);
    expect(fitScale(769).scale).toBeCloseTo(705 / 1200, 10);
    expect(fitScale(1104.5).gutter).toBeCloseTo(76, 10);
  });

  test('the column fills the window between the gutters', () => {
    for (let w = 769; w <= 1440; w += 7) {
      const { scale, gutter } = fitScale(w);
      expect(1200 * scale + 2 * gutter).toBeCloseTo(w, 9);
    }
  });

  test('the content keeps more of its size than with a whole-frame scale', () => {
    for (let w = 769; w < 1440; w += 7) expect(fitScale(w).scale).toBeGreaterThan(w / 1440);
  });
});

describe('the head script', () => {
  test('leaves the design’s width and the phone layout alone', () => {
    expect(load(1440).fit).toBeFalse();
    expect(load(1920).fit).toBeFalse();
    expect(load(768).fit).toBeFalse();
  });

  test('scales as fitScale and lays the frame out as wide as the window over the scale', () => {
    for (const w of [769, 820, 1024, 1280, 1439]) {
      const { fit, props } = load(w);
      const scale = Number(props.get('--fit'));
      const width = parseFloat(props.get('--fit-w') ?? '');
      const gutter = parseFloat(props.get('--fit-g') ?? '');
      expect(fit).toBeTrue();
      expect(scale).toBeCloseTo(fitScale(w).scale, 4);
      // on screen: never wider than the window, the column 1200 design px, the gutters as fitScale's
      expect(width * scale).toBeLessThanOrEqual(w);
      expect(width * scale).toBeGreaterThan(w - 0.1);
      expect(width - 2 * gutter).toBeCloseTo(1200, 9);
      expect(gutter * scale).toBeCloseTo(fitScale(w).gutter, 1);
    }
  });
});

test('without JavaScript, each zoom step is the scale at its narrowest window', () => {
  const steps = [...narrowDesktop().matchAll(/max-width:([\d.]+)px\)\{\.frame\{zoom:([\d.]+);/g)];
  expect(steps).toHaveLength(34);
  for (const [, max, zoom] of steps) {
    const narrowest = Math.max(769, Number(max) + 0.02 - 20);
    expect(Number(zoom)).toBeLessThanOrEqual(fitScale(narrowest).scale);
    expect(Number(zoom)).toBeCloseTo(fitScale(narrowest).scale, 3);
  }
});
