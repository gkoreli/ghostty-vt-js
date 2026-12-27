// node scripts/bench-replies.mjs <unpacked candidate>
// Contrast the time for the query itself with the longer browser bursts. Only
// the synchronous public headless entry runs here. No DOM or mocked engine.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { identity } from "./benchmark-packages.mjs";
import { runPairs, verifyPairs } from "./benchmark-pairs.mjs";

const query = "\x1b[6n";
const encoder = new TextEncoder();
const method = {
  grid: [80, 20],
  requests: 8192,
  warmups: 4,
  trials: 9,
  pairs: 6,
  cases: [
    { perWrite: 1, listeners: 1 },
    { perWrite: 1, listeners: 3 },
    { perWrite: 128, listeners: 1 },
  ],
};

async function sample(dir) {
  const { loadEngine } = await import(pathToFileURL(join(dir, "dist/headless/index.js")));
  const engine = await loadEngine();
  const cases = [];
  for (const { perWrite, listeners } of method.cases) {
    const t = engine.createTerminal({ columns: method.grid[0], rows: method.grid[1] });
    try {
      const input = encoder.encode(query.repeat(perWrite));
      let delivered = 0;
      for (let i = 0; i < listeners; i++)
        t.onReply((bytes) => {
          // ESC [ 1 ; 1 R. Inspect the owned bytes without decoding or retaining them.
          if (
            bytes.length !== 6 ||
            bytes[0] !== 27 ||
            bytes[1] !== 91 ||
            bytes[2] !== 49 ||
            bytes[3] !== 59 ||
            bytes[4] !== 49 ||
            bytes[5] !== 82
          )
            throw Error("Unexpected cursor report");
          delivered++;
        });
      const samples = [];
      for (let i = -method.warmups; i < method.trials; i++) {
        delivered = 0;
        const start = performance.now();
        for (let n = 0; n < method.requests; n += perWrite) t.write(input);
        const end = performance.now();
        assert.equal(delivered, method.requests * listeners);
        if (i >= 0) samples.push(((end - start) * 1e6) / method.requests);
      }
      assert.equal(t.screen().cursor.x, 0);
      cases.push({ samples, delivered });
    } finally {
      t.dispose();
    }
  }
  return { version: identity(dir).version, cases };
}

export function verifyReplies(data, candidate, prior) {
  return verifyPairs(data, candidate, prior, method, (row, { listeners }) => {
    assert.equal(row.delivered, method.requests * listeners);
  });
}

if (import.meta.main) await runPairs(import.meta.filename, method, sample, verifyReplies);
