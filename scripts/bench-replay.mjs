// node scripts/bench-replay.mjs <unpacked baseline> <unpacked candidate> > node.json
// Repeat under Bun. Time only the public replay call. Verify output outside each interval.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { identity, orders } from "./benchmark-packages.mjs";
import { median } from "./check-path.mjs";

const options = { scrollback: 1000, maxBytes: 512 * 1024 };
const warmup = 4,
  rounds = 20;
const phases = ["first", "changed", "repeat"];
const digest = (data) => createHash("sha256").update(data).digest("hex");
const map = (keys, fn) => Object.fromEntries(keys.map((key, i) => [key, fn(key, i)]));

export function replayCases() {
  const rgb = "\x1b[38;2;1;2;3m█\x1b[38;2;4;5;6m█";
  return [
    ["Prompt", 80, 24, "$ echo hello\r\nhello\r\n$ ", 200],
    [
      "Log",
      120,
      32,
      Array.from({ length: 1031 }, (_, i) => "row " + i + " — " + "abc".repeat(26) + "\r\n").join("") + "END",
      6,
    ],
    ["Wrapped", 120, 32, ("x".repeat(160) + "\r\n").repeat(450) + "END", 6],
    ["Color", 200, 50, (rgb.repeat(95) + "\x1b[0m\r\n").repeat(600) + "BOTTOM-MARKER\r\n", 1],
  ];
}

function workload([name, columns, rows, input, writes]) {
  return { name, columns, rows, writes, input: digest(input) };
}

function trial(engine, fixture, expected) {
  const [, columns, rows, input, writes] = fixture;
  const terminal = engine.createTerminal({ columns, rows, scrollback: options.scrollback });
  try {
    terminal.write(input);
    const sample = { first: 0, changed: 0, repeat: 0 };
    const time = (phase) => {
      const start = performance.now();
      const data = terminal.replay(options);
      sample[phase] += (performance.now() - start) * 1000;
      return data;
    };
    function compare(key, data) {
      expected[key] ??= data;
      assert.equal(data, expected[key], fixture[0] + " " + key);
    }
    compare("initial", time("first"));
    for (let i = 0; i < writes; i++) {
      const mark = i % 2 ? "A" : "B";
      terminal.write("\r" + mark);
      const changed = time("changed");
      const again = time("repeat");
      compare(mark, changed);
      compare(mark, again);
    }
    sample.changed /= writes;
    sample.repeat /= writes;
    const last = expected[writes % 2 ? "B" : "A"];
    assert.deepEqual(terminal.replayBytes(options), new TextEncoder().encode(last));
    return sample;
  } finally {
    terminal.dispose();
  }
}

async function measure(dirs) {
  assert.equal(dirs.length, 2);
  const packages = dirs.map(identity);
  const versions = packages.map((p) => p.version);
  assert.notEqual(versions[0], versions[1]);
  const engines = {};
  for (const [i, dir] of dirs.entries()) {
    const entry = await import(pathToFileURL(resolve(dir, "dist/headless/index.js")).href);
    engines[packages[i].version] = await entry.loadEngine();
  }
  const runtime = typeof Bun === "undefined" ? "Node " + process.versions.node : "Bun " + Bun.version;
  const report = { runtime, cpu: cpus()[0].model, packages, options, warmup, rounds, cases: [] };
  for (const fixture of replayCases()) {
    const expected = {};
    const samples = orders(versions, warmup + rounds)
      // One row per pair, in execution order. Store nanoseconds per call.
      .map((order) =>
        order.flatMap((v) => {
          const sample = trial(engines[v], fixture, expected);
          return [v, ...phases.map((phase) => Math.round(sample[phase] * 1000))];
        }),
      )
      .slice(warmup);
    const output = map(Object.keys(expected), (key) => ({
      bytes: Buffer.byteLength(expected[key]),
      sha256: digest(expected[key]),
    }));
    report.cases.push({ ...workload(fixture), output, samples });
  }
  verifyReplay([report], versions);
  return report;
}

/** Recompute all table rows from the samples. Timing is an observation, never a pass threshold. */
export function verifyReplay(reports, versions) {
  const [report] = reports;
  const metadata = ({ cases, ...run }) => ({ ...run, cases: cases.map(({ samples, ...work }) => work) });
  const order = orders(versions, warmup + rounds).slice(warmup);
  for (const run of reports) {
    assert.deepEqual(metadata(run), metadata(report));
    for (const item of run.cases)
      assert.deepEqual(
        item.samples.map((s) => [s[0], s[4]]),
        order,
      );
  }
  assert.deepEqual(
    report.packages.map((p) => p.version),
    versions,
  );
  assert.deepEqual(report.packages[0].wasm, report.packages[1].wasm);
  assert.notEqual(report.packages[0].javascript.sha256, report.packages[1].javascript.sha256);
  assert.deepEqual(report.options, options);
  assert.equal(report.warmup, warmup);
  assert.equal(report.rounds, rounds);
  const fixtures = replayCases().map(workload);
  assert.equal(report.cases.length, fixtures.length);
  return report.cases
    .map(({ output, samples: first, ...work }, i) => {
      const samples = reports.flatMap((run) => run.cases[i].samples);
      assert.equal(first.length, rounds);
      assert.deepEqual(work, fixtures[i]);
      assert.deepEqual(Object.keys(output), work.writes > 1 ? ["initial", "B", "A"] : ["initial", "B"]);
      const hashes = new Set();
      for (const { bytes, sha256 } of Object.values(output)) {
        assert(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= options.maxBytes);
        assert.match(sha256, /^[0-9a-f]{64}$/);
        hashes.add(sha256);
      }
      assert.equal(hashes.size, Object.keys(output).length);
      for (const sample of samples) {
        assert.equal(sample.length, 8);
        for (const index of [1, 2, 3, 5, 6, 7]) assert(Number.isSafeInteger(sample[index]) && sample[index] >= 0);
      }
      const times = phases.flatMap((_, i) =>
        versions.map((v) => (median(samples.map((s) => s[s.indexOf(v) + 1 + i])) / 1000).toFixed(2)),
      );
      return "| " + [report.runtime, work.name, output.B.bytes, ...times].join(" | ") + " |";
    })
    .join("\n");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await measure(process.argv.slice(2))));
}
