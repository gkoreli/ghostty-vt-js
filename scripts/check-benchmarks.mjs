// bun scripts/check-benchmarks.mjs [measurements] [unpacked package]
// Check repeatable work and recompute statistics. Elapsed time and GC are observations, never gates.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { identity } from "./benchmark-packages.mjs";
import { verifyReplay } from "./bench-replay.mjs";
import { verifyDownloads } from "./browser-downloads.mjs";
import { compareBurstRounds, summarizeCadence } from "./summarize-cadence.mjs";
import { verifyCanvas } from "./check-canvas-paired.mjs";
import { verifyReplies } from "./bench-replies.mjs";
import { median, p95, verifyPath } from "./check-path.mjs";
import { verifyScreens } from "./bench-screens.mjs";
import { verifyWebglArchive } from "./check-webgl.mjs";
import { webglTables } from "./webgl-tables.mjs";
import { paneArchive, verifyPanePublication } from "./peers/pane-tables.mjs";
import { verifyReleaseCharts } from "./peers/release-charts.mjs";
import { verifyHost } from "./peers/release-headless.mjs";
import { verifySessions } from "./peers/release-sessions.mjs";
import { verifyPublication } from "./peers/tables.mjs";

const previous = new Map([
  ["1.17.0", "1.16.0"],
  ["1.18.0", "1.17.0"],
]);
const release117 = (name) =>
  JSON.parse(readFileSync(new URL("../docs/benchmarks/1.17.0/" + name + ".json", import.meta.url), "utf8"));

if (process.argv[2]) await verifyRelease(process.argv[2], process.argv[3]);
else {
  for (const release of previous.keys()) await verifyRelease("docs/benchmarks/" + release, undefined, release);
  const current = verifyPublication();
  console.log(
    "Verified the four stable packages, the archived summaries, measured outputs and trial order for",
    current.date,
  );
  verifyReplayArchive("1.20.0", "1.21.0");
  verifyReplayArchive("1.21.0", "1.22.1");
  verifyDownloads();
  console.log("Verified browser download and WASM section tables");
  const highlights = verifyPanePublication();
  const source = JSON.parse(readFileSync(join(paneArchive, "build.json"), "utf8"));
  const guide = readFileSync(join(paneArchive, "README.md"), "utf8");
  assert(guide.includes(source.commit), "Identify the measured revision in the pane reproduction guide");
  assert(guide.includes(highlights), "Refresh the seven-pane summary with bun scripts/report-panes.mjs --readme");
  console.log("Verified the seven-pane archive, WebGL2 calls, three browsers and interactive charts");
  const chrome = verifySessions();
  verifyReleaseCharts(chrome, verifyHost(chrome));
  console.log("Verified 1.19.0 session charts, Node.js, Bun, the wterm follow-up and both READMEs");
}

function verifyReplayArchive(baseline, version) {
  const readReplay = (name) => JSON.parse(readFileSync("docs/benchmarks/" + version + "/" + name + ".json", "utf8"));
  const node = readReplay("node")[0];
  const bun = readReplay("bun")[0];
  assert.deepEqual(node.packages, bun.packages);
  assert.deepEqual(
    node.cases.map((c) => c.output),
    bun.cases.map((c) => c.output),
  );
  assert.equal(node.cpu, bun.cpu);
  const replayGuide = readFileSync("docs/benchmarks/" + version + ".md", "utf8");
  for (const [id, report] of [
    ["node", node],
    ["bun", bun],
  ]) {
    const control = readReplay("check-" + id);
    assert.deepEqual(control.packages, report.packages);
    assert.equal(control.runtime, report.runtime);
    assert.deepEqual(
      [control.start, control.seed, control.cases, control.states, control.comparisons],
      [1474503, 2119366247, 2000, 10000, 360000],
    );
    if (version === "1.22.1") {
      assert.equal(control.changed, 5846);
      const comparison = readReplay("receivers-" + id);
      assert.deepEqual(comparison.packages, report.packages);
      assert.equal(comparison.runtime, report.runtime);
      assert.deepEqual(
        [comparison.cases, comparison.seed, comparison.target],
        id === "node" ? [85000, 54321679, "baseline"] : [30000, 20261230, "current"],
      );
      for (const stage of ["attached", "continued", "resized"]) {
        const pairs = comparison.stages[stage];
        assert.equal(
          Object.values(pairs).reduce((sum, n) => sum + n, 0),
          comparison.cases,
        );
        assert(Object.keys(pairs).every((key) => !key.startsWith("equal to ") || key === "equal to equal"));
      }
      const initial = readReplay("initial-" + id);
      assert.deepEqual(initial.packages[0], comparison.packages[0]);
      assert.equal(initial.packages[1].version, "1.22.0");
      assert.deepEqual(initial.packages[1].wasm, comparison.packages[1].wasm);
      for (const key of ["runtime", "cases", "seed", "target"]) assert.equal(initial[key], comparison[key]);
      assert.equal(initial.replies.added, id === "node" ? 2 : 0);
      const receiver = comparison.packages[id === "node" ? 0 : 1].version;
      const row = [report.runtime, receiver, comparison.cases];
      for (const key of ["streams", "includingWrap", "replies"]) {
        const result = comparison[key];
        assert.equal(result.before, initial[key].before);
        assert(result.before <= comparison.cases && result.after <= initial[key].after);
        assert.equal(result.added, 0);
        row.push(result.before, initial[key].after, result.after);
      }
      assert(replayGuide.includes("| " + row.join(" | ") + " |"), "Refresh the receiver table");
    }
    const runs = readReplay(id);
    assert.equal(runs.length, 3);
    assert(replayGuide.includes(verifyReplay(runs, [baseline, version])), "Refresh the replay samples and medians");
  }
  console.log("Verified", version, "replay measurements, output digests and differential checks");
}

async function verifyRelease(dir, unpacked, archived) {
  const read = (name) => readFileSync(join(dir, name), "utf8").trim();
  const json = (name) => JSON.parse(read(name + ".json"));
  const { artifact, bun, node } = json("artifact");
  const current = artifact.version;
  const prior = previous.get(current);
  assert(prior, "Unrecognized benchmark release");
  if (archived) assert.equal(current, archived);
  const original = current === "1.17.0";
  assert.equal(artifact.name, "@gkoreli/ghostty-vt-js");
  if (unpacked) assert.deepEqual(identity(unpacked), artifact, "Different runtime or declarations");
  if (!original) {
    for (const [name, verify] of [
      ["replies", verifyReplies],
      ["screens", verifyScreens],
    ]) {
      const data = json(name);
      assert.deepEqual(
        data.results.map((s) => s.runtime),
        ["Node " + node, "Bun " + bun],
      );
      assert.equal(data.cpu, json("agent").cpu);
      const summary = verify(data, artifact, prior);
      console.log("Verified headless", name, "in", summary.length, "conditions");
    }
  }
  const digest = (s) => assert.match(s, /^[0-9a-f]{64}$/);
  for (const part of [artifact.javascript, artifact.declarations, artifact.wasm]) {
    assert(Number.isSafeInteger(part.bytes) && part.bytes > 0);
    digest(part.sha256);
  }
  const parse = json("parse");
  assert.equal(parse.method.rounds, 4);
  assert.equal(parse.method.runsPerProcess, 7);
  assert.equal(parse.method.chunkBytes, 65536);
  assert.equal(parse.method.grid, "200x50");
  assert.equal(parse.wasmSha256, artifact.wasm.sha256);
  assert(parse.engines.ghostty.includes(current));
  assert.equal(parse.engines.xterm, "@xterm/headless 6.0.0");
  assert.deepEqual(parse.results.map((r) => r.runtime).sort(), ["Bun " + bun, "Node " + node]);
  const seen = new Map();
  for (const { runtime, summary, rounds } of parse.results) {
    assert.equal(summary.length, 4);
    for (const row of summary) {
      digest(row.inputSha256);
      digest(row.screenSha256);
      assert(row.bytes >= 8388608 && row.bytes < 8388608 + parse.method.chunkBytes);
      const pair = [row.inputSha256, row.screenSha256, row.bytes];
      if (seen.has(row.output)) assert.deepEqual(pair, seen.get(row.output));
      seen.set(row.output, pair);
      for (const id of ["ghostty", "xterm"]) {
        assert.equal(rounds[id].length, parse.method.rounds);
        const medians = rounds[id].map((round) => {
          const samples = round.wallSamplesMs[row.output];
          assert.equal(samples.length, parse.method.runsPerProcess);
          assert.equal(median(samples), round.wallMs[row.output]);
          return median(samples);
        });
        const ms = median(medians);
        assert.deepEqual(row[id].wallMs, {
          median: ms,
          range: [Math.min(...medians), Math.max(...medians)],
          p95: p95(rounds[id].flatMap((round) => round.wallSamplesMs[row.output])),
        });
        assert.equal(row[id].mbPerSecond, row.bytes / 1e6 / (ms / 1000));
        const cpu = rounds[id].map((r) => r.cpuMs[row.output]);
        assert.deepEqual(row[id].cpuMs, { median: median(cpu), range: [Math.min(...cpu), Math.max(...cpu)] });
      }
      assert.equal(row.fasterBy.cpu, row.xterm.cpuMs.median / row.ghostty.cpuMs.median);
      assert.equal(row.fasterBy.wall, row.xterm.wallMs.median / row.ghostty.wallMs.median);
      const slowest = Math.max(...rounds.ghostty.flatMap((r) => r.wallSamplesMs[row.output]));
      const fastest = Math.min(...rounds.xterm.flatMap((r) => r.wallSamplesMs[row.output]));
      console.log(
        runtime,
        row.output,
        "xterm time / VT.js time",
        row.fasterBy.wall.toFixed(2),
        "slowest VT.js",
        slowest.toFixed(3),
        "fastest xterm",
        fastest.toFixed(3),
        "ms",
      );
    }
  }
  assert.equal(seen.size, 4);

  const sdk = json("sdk");
  const agent = json("agent");
  for (const fixture of [sdk, agent]) {
    assert.equal(fixture.runtime, node);
    for (const row of fixture.rounds) {
      for (const metric of Object.values(row.results ?? row.observations)) {
        const samples = metric.us ?? metric.ms;
        assert.equal(samples.length, fixture.trials);
        assert.equal(metric.median, median(samples));
      }
    }
  }
  for (const row of sdk.rounds) {
    assert(row.version === prior || row.version === current);
    assert.equal(row.wrappers.count, 20);
    assert.equal(row.wasm, artifact.wasm.sha256);
    assert.deepEqual(row.checks, sdk.rounds[0].checks);
    assert.equal(row.snapshotBytes, sdk.rounds[0].snapshotBytes);
    assert.equal(row.cache.history, 2161);
    assert.equal(row.cache.cachedCells, row.version === "1.16.0" ? 400000 : 16000);
    assert.equal(row.commands.length, 6);
    for (const [i, capture] of row.commands.entries()) {
      for (const field of ["columns", "rows", "lines", "limit", "prompt", "bytes", "inputSha256", "outputSha256"])
        assert.equal(capture[field], sdk.rounds[0].commands[i][field]);
      assert.equal(capture.prompt, i % 2 === 1);
      assert.equal(capture.rows, 32);
      assert.equal(capture.columns, [120, 512, 8192][i >> 1]);
      assert.equal(capture.lines, i < 4 ? 10000 : 256);
      digest(capture.inputSha256);
      digest(capture.outputSha256);
      assert.equal(capture.ms.length, sdk.trials);
      assert.equal(capture.median, median(capture.ms));
      assert.equal(capture.capacityGrowth.length, sdk.warmups + sdk.trials);
      assert(capture.capacityGrowth.every((bytes) => Number.isSafeInteger(bytes) && bytes >= 0));
      assert.equal(capture.capacityGrowth[0], row.version === "1.16.0" ? [2, 8, 4][i >> 1] * 1024 ** 2 : 0);
    }
  }
  for (let i = 0; i < 6; i += 2) {
    for (const key of ["inputSha256", "outputSha256"])
      assert.equal(sdk.rounds[0].commands[i][key], sdk.rounds[0].commands[i + 1][key]);
  }
  for (const version of [prior, current]) assert.equal(sdk.rounds.filter((r) => r.version === version).length, 4);
  for (const field of ["wasmGrowthBytes", "restoreGrowthBytes"]) {
    const values = (version) => sdk.rounds.filter((r) => r.version === version).map((r) => r[field]);
    if (original) assert(Math.max(...values(current)) < Math.min(...values(prior)), field);
    else {
      const priorFiles = release117("sdk").rounds.filter((row) => row.version === prior);
      assert.deepEqual(
        values(prior),
        priorFiles.map((row) => row[field]),
      );
      assert(Math.max(...values(current)) <= Math.max(...values(prior)), field);
    }
  }
  assert.equal(agent.rounds.length, 18);
  digest(agent.rounds[0].outputSha256);
  const orders = new Set();
  for (let i = 0; i < agent.rounds.length; i += 3) {
    const versions = agent.rounds.slice(i, i + 3).map((row) => row.version);
    orders.add(versions.join());
    assert.deepEqual(versions.sort(), [prior, current, "6.0.0"].sort());
  }
  assert.equal(orders.size, 6);
  for (const row of agent.rounds) assert.equal(row.outputSha256, agent.rounds[0].outputSha256);
  assert.equal(agent.panes, 16);
  assert.equal(agent.lines, 2000);
  assert.equal(agent.trials, 9);
  digest(agent.seedSha256);

  const session = json("session");
  assert.equal(session.packageManifestVersion, current);
  assert.equal(session.wasmSha256, artifact.wasm.sha256);
  assert.deepEqual(session.matchesAfterSplitCSI, { snapshot: true, replay: true });
  for (const [op, samples] of Object.entries(session.samplesMs)) {
    assert.equal(samples.length, session.method.runs);
    assert.deepEqual(session.wallMs[op], { median: median(samples), p95: p95(samples) });
  }
  const bundles = json("bundles");
  assert.equal(bundles.bun, bun);
  const pkg = (version) =>
    bundles.results.find((result) => result.name === artifact.name && result.version === version);
  assert.equal(pkg(current).wasm.sha256, artifact.wasm.sha256);
  assert.equal(pkg(prior).wasm.sha256, artifact.wasm.sha256);
  assert.equal(bundles.brotliQuality, 11);
  assert.equal(bundles.gzipLevel, 9);
  // Preserve the 1.16.0 byte budgets. Verify the actual 1.17.0 control
  // across both release reports. Standalone readers can now omit PLAIN.
  const oldImports = original ? bundles : release117("bundles");
  const budget = oldImports.results.find((p) => p.name === artifact.name && p.version === "1.16.0");
  if (!original) {
    assert.deepEqual(pkg(prior), oldImports.results.at(-1));
    for (const key of ["client", "setGhosttyWasmUrl", "wasm"])
      assert.deepEqual(pkg(current)[key], pkg(prior)[key], key);
    for (const key of ["textOf", "cellsOf"]) {
      digest(pkg(current)[key].sha256);
      for (const bytes of ["raw", "gzip", "brotli"])
        assert(pkg(current)[key][bytes] < pkg(prior)[key][bytes], key + " " + bytes);
    }
  }
  for (const key of ["headless", "canvas", "terminal", "adapter", "setGhosttyWasmUrl"]) {
    for (const bytes of ["raw", "gzip", "brotli"])
      assert(pkg(current)[key][bytes] < budget[key][bytes], key + " " + bytes);
  }
  for (const value of ["textOf", "cellsOf", "client", "setGhosttyWasmUrl"])
    assert.equal(pkg(current)[value].engineCode, false);
  if (archived || existsSync(join(dir, "consumers.json"))) {
    const { control, candidate } = json("consumers");
    assert.equal(control.version, prior);
    const old = original ? json("consumers") : release117("consumers");
    if (!original) assert.deepEqual(control, old.candidate);
    assert.equal(candidate.version, current);
    for (const tool of ["rollup", "esbuild"]) {
      for (const key of ["headless", "canvas", "browser"])
        assert(candidate.results[key][tool].bytes < old.control.results[key][tool].bytes);
      for (const key of ["url", "text", "cells", "client"]) assert.equal(candidate.results[key][tool].engine, false);
      if (!original)
        for (const key of ["text", "cells"])
          assert(candidate.results[key][tool].bytes <= control.results[key][tool].bytes, key + " " + tool);
    }
  }

  const screens = new Map();
  for (const file of ["cadence", "trace", "same-engine"]) {
    const records = read(file + ".jsonl")
      .split("\n")
      .map(JSON.parse);
    const [peer, base, target, info, ...data] = records;
    assert.equal(peer.package, "ghostty-web");
    assert.equal(peer.version, file === "same-engine" ? "0.4.0-next.66.gf027daf" : "0.4.0");
    const web = bundles.results.find((r) => r.name === peer.package && r.version === peer.version);
    assert.equal(web.embeddedWasm.sha256, peer.wasm);
    assert.equal(target.package, artifact.name);
    assert.equal(base.package, artifact.name);
    assert.deepEqual([info.cols, info.rows, info.dpr, info.scrollback], [80, 20, 1, 100]);
    for (const id of [peer, base, target]) digest(id.js);
    assert.equal(target.version, current);
    assert.equal(base.version, prior);
    assert.equal(target.wasm, artifact.wasm.sha256);
    assert.equal(base.wasm, target.wasm);
    assert.equal(info.trace, file === "trace");
    assert.equal(info.bun, bun);
    assert.equal(info.probeFirst ?? false, false);
    assert.equal(info.native ?? false, false);
    assert.equal(info.speedBuild ?? false, false);
    assert.equal(info.delivery, undefined);
    if (!original && file === "same-engine") for (const page of data) assert.equal(page.module, target.wasm);
    assert.equal(peer.wasm === target.wasm, file === "same-engine");
    const count = info.trace ? 3 : 6;
    assert.equal(data.length, count * 9);
    assert.equal(summarizeCadence(records).length, 21);
    const groups = compareBurstRounds(records);
    assert.equal(groups.length, 4);
    for (const group of groups) {
      assert.equal(group.groups, group.workload === "plain" ? count * 3 : count);
      assert.equal(group.groups, group.candidateEarlier + group.peerEarlier + group.tied);
    }
    for (const name of ["retained", "paced", "phase"]) {
      const orders = new Set();
      for (let i = 0; i < count; i++) {
        const ids = data.filter((r) => r.workload === name && r.round === i).map((r) => r.id);
        orders.add(ids.join());
        assert.deepEqual(ids.sort(), [peer.id, base.id, target.id].sort());
      }
      assert.equal(orders.size, count);
    }
    for (const r of data) {
      assert.equal(r.samples.length, 32);
      if (r.workload === "retained") {
        assert.equal(r.retainedDepths.length, 33);
        assert(r.retainedDepths.every((n) => n >= info.rows));
      }
      assert.equal(Object.keys(r.bursts).length, r.workload === "paced" ? 4 : 1);
      for (const [key, b] of Object.entries(r.bursts)) {
        assert.equal(b.samples.length, 5);
        assert(Number.isSafeInteger(b.bytes) && b.bytes > 0);
        digest(b.screen);
        const signature = [b.screen, b.bytes];
        if (screens.has(key)) assert.deepEqual(signature, screens.get(key));
        screens.set(key, signature);
      }
    }
  }
  assert.equal(screens.size, 4);
  for (const renderer of ["gpu", "canvas"]) verifyPath(json("path-" + renderer), current, renderer);
  console.log("Verified release measurements for", artifact.name, current);
  if (original && archived) {
    const report = await verifyCanvas("docs/benchmarks/canvas");
    assert.deepEqual(Object.keys(report.browsers), ["chromium", "firefox", "webkit"]);
    const imports = JSON.parse(readFileSync("docs/benchmarks/canvas/bundles.json", "utf8"));
    assert.equal(imports.bun, bun);
    assert.equal(imports.gzipLevel, bundles.gzipLevel);
    assert.equal(imports.brotliQuality, bundles.brotliQuality);
    assert.deepEqual(imports.results.slice(0, -1), bundles.results.slice(0, -1), "Changed bundle controls");
    const main = imports.results.at(-1);
    assert.equal(main.name, report.artifacts[2].package);
    assert.equal(main.version, report.artifacts[2].version);
    for (const key of ["client", "setGhosttyWasmUrl", "cellsOf", "textOf", "wasm"])
      assert.deepEqual(main[key], pkg(current)[key], key);
    for (const key of ["canvas", "terminal", "headless", "adapter"]) {
      digest(main[key].sha256);
      for (const field of ["raw", "gzip", "brotli"])
        assert(Number.isSafeInteger(main[key][field]) && main[key][field] > 0);
    }
    console.log("Verified the paired Canvas measurements and", report.pixels, "compared pixels");
  }

  if (!original) {
    const paired = await verifyCanvas(join(dir, "canvas"), unpacked);
    assert.equal(paired.artifacts[2].version, current);
    assert.equal(paired.artifacts[2].wasm, artifact.wasm.sha256);
    assert.deepEqual(json("canvas/bundles"), bundles, "The measured imports changed between runs");
    const records = read("same-engine.jsonl").split("\n").map(JSON.parse);
    for (const [i, role] of paired.artifacts.entries()) assert.deepEqual({ ...records[i], id: role.id }, role);
    assert.equal(records[3].chromium, paired.chromium);
    assert(paired.native);
    assert(paired.callback && paired.parsed);
    if (archived) {
      assert(paired.fast);
      assert.deepEqual(Object.keys(paired.browsers), ["chromium", "firefox", "webkit"]);
    }
    console.log("Verified", current, "Canvas, native reply stages and", paired.pixels, "compared pixels");
    if (archived === "1.18.0" || existsSync(join(dir, "webgl"))) {
      const runs = verifyWebglArchive(join(dir, "webgl"));
      for (const run of runs) {
        assert.equal(run.meta.v118.wasm, artifact.wasm.sha256);
        assert.equal(run.browser, paired.chromium);
        assert.equal(run.cpu, json("agent").cpu);
      }
      if (archived) {
        const tables = webglTables(runs);
        const report = readFileSync(dir + ".md", "utf8");
        const followup = read("webgl/README.md");
        for (const [key, table] of Object.entries(tables)) {
          const message = "Stale WebGL2 table " + key + ". Run bun scripts/webgl-tables.mjs";
          assert((key === "report" ? report : followup).includes(table), message);
        }
        const { base, terminal } = runs[0].bundle;
        const bytes = ["raw", "gzip", "brotli"].map((k) => (terminal[k] + base.css[k]).toLocaleString("en"));
        assert(report.includes("| @xterm/xterm 6.0.0 + @xterm/addon-webgl 0.19.0 | " + bytes.join(" | ") + " |"));
      }
      console.log("Verified", runs.length, "WebGL2 comparisons, their session runs and the addon bundle");
    }
  }
}
