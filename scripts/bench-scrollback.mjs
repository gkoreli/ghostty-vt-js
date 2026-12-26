// bun scripts/bench-scrollback.mjs > docs/benchmarks/scrollback.json
// Each terminal has its own WASM instance. Read page counters only after output stops.
import assert from "node:assert/strict";
import release from "../packages/ghostty-vt-js/wasm/release.json" with { type: "json" };
import { terminalMemory } from "../packages/ghostty-vt-js/scripts/bench-footprint.ts";
import { loadEngine } from "../packages/ghostty-vt-js/src/headless/index.ts";

const engine = await loadEngine();
const MiB = 1024 * 1024;
const rows = 24, writes = 24, recordsPerWrite = 500;
const record = "test hello world \r\n";
const chunk = record.repeat(recordsPerWrite);
const measurements = [];

function sample(t) {
  const { exports } = t.vt._ghostty;
  const { pages, reservedBytes, residentBytes } = terminalMemory(exports, t.vt.handle).primary;
  return { history: t.vt.scrollbackRows(), pages, reservedBytes, residentBytes, wasmCapacity: exports.memory.buffer.byteLength };
}

for (const columns of [80, 200]) {
  for (const [scrollback, scrollbackBytes] of [[10000], [10000, 1], [10000, MiB], [10000, 4 * MiB], [1000, 4 * MiB], [10000, 0]]) {
    const t = engine.createTerminal({ columns, rows, scrollback, scrollbackBytes });
    try {
      for (let i = 0; i < writes; i++) t.write(chunk);
      const afterOutput = sample(t);
      const result = { columns, scrollback, scrollbackBytes: scrollbackBytes ?? "unlimited", afterOutput };
      if (scrollbackBytes === undefined) {
        t.setScrollbackBytes(MiB);
        result.afterLiveTrimTo1MiB = sample(t);
        assert.ok(result.afterLiveTrimTo1MiB.reservedBytes < afterOutput.reservedBytes);
      }
      assert.equal(t.format().split("\n")[0], record.trim());
      measurements.push(result);
    } finally {
      t.dispose();
    }
  }
}
console.log(JSON.stringify({ engine: release.tag,
  rows, writes, recordsPerWrite, record, measurements }, null, 2));
