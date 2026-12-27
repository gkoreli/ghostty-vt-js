// node scripts/bench-replies.mjs <unpacked candidate>
// Contrast the time for the query itself with the longer browser bursts. Only
// the synchronous public headless entry runs here. No DOM or mocked engine.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { arch, cpus, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { identity, orders, published, vtControl } from "./benchmark-packages.mjs";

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
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const n = values.length;
  assert(n && sorted.every((n) => Number.isFinite(n) && n > 0));
  return (sorted[n >> 1] + sorted[(n - 1) >> 1]) / 2;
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
  assert.deepEqual(data.method, method);
  assert.deepEqual(data.artifact, candidate);
  assert.equal(data.prior, prior);
  assert.equal(data.results.length, 2);
  const summary = [];
  for (const { runtime, pairs } of data.results) {
    assert.equal(pairs.length, method.pairs);
    const order = orders([prior, candidate.version], method.pairs);
    for (const [i, pair] of pairs.entries()) {
      assert.deepEqual(
        pair.map((r) => r.version),
        order[i],
      );
      for (const row of pair) {
        assert.equal(row.cases.length, method.cases.length);
        for (const [index, c] of row.cases.entries()) {
          assert.equal(c.samples.length, method.trials);
          assert.equal(c.delivered, method.requests * method.cases[index].listeners);
        }
      }
    }
    for (const [index, setting] of method.cases.entries()) {
      const times = (version) => pairs.map((p) => median(p.find((r) => r.version === version).cases[index].samples));
      const before = times(prior),
        after = times(candidate.version);
      summary.push({
        runtime,
        ...setting,
        priorNs: median(before),
        candidateNs: median(after),
        fasterPairs: after.filter((v, i) => v < before[i]).length,
      });
    }
  }
  return summary;
}

async function run(pkg) {
  const scratch = mkdtempSync(join(tmpdir(), "vt-replies-"));
  try {
    const prior = vtControl(pkg);
    const old = await published(scratch, prior.id);
    const artifact = identity(pkg);
    assert.deepEqual(artifact.wasm, identity(old).wasm);
    const data = {
      method,
      artifact,
      prior: prior.version,
      cpu: cpus()[0].model,
      os: platform(),
      arch: arch(),
      results: [],
    };
    for (const [name, command] of [
      ["Node", process.execPath],
      ["Bun", "bun"],
    ]) {
      const runtime = name + " " + execFileSync(command, ["--version"], { encoding: "utf8" }).trim();
      const pairs = orders([old, pkg], method.pairs).map((pair) =>
        pair.map((dir) =>
          JSON.parse(execFileSync(command, [import.meta.filename, "--sample", dir], { encoding: "utf8" })),
        ),
      );
      data.results.push({ runtime, pairs });
    }
    assert.deepEqual(identity(pkg), artifact);
    verifyReplies(data, artifact, prior.version);
    return data;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.argv[2] === "--sample") console.log(JSON.stringify(await sample(process.argv[3])));
  else {
    assert.equal(process.argv.length, 3, "Supply an unpacked candidate package");
    console.log(JSON.stringify(await run(resolve(process.argv[2])), null, 2));
  }
}
