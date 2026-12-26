// Run from check-scrollback.mjs against its browser build. Read the pixels during onRender,
// while WebGL's drawing buffer still holds the submitted image.
import assert from "node:assert/strict";

export async function checkSearch(page, renderer) {
  const result = await page.evaluate(async (renderer) => {
    const { Terminal } = await import("/term.js");
    const t = new Terminal({
      renderer,
      cols: 80,
      rows: 24,
      cursorBlink: false,
      scrollback: 12000,
      theme: {
        background: "#101010",
        searchBackground: "#00ff00",
        searchSelectedBackground: "#ff0000",
        selectionBackground: "#0000ff",
      },
    });
    t.open(document.querySelector("#host"));
    const canvas = t.renderer.getCanvas();
    const gl = renderer === "gpu" ? canvas.getContext("webgl2") : null;
    const write = (data) => new Promise((done) => t.write(data, done));
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const pixel = (col) => {
      const rect = t.cellClientRect(col, t.buffer.active.viewportY);
      const bounds = canvas.getBoundingClientRect();
      const x = Math.floor(((rect.left + rect.width / 2 - bounds.left) * canvas.width) / bounds.width);
      const y = Math.floor(((rect.top + rect.height / 2 - bounds.top) * canvas.height) / bounds.height);
      const rgb = new Uint8Array(4);
      if (gl) gl.readPixels(x, canvas.height - y - 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgb);
      else rgb.set(canvas.getContext("2d").getImageData(x, y, 1, 1).data);
      return Array.from(rgb.slice(0, 3)).join(",");
    };
    const progress = [];
    t.onSearchResults((e) => progress.push({ ...e, time: performance.now() }));
    let pixels = [],
      paints = 0;
    t.onRender(() => {
      paints++;
      pixels = [pixel(1), pixel(5), pixel(9)];
    });
    const settle = async () => {
      await frame();
      await frame();
      await frame();
      return pixels;
    };
    try {
      // Whitespace inside each match isolates the highlight from font rasterization.
      await write("\x1b[?25la b a b z z");
      await settle();
      t.select(8, 0, 3);
      t.search("obsolete");
      t.search("a b");
      const all = await settle();
      const selected = t.getSelection();
      t.findNext();
      const moved = await settle();
      const kept = t.getSelection();
      t.clearSearch();
      const cleared = await settle();
      t.clearSelection();
      t.search("z z");
      const replaced = await settle();
      await write("\x1b[H\x1b[2Kz z");
      const edit = await settle();
      t.clearSearch();
      await write("\x1b[H\x1b[2J" + "a b line with text about the task\r\n".repeat(10000));
      await settle();
      progress.length = 0;
      const start = performance.now();
      t.search("a b");
      const call = performance.now() - start;
      const synchronous = progress.length;
      for (let i = 0; i < 300 && !progress.at(-1)?.complete; i++) await frame();
      const finished = progress.at(-1);
      const elapsed = finished.time - start;
      const before = paints;
      await settle();
      const idlePaints = paints - before;
      const updates = progress.length;
      t.scrollToTop();
      const history = await settle();
      const trim = async (bytes) => {
        progress.length = 0;
        t.options.scrollbackBytes = bytes;
        await settle();
        for (let i = 0; i < 60 && !progress.at(-1)?.complete; i++) await frame();
        return {
          depth: t.getScrollbackLength(),
          distance: t.viewportY,
          total: progress.at(-1)?.total,
          complete: progress.at(-1)?.complete,
          pixel: pixels[0],
        };
      };
      // The first row is evicted. Its replacement still matches. Zero then takes us back to live.
      const pruned = await trim(1024 * 1024);
      const live = await trim(0);
      t.search("obsolete");
      t.clearSearch();
      const empty = await settle();
      return {
        all,
        selected,
        moved,
        kept,
        cleared,
        replaced,
        edit,
        synchronous,
        total: finished.total,
        complete: finished.complete,
        history,
        pruned,
        live,
        empty,
        idlePaints,
        call,
        updates,
        elapsed,
      };
    } finally {
      t.dispose();
    }
  }, renderer);
  console.log("Chromium search", renderer, result);
  const normal = "16,16,16",
    hit = "0,255,0",
    active = "255,0,0",
    selected = "0,0,255";
  assert.deepEqual(result.all, [hit, hit, selected]);
  assert.deepEqual(result.moved, [hit, active, selected]);
  assert.deepEqual(result.cleared, [normal, normal, selected]);
  assert.deepEqual(result.replaced, [normal, normal, hit]);
  assert.deepEqual(result.edit, [hit, normal, normal]);
  assert.equal(result.selected, "z z");
  assert.equal(result.kept, "z z");
  assert.equal(result.synchronous, 0);
  assert.equal(result.total, 10000);
  assert.equal(result.complete, true);
  assert.equal(result.idlePaints, 0);
  assert.equal(result.history[0], hit);
  assert.ok(result.pruned.depth > 0 && result.pruned.depth < 9977);
  assert.deepEqual(result.pruned, {
    depth: result.pruned.depth,
    distance: result.pruned.depth,
    total: result.pruned.depth + 23,
    complete: true,
    pixel: hit,
  });
  assert.deepEqual(result.live, { depth: 0, distance: 0, total: 23, complete: true, pixel: hit });
  assert.equal(result.empty[0], normal);
}
