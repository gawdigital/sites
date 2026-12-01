// The desktop layout in a window narrower than the design: how far it is scaled and how wide its gutters are, and the
// rules that scale it. No asset imports, so the tests can load it.

/** The design's width: the desktop layout is drawn for a 1440 px window. */
const DESIGN_WIDTH = 1440;
/** The narrowest window the desktop layout is shown in; below it, the phone layout. */
const NARROWEST = 769;
/** The content column's width, in the design's pixels. */
const COLUMN = 1200;
/** The gutters on screen at the design's width and at the narrowest window. */
const GUTTER = { wide: 120, narrow: 32 } as const;

/**
 * The desktop layout in a window `width` px wide (less its scrollbar) narrower than the design: the gutters shrink
 * faster than the content, from 120 px on screen at 1440 to 32 px at 769, linearly, and the 1200 px column is scaled
 * to fill the rest. `scale` is the column's, `gutter` the gutter on screen; the frame is laid out `width / scale`
 * design pixels wide. `scripts/fit-head.js` does the same in the page.
 */
export function fitScale(width: number): { scale: number; gutter: number } {
  const w = Math.max(NARROWEST, Math.min(DESIGN_WIDTH, width));
  const gutter = GUTTER.narrow + ((GUTTER.wide - GUTTER.narrow) * (w - NARROWEST)) / (DESIGN_WIDTH - NARROWEST);
  return { scale: (width - 2 * gutter) / COLUMN, gutter };
}

/**
 * Between the mobile layout and the design's width, the desktop layout is shrunk to fit the window instead of running
 * off its right edge, its gutters faster than its content (`fitScale`). With JavaScript, `scripts/fit-head.js` marks
 * `<html>` with `fit` and the frame is scaled by a transform, continuously, and laid out as wide as the window over
 * the scale; its height keeps filling the window, and the scrollbar stays so the width the scale is taken from does
 * not change under it. A transform leaves the layout box as tall as it was, so a negative margin takes the difference
 * out of the page; the body is a flow root, or that margin would collapse through it and leave the body its full
 * height. Screen only: a printed page has its own width.
 *
 * Without JavaScript the frame is zoomed out in 20 px steps, each to the scale at its narrowest window, and spans the
 * window: the gutters are whatever the column leaves (a zoomed element takes its percentages from its parent's width,
 * unzoomed, and its own lengths zoomed). That is only the fallback: WebKit keeps zoomed text at 9 px or more while the
 * layout shrinks on.
 */
export function narrowDesktop(): string {
  const rules: string[] = [];
  for (let w = DESIGN_WIDTH; w > NARROWEST - 1; w -= 20) {
    const zoom = Math.floor(fitScale(Math.max(NARROWEST, w - 20)).scale * 1e4) / 1e4;
    rules.push(
      `@media (min-width:769px) and (max-width:${w - 0.02}px){.frame{zoom:${zoom};min-width:0;` +
        `min-height:calc(100vh / ${zoom});--gut:calc((100% - ${COLUMN}px) / 2)}}`,
    );
  }
  rules.push(
    '@media screen{html.fit{overflow-y:scroll}html.fit body{display:flow-root}' +
      'html.fit .frame{zoom:1;transform:scale(var(--fit,1));transform-origin:0 0;min-height:calc(100vh / var(--fit,1));' +
      'width:var(--fit-w,100%);min-width:0;--gut:var(--fit-g,120px);margin-bottom:var(--fit-m,0px)}}',
  );
  return rules.join('\n');
}
