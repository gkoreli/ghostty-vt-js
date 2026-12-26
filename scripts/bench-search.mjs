// bun scripts/bench-search.mjs > search.json
// Measure the native work separately from frame scheduling and rendering. No time is a pass threshold.
import assert from "node:assert/strict";
import { cpus, platform, arch } from "node:os";
import { Ghostty } from "../packages/ghostty-vt-js/src/engine/ghostty.ts";
import { TerminalSearch } from "../packages/ghostty-vt-js/src/wasm/search.ts";
import { instantiateEmulator } from "../packages/ghostty-vt-js/src/terminal-screen-emulator/wasm-loader.ts";

const samples = [];
const lines = 10000, cols = 120, rows = 32;
for (const [needle, line, perRow] of [["hit", "hit xxxxxx ", 1], ["x", "x".repeat(79), 79]]) {
  for (let round = 0; round < 6; round++) {
    const g = Ghostty.fromInstance(await instantiateEmulator());
    const vt = g.createTerminal({ cols, rows, maxScrollback: 12000 });
    vt.write((line + "\r\n").repeat(lines));
    const s = new TerminalSearch(g.exports, vt.handle);
    const now = () => performance.now();
    try {
      const start = now();
      s.setNeedle(needle);
      const setup = now();
      s.feed();
      const fed = now();
      const bottom = s.viewportMatches(vt.getScrollbackLength(), rows);
      const visible = now();
      let complete = false, steps = 0, longest = 0;
      while (!complete) {
        const before = now();
        complete = s.advance(before + 3);
        longest = Math.max(longest, now() - before);
        steps++;
      }
      const end = now();
      assert.equal(s.state().total, lines * perRow);
      assert.equal(bottom.length, (rows - 1) * perRow);
      vt.scrollViewportRow(0);
      const scrolled = now();
      s.feed();
      const history = now();
      const top = s.viewportMatches(0, rows);
      const read = now();
      assert.equal(top.length, rows * perRow);
      if (round) samples.push({ needle, perRow, round, set: setup - start, feed: fed - setup, visible: visible - fed,
        steps, longest, history: end - visible, topFeed: history - scrolled, topRead: read - history });
    } finally {
      s.free();
      vt.dispose();
    }
  }
}
console.log(JSON.stringify({ cpu: cpus()[0].model, platform: platform(), arch: arch(), bun: Bun.version,
  unit: "ms", cols, rows, lines, samples }, null, 2));
