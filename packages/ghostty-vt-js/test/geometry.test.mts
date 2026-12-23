/**
 * Tests for TerminalGeometry — the geometry authority arithmetic (the geometry-authority design).
 *
 * Measurement and host-box reading are injected, so every conversion is
 * testable with no DOM. Run: bun test test/geometry.test.mts
 */

import { test } from "bun:test";
import { strict as assert } from "node:assert";

import { TerminalGeometry, deviceSpan, measureCellWithCanvas, readHostContentBox, type CellFont, type CellMetrics } from "../src/browser-terminal/geometry.ts";


const cell = (width: number, height: number): CellMetrics => ({ width, height, baseline: height * 0.8 });

function make(opts: {
  host: { width: number; height: number };
  cell?: CellMetrics;
  dpr?: number;
  padding?: number;
}) {
  let host = opts.host;
  const geom = new TerminalGeometry({
    measureCell: () => opts.cell ?? cell(7.2, 15),
    readHostBox: () => host,
    devicePixelRatio: opts.dpr ?? 1,
    padding: opts.padding ?? 0,
  });
  return { geom, setHost: (h: { width: number; height: number }) => { host = h; } };
}

// ─── proposal: host box ÷ cell, floored, no scrollbar reservation ────────────
test("proposal: host ÷ cell, fractional advance, no scrollbar reservation", () => {
  const { geom } = make({ host: { width: 1000, height: 600 }, cell: cell(10, 20) });
  assert.deepEqual(geom.proposal, { cols: 100, rows: 30 }, "exact fit");

  // Fractional advance is preserved: 1000 / 7.2 = 138.88 -> 138 cols.
  // (The old ceil-to-8px would have yielded 125 — 13 columns lost.)
  const frac = make({ host: { width: 1000, height: 600 } });
  assert.equal(frac.geom.proposal.cols, 138, "fractional advance keeps columns");

  // No 15px scrollbar reservation: 1000/10 = 100, not floor(985/10) = 98.
  assert.equal(make({ host: { width: 1000, height: 600 }, cell: cell(10, 20) }).geom.proposal.cols, 100,
    "no phantom scrollbar reservation");
});

// ─── proposal is not the truth: decided is null until the authority speaks ───
test("authority split: proposal proposes, only applyDecision decides", () => {
  const { geom } = make({ host: { width: 800, height: 400 }, cell: cell(8, 16) });
  assert.equal(geom.decided, null, "no decision before the authority speaks");
  assert.throws(() => geom.canvasBox(), /before applyDecision/,
    "canvas cannot be sized from a proposal");

  assert.equal(geom.applyDecision({ cols: 80, rows: 24 }), true, "first decision applies");
  assert.deepEqual(geom.decided, { cols: 80, rows: 24 });
  assert.equal(geom.applyDecision({ cols: 80, rows: 24 }), false, "identical decision is a no-op");

  // A server decision that disagrees with the proposal wins — that's the point.
  geom.applyDecision({ cols: 40, rows: 10 });
  assert.deepEqual(geom.decided, { cols: 40, rows: 10 }, "server decision overrides proposal");
  assert.deepEqual(geom.proposal, { cols: 100, rows: 25 }, "proposal unchanged by decisions");
});

// ─── canvas box: the surface covers the pane; the grid sits inset within ─────
test("canvasBox: surface = pane, grid centred within, integer device pixels", () => {
  const { geom } = make({ host: { width: 1000, height: 600 }, cell: cell(7.2, 15), dpr: 2 });
  geom.applyDecision({ cols: 100, rows: 30 });
  const box = geom.canvasBox();
  // The SURFACE is the whole pane — this is what lets consumers style the
  // host as a plain 100%/100% fill with no margin/background bookkeeping.
  assert.equal(box.cssWidth, 1000, "surface covers the pane, not just the grid");
  assert.equal(box.cssHeight, 600);
  assert.equal(box.deviceWidth, 2000, "device size scaled by dpr");
  assert.equal(box.deviceHeight, 1200);
  assert.equal(box.devicePixelRatio, 2);
  // The GRID box and where it sits are part of the same struct — one authority.
  assert.equal(box.gridCssWidth, 720, "grid = cols × fractional advance");
  assert.equal(box.gridCssHeight, 450);
  assert.equal(box.gridOriginX, (1000 - 720) / 2, "grid centred on the surface");
  assert.equal(box.gridOriginY, (600 - 450) / 2);

  // Fractional device pixels are rounded, never truncated by the browser.
  const odd = make({ host: { width: 100.4, height: 100.4 }, cell: cell(7.35, 15.7), dpr: 1.5 });
  odd.geom.applyDecision({ cols: 10, rows: 6 });
  const oddBox = odd.geom.canvasBox();
  assert.equal(Number.isInteger(oddBox.deviceWidth), true, "device width is an integer");
  assert.equal(Number.isInteger(oddBox.deviceHeight), true, "device height is an integer");
});

// ─── cellAt: THE pixel→cell mapping — input coordinates, output a cell ──────
test("cellAt: one pixel→cell authority, gutter clamps to edge cells", () => {
  const { geom } = make({ host: { width: 1000, height: 600 }, cell: cell(10, 20), padding: 4 });
  assert.throws(() => geom.cellAt(0, 0), /before applyDecision/, "no grid, no mapping");
  geom.applyDecision(geom.proposal); // 99×29, origin (5, 10)
  const box = geom.canvasBox();

  // A point inside cell (3, 2), measured from the surface's top-left.
  const hit = geom.cellAt(box.gridOriginX + 3 * 10 + 5, box.gridOriginY + 2 * 20 + 5);
  assert.deepEqual(hit, { col: 3, row: 2 }, "surface px → cell, inset-aware");

  // The gutter clamps to the nearest edge cell (a click in the padding selects
  // the adjacent cell, matching native terminals) — and so do out-of-range px.
  assert.deepEqual(geom.cellAt(0, 0), { col: 0, row: 0 }, "top-left gutter clamps");
  assert.deepEqual(geom.cellAt(9999, 9999), { col: 98, row: 28 }, "clamped to last cell");
});

// ─── remainder: sub-cell leftovers are visible, not guessed ─────────────────
test("remainder: sub-cell leftover reported, not hidden", () => {
  const { geom } = make({ host: { width: 1000, height: 600 }, cell: cell(30, 100) });
  geom.applyDecision(geom.proposal); // standalone: explicitly self-authoritative
  assert.deepEqual(geom.proposal, { cols: 33, rows: 6 });
  const rem = geom.remainder();
  assert.equal(rem.width, 10, "1000 - 33×30");
  assert.equal(rem.height, 0, "600 - 6×100");
  assert.ok(rem.width < 30 && rem.height < 100, "remainder is always sub-cell");
});

// ─── reproposal + remeasure + notification ───────────────────────────────────
test("change signals: reproposal/remeasure return dirtiness, onDecision notifies", () => {
  const { geom, setHost } = make({ host: { width: 800, height: 400 }, cell: cell(8, 16) });
  assert.equal(geom.reproposal(), false, "no host change ⇒ no proposal change");
  setHost({ width: 1600, height: 400 });
  assert.equal(geom.reproposal(), true, "host grew ⇒ proposal changed");
  assert.equal(geom.proposal.cols, 200);

  const seen: Array<{ cols: number; rows: number }> = [];
  const off = geom.onDecision((d) => seen.push(d));
  geom.applyDecision({ cols: 120, rows: 30 });
  off();
  geom.applyDecision({ cols: 60, rows: 20 });
  assert.deepEqual(seen, [{ cols: 120, rows: 30 }], "listener fires on decision, unsubscribes cleanly");
});

// ─── degenerate hosts clamp instead of producing a 0×0 grid ─────────────────
test("an empty pane keeps its assigned grid until the first fit, then remembers the last measured fit", () => {
  const { geom, setHost } = make({ host: { width: 0, height: 0 }, cell: cell(8, 16) });
  geom.applyDecision({ cols: 80, rows: 24 });
  assert.deepEqual(geom.proposal, { cols: 80, rows: 24 });
  assert.equal(geom.reproposal(), false);
  setHost({ width: 800, height: 480 });
  assert.equal(geom.reproposal(), true);
  for (const host of [{ width: 0, height: 480 }, { width: 800, height: 0 }]) {
    setHost(host);
    assert.equal(geom.reproposal(), false);
    assert.deepEqual(geom.proposal, { cols: 100, rows: 30 });
    assert.deepEqual(geom.decided, { cols: 80, rows: 24 });
  }
});

test("degenerate input: clamped to minimums on both proposal and decision", () => {
  const { geom } = make({ host: { width: 0, height: 0 }, cell: cell(8, 16) });
  assert.deepEqual(geom.proposal, { cols: 2, rows: 1 }, "collapsed host clamps to minimum");

  const tiny = make({ host: { width: 3, height: 3 }, cell: cell(8, 16) });
  assert.deepEqual(tiny.geom.proposal, { cols: 2, rows: 1 }, "sub-cell host clamps to minimum");

  const { geom: g2 } = make({ host: { width: 800, height: 400 }, cell: cell(8, 16) });
  g2.applyDecision({ cols: 0, rows: 0 });
  assert.deepEqual(g2.decided, { cols: 2, rows: 1 }, "a degenerate decision is clamped, not trusted");
});

// ─── padding is subtracted BEFORE the division; slack coalesces into insets ──
test("padding: reserved before division, coalesced into centred insets", () => {
  // 1000px host, 10px cells: 100 cols with no padding, 99 once 4px/side is
  // reserved (1000 - 8 = 992 -> 99). Padding must cost cells, not overflow.
  const bare = make({ host: { width: 1000, height: 600 }, cell: cell(10, 20), padding: 0 });
  const padded = make({ host: { width: 1000, height: 600 }, cell: cell(10, 20), padding: 4 });
  assert.equal(bare.geom.proposal.cols, 100, "no padding");
  assert.equal(padded.geom.proposal.cols, 99, "padding reserved before dividing");
  assert.equal(padded.geom.proposal.rows, 29, "…on both axes (600-8=592 -> 29)");

  // Grid origin = padding + half the leftover, so the grid is centred and the
  // slack is symmetric instead of a hard cutoff at the right/bottom edge.
  padded.geom.applyDecision(padded.geom.proposal);
  const box = padded.geom.canvasBox();
  assert.equal(box.gridOriginX, (1000 - 990) / 2, "x origin absorbs half the leftover");
  assert.equal(box.gridOriginY, (600 - 580) / 2, "y origin absorbs half the leftover");
  assert.ok(box.gridOriginX >= 4 && box.gridOriginY >= 4, "never less than the configured padding");

  // The default is non-zero so glyphs never touch the frame…
  const dflt = new TerminalGeometry({
    measureCell: () => cell(10, 20),
    readHostBox: () => ({ width: 1000, height: 600 }),
  });
  dflt.applyDecision(dflt.proposal);
  assert.ok(dflt.canvasBox().gridOriginX >= 4, "default padding applied");
  // …and small enough not to cost a row at a normal font size (15px cells).
  const nudge = new TerminalGeometry({
    measureCell: () => cell(7.2, 15),
    readHostBox: () => ({ width: 1179, height: 691 }),
  });
  assert.equal(nudge.proposal.rows, Math.floor((691 - 8) / 15), "default padding costs no extra row here");
});

// ─── readHostContentBox: the box as laid out, not as drawn ──────────────────
// A transform above the host (a board's zoom) scales getBoundingClientRect() but not the layout the canvas fills or
// the ResizeObserver reports. And with box-sizing: border-box, a border left in grows the host on every notification:
// "ResizeObserver loop completed with undelivered notifications".
test("readHostContentBox: the laid-out content box, whatever transform the host is drawn under", () => {
  // Drawn at zoom 0.59: the rect is 425x283 while the host is laid out at 720x480.
  const drawn = { getBoundingClientRect: () => ({ width: 424.8, height: 283.2 }) } as unknown as HTMLElement;
  const edges = {
    paddingLeft: "4px", paddingRight: "4px", paddingTop: "2px", paddingBottom: "2px",
    borderLeftWidth: "1px", borderRightWidth: "1px", borderTopWidth: "1px", borderBottomWidth: "1px",
  };
  const globals = globalThis as { window?: unknown };
  const previous = globals.window;
  const read = (style: Record<string, string>) => {
    globals.window = { getComputedStyle: () => ({ ...edges, ...style }) };
    return readHostContentBox(drawn)();
  };
  try {
    assert.deepEqual(read({ boxSizing: "content-box", width: "712.5px", height: "474px" }), { width: 712.5, height: 474 },
      "content-box: the used size is the content box, fractions kept");
    assert.deepEqual(read({ boxSizing: "border-box", width: "720px", height: "480px" }), { width: 720 - 8 - 2, height: 480 - 4 - 2 },
      "border-box: borders and padding both excluded");
    assert.deepEqual(read({ boxSizing: "content-box", width: "100%", height: "100%" }), { width: 0, height: 0 },
      "an unlaid-out percentage is not a pixel measurement");
    assert.deepEqual(read({ boxSizing: "content-box", width: "auto", height: "auto" }), { width: 0, height: 0 },
      "a host not laid out as a box reads 0, and the observer decides");
  } finally {
    if (previous === undefined) delete globals.window;
    else globals.window = previous;
  }
});

// ─── measureCellWithCanvas: the font as it is at each measurement ──────────
test("measureCellWithCanvas given a function measures the font it returns now, so remeasure() proposes the cells that fit", () => {
  // A canvas whose glyphs are 0.6 em wide, 0.8 em above the baseline and 0.2 em below it, at the size ctx.font names.
  const context = {
    font: "",
    measureText(text: string) {
      const size = Number(/([\d.]+)px/.exec(this.font)?.[1]);
      return { width: text.length * 0.6 * size, actualBoundingBoxAscent: 0.8 * size, actualBoundingBoxDescent: 0.2 * size };
    },
  };
  const globals = globalThis as { document?: unknown };
  const previous = globals.document;
  globals.document = { createElement: () => ({ getContext: () => context }) };
  try {
    const font: CellFont = { fontSize: 10, fontFamily: "monospace" };
    // A new object at each call, as the terminal gives it from its options.
    const measure = measureCellWithCanvas(() => ({ ...font }));
    assert.deepEqual(measure(), { width: 6, height: 12, baseline: 9 }, "10 px: 6 px wide, 10 px of ink times 1.2");
    font.fontSize = 20;
    font.lineHeight = 1.5;
    assert.deepEqual(measure(), { width: 12, height: 30, baseline: 21 }, "the same measurer after the font changed: 20 px at 1.5");
    const geom = new TerminalGeometry({ measureCell: measureCellWithCanvas(() => ({ ...font })), readHostBox: () => ({ width: 120, height: 120 }), padding: 0 });
    assert.deepEqual(geom.proposal, { cols: 10, rows: 4 });
    font.fontSize = 10;
    font.lineHeight = undefined;
    assert.equal(geom.remeasure(), true, "a smaller font changes the proposal");
    assert.deepEqual(geom.proposal, { cols: 20, rows: 10 });
    const fixed = measureCellWithCanvas({ fontSize: 10, fontFamily: "monospace" });
    font.fontSize = 30;
    assert.equal(fixed().width, 6, "given an object, it measures that font");
  } finally {
    if (previous === undefined) delete globals.document;
    else globals.document = previous;
  }
});

// ─── surfacePoint: a pointer on screen, in the surface's own pixels ─────────
test("surfacePoint: scales a screen offset back by the surface's layout size over its drawn size", () => {
  const { geom } = make({ host: { width: 720, height: 480 }, cell: cell(8, 16) });
  geom.applyDecision({ cols: 90, rows: 30 });
  const box = geom.canvasBox();
  // Drawn at zoom 0.5 at (100, 50) on the page: the surface's (40, 32) is on screen at (120, 66).
  const drawn = { left: 100, top: 50, width: box.cssWidth * 0.5, height: box.cssHeight * 0.5 };
  assert.deepEqual(geom.surfacePoint(drawn, 120, 66), { x: 40, y: 32 });
  assert.deepEqual(geom.cellAt(40, 32), { col: 5, row: 2 }, "and that point is the cell under the pointer");
  // A non-uniform scale is undone per axis; an unscaled surface is an offset alone.
  assert.deepEqual(geom.surfacePoint({ left: 0, top: 0, width: box.cssWidth * 2, height: box.cssHeight }, 80, 32), { x: 40, y: 32 });
  assert.deepEqual(geom.surfacePoint({ left: 10, top: 20, width: box.cssWidth, height: box.cssHeight }, 50, 52), { x: 40, y: 32 });
  // A surface not drawn yet (no size on screen) is taken as unscaled rather than divided by zero.
  assert.deepEqual(geom.surfacePoint({ left: 10, top: 20, width: 0, height: 0 }, 50, 52), { x: 40, y: 32 });
});

// ─── cellClientRect: a cell on screen, the inverse of surfacePoint + cellAt ──
test("cellClientRect: a cell's box on screen, the inverse of surfacePoint and cellAt", () => {
  const { geom } = make({ host: { width: 1000, height: 600 }, cell: cell(10, 20), padding: 4 });
  const unplaced = { left: 0, top: 0, width: 1000, height: 600 };
  assert.equal(geom.cellClientRect(unplaced, 0, 0), undefined, "no grid, no cell");
  geom.applyDecision(geom.proposal); // 99×29, origin (5, 10)
  const box = geom.canvasBox();

  // Drawn at zoom 0.5 at (100, 50) on the page: cell (3, 2) starts at the surface's (35, 50).
  const drawn = { left: 100, top: 50, width: box.cssWidth * 0.5, height: box.cssHeight * 0.5 };
  assert.deepEqual(geom.cellClientRect(drawn, 3, 2), { left: 117.5, top: 75, width: 5, height: 10 });
  // A non-uniform scale scales each axis by its own.
  assert.deepEqual(geom.cellClientRect({ left: 0, top: 0, width: box.cssWidth * 2, height: box.cssHeight }, 3, 2), { left: 70, top: 50, width: 20, height: 20 });
  // Unscaled, it is the offset alone; a surface not drawn yet is taken as unscaled, as surfacePoint takes it.
  assert.deepEqual(geom.cellClientRect({ left: 10, top: 20, width: box.cssWidth, height: box.cssHeight }, 3, 2), { left: 45, top: 70, width: 10, height: 20 });
  assert.deepEqual(geom.cellClientRect({ left: 10, top: 20, width: 0, height: 0 }, 3, 2), { left: 45, top: 70, width: 10, height: 20 });

  // A point inside the rect is the same cell for the pointer, at the corners of the grid too.
  for (const [col, row] of [[0, 0], [3, 2], [50, 14], [98, 28]] as const) {
    const rect = geom.cellClientRect(drawn, col, row)!;
    for (const [fx, fy] of [[0.05, 0.05], [0.5, 0.5], [0.95, 0.95]]) {
      const point = geom.surfacePoint(drawn, rect.left + rect.width * fx, rect.top + rect.height * fy);
      assert.deepEqual(geom.cellAt(point.x, point.y), { col, row }, `cell (${col}, ${row}) at ${fx}, ${fy}`);
    }
  }

  // Only cells of the grid have a place.
  for (const [col, row] of [[99, 0], [0, 29], [-1, 0], [0, -1], [1.5, 0], [0, 0.5]]) {
    assert.equal(geom.cellClientRect(drawn, col, row), undefined, `(${col}, ${row}) is outside`);
  }
});

test("deviceSpan: fills land on device pixels, and neighbouring cells share each edge exactly", () => {
  // A 15.6 px row at 1x: edges 0, 16, 31, 47, ... instead of 0, 15.6, 31.2, 46.8.
  assert.deepEqual([0, 1, 2].map((row) => deviceSpan(row, 1, 15.6, 1)), [{ start: 0, size: 16 }, { start: 16, size: 15 }, { start: 31, size: 16 }]);
  // Columns 3 and 4 of 8.4287 px cells at 2x: device edges 51 and 84.
  assert.deepEqual(deviceSpan(3, 2, 8.4287109375, 2), { start: 25.5, size: 16.5 });
  for (const ratio of [1, 1.25, 1.5, 2, 3]) {
    for (const cell of [15.6, 8.4287109375, 18, 7.2]) {
      const spans = Array.from({ length: 50 }, (_, i) => deviceSpan(i, 1, cell, ratio));
      for (const [i, span] of spans.entries()) {
        const edge = span.start * ratio;
        assert.ok(Math.abs(edge - Math.round(edge)) < 1e-9, `start of cell ${i} at ${ratio}x is a device pixel`);
        if (i > 0) assert.equal(spans[i - 1]!.start + spans[i - 1]!.size, span.start, `cell ${i} starts where cell ${i - 1} ends`);
      }
      assert.equal(deviceSpan(0, 50, cell, ratio).size, spans[49]!.start + spans[49]!.size, "a run of cells covers what its cells cover");
    }
  }
});

// ─── a decision larger than the host is a state, not a fault (ADR-027) ──────
test("a decision made for another viewport covers it and the host clips it, with nothing reported", () => {
  const { geom } = make({ host: { width: 400, height: 200 }, cell: cell(10, 20) });
  assert.deepEqual(geom.proposal, { cols: 40, rows: 10 });
  const warnings: unknown[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    geom.applyDecision({ cols: 120, rows: 32 }); // another client's, or the session's before this one's proposal
    for (let frame = 0; frame < 5; frame++) {
      const box = geom.canvasBox();
      assert.deepEqual([box.cssWidth, box.cssHeight, box.gridOriginX, box.gridOriginY], [1200, 640, 0, 0], "the canvas covers the grid from the top left");
    }
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(warnings, [], "nothing is reported, on any frame");
});

// ─── A grid larger than its host: another viewer's size, seen through this one's box ─────────────
test("a grid that fits is never moved, and is not measured again to know it", () => {
  let reads = 0;
  const geom = new TerminalGeometry({ measureCell: () => cell(10, 20), readHostBox: () => { reads += 1; return { width: 400, height: 200 }; }, devicePixelRatio: 1, padding: 0 });
  geom.applyDecision({ cols: 40, rows: 10 });
  reads = 0;
  assert.deepEqual(geom.panFor({ x: 39, y: 9 }, { x: 5, y: 5 }), { x: 0, y: 0 });
  assert.equal(reads, 0, "every frame asks, and reading the box is a layout");
});

test("the view follows the cursor as tmux's does: middle of the width, last row of the height", () => {
  const { geom } = make({ host: { width: 400, height: 200 }, cell: cell(10, 20) });
  geom.applyDecision({ cols: 100, rows: 30 });
  const start = { x: 0, y: 0 };
  assert.deepEqual(geom.panFor({ x: 39, y: 9 }, start), { x: 0, y: 0 }, "in what fits, the view starts at the first cell");
  assert.deepEqual(geom.panFor({ x: 40, y: 9 }, start), { x: 200, y: 0 }, "past it, the cursor is in the middle");
  assert.deepEqual(geom.panFor({ x: 99, y: 29 }, start), { x: 600, y: 400 }, "the view ends at the last cell");
  assert.deepEqual(geom.panFor({ x: 0, y: 15 }, start), { x: 0, y: 120 }, "the cursor's row is the last one in view");
});

test("with the cursor hidden the view stays where it was, within the grid, on whole device pixels", () => {
  const { geom, setHost } = make({ host: { width: 401, height: 200 }, cell: cell(7.3, 15.4), dpr: 1.5 });
  geom.applyDecision({ cols: 100, rows: 30 });
  assert.deepEqual(geom.panFor(null, { x: 100, y: 50 }), { x: 100, y: 50 });
  const moved = geom.panFor({ x: 70, y: 20 }, { x: 0, y: 0 });
  for (const css of [moved.x, moved.y]) assert.ok(Math.abs(css * 1.5 - Math.round(css * 1.5)) < 1e-9, `${css} is on a device pixel`);
  setHost({ width: 700, height: 460 });
  geom.reproposal();
  assert.deepEqual(geom.panFor(null, { x: 300, y: 200 }), { x: 30, y: 2 }, "a larger box shows more, not the empty space beyond the grid");
});
