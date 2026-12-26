/** bun scripts/bench-history.ts or node scripts/bench-history.ts — time to read 32 uncached rows. No paint or PTY. */
import { strict as assert } from "node:assert";
import { Ghostty } from "../src/engine/ghostty.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";

const engine = Ghostty.fromInstance(await instantiateEmulator());
const cols = 120, rows = 32;
const t = engine.createTerminal({ cols, rows, maxScrollback: 1000 });
const lines = Array.from({ length: 96 }, (_, i) => String(i).padStart(3, "0") + " INFO " + "abc".repeat(36));
try {
  t.write(lines.join("\r\n") + "\r\n");
  t.beginFrame();
  t.endFrame();
  const samples = [];
  for (let trial = -3; trial < 11; trial++) {
    t.invalidateScrollbackCache();
    const start = performance.now();
    const cells = Array.from({ length: rows }, (_, i) => t.getScrollbackLine(i)!);
    const elapsed = performance.now() - start;
    for (let i = 0; i < rows; i++) {
      assert.equal(cells[i].map(c => String.fromCodePoint(c.codepoint || 32)).join("").trimEnd(), lines[i]);
    }
    if (trial >= 0) samples.push(elapsed);
  }
  const medianMs = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
  const runtime = process.versions.bun ? `Bun ${process.versions.bun}` : process.version;
  console.log(JSON.stringify({ runtime, cols, rows, medianMs, samples }));
} finally {
  t.dispose();
}
