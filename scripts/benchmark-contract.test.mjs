import { coalescingOrder, coalescingMetrics, verifyCoalescing } from "./peers/pane-coalescing.mjs";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { sections } from "./browser-downloads.mjs";
import { verifyReplies } from "./bench-replies.mjs";
import { verifyScreens } from "./bench-screens.mjs";
import { replyStages } from "./check-canvas-paired.mjs";
import { verifyWebglPass } from "./check-webgl.mjs";
import { compareBurstRounds } from "./summarize-cadence.mjs";
import { controls, profileFor, schedule, seeds, studyArms, visible } from "./peers/profiles.mjs";
import { code, expectedReply, marker, question, update } from "./peers/fixtures.mjs";
import {
  archive,
  blockComparison,
  blockDifferences,
  captureTargets,
  collect,
  distribution,
  paired,
  summary,
} from "./peers/summarize.mjs";
import { panePlot } from "./peers/pane-plot.mjs";
import { comparisonArms, engineFor, manifest } from "./peers/manifest.mjs";
import { headlessPackages } from "./peers-node-fixtures.mjs";
import { currentWterm, wtermRelease } from "./peers/wterm.mjs";
import { echoPlan, plan } from "./peers/pty.mjs";
import {
  frameMetrics,
  matchedFrames,
  traceOrder,
  traced,
  paneArms,
  verifyFrameTraces,
  verifyPagePairs,
} from "./peers/frame-trace.mjs";
import { sendPlan, streamMetrics, verifyStreams } from "./peers/pane-streams.mjs";
import {
  rateOrder,
  rateMetrics,
  surfaceModes,
  surfaceOrder,
  surfacePackets,
  surfaceMetrics,
  verifySurfaces,
  verifyRates,
} from "./peers/pane-surfaces.mjs";
import { drawOrder, drawMetrics, verifyDrawOrder } from "./peers/draw-order.mjs";
import { checkCpuBlock, cpuOrder, verifyCpu } from "./peers/stream-cpu.mjs";
import { gpuArms, uploadOrder, allGpuArms, uploadMetrics, verifyUploads } from "./peers/pane-uploads.mjs";
import { replyMetrics, verifyReplyPaths } from "./peers/pane-replies.mjs";
import { hostMetrics, verifyHosts } from "./peers/pane-host.mjs";
import { hundredths } from "./peers/pane-setups.mjs";
import { copyMetrics, verifyCopies } from "./peers/pane-copies.mjs";
import { paneArchive, pairSurfaceLayout, replyOrder, reportDelays, slowestReplies } from "./peers/pane-tables.mjs";
import { performanceWindow } from "./peers/trial.mjs";
import {
  checkDelivery,
  checkDispatch,
  checkPaneRuns,
  checkSeries,
  checkSurface,
  parseRecords,
  planCycles,
  readRecords,
  recordingRows,
  readStudy,
  verifyEcho,
  verifyMarker,
  view,
} from "./peers/verify.mjs";

const read = (file) => readFileSync(new URL("../docs/benchmarks/1.18.0/" + file, import.meta.url), "utf8");
const json = (name) => JSON.parse(read(name + ".json"));
const records = (name) =>
  read(name + ".jsonl")
    .trim()
    .split("\n")
    .map(JSON.parse);
const { artifact } = json("artifact");
const prior = "1.17.0";

test("browser download accounting includes section headers and multi-byte payload lengths", () => {
  const header = [0, 97, 115, 109, 1, 0, 0, 0];
  // A custom section containing a 127-byte name takes 128 bytes plus its id and two length bytes.
  const input = new Uint8Array([...header, 0, 128, 1, 127, ...new Array(127).fill(65), 0, 1, 0]);
  expect(sections(input)).toEqual({
    sections: { code: 0, data: 0, exports: 0, custom: 134, other: 8 },
    exports: 0,
  });
  expect(() => sections(input.subarray(0, -1))).toThrow();
});

test("local measurements can never use the published VT.js identity, even at an identical version", () => {
  const stable = manifest();
  const local = manifest(artifact);
  expect(local.candidate).toEqual(artifact);
  expect(local.packages.vt118).toBeUndefined();
  const { vt118, ...peers } = stable.packages;
  expect(vt118.version).toBe(artifact.version);
  expect(local.packages).toEqual(peers);
  expect(() => readStudy(archive, { only: [] })).not.toThrow();
  expect(() => readStudy(archive, { only: [], candidate: artifact })).toThrow();
});

test("replay validates completed browser cycles and plans only the missing visits", () => {
  const dir = "docs/benchmarks/1.19.0";
  const info = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const plan = planCycles(dir, ["capture", "program", "program-webkit"], info);
  expect(plan.reused).toEqual(["capture", "program"].flatMap((suite) => [0, 1].map((cycle) => ({ suite, cycle }))));
  expect(plan.pending).toEqual([0, 1].map((cycle) => ({ suite: "program-webkit", cycle })));
  expect(plan.versions.chromium).toMatch(/^159\./);
  const tmp = mkdtempSync(join(tmpdir(), "resume-"));
  try {
    const rows = readRecords(join(dir, "program-1.jsonl"));
    const file = join(tmp, "program-1.jsonl");
    const write = () => writeFileSync(file, rows.map((x) => JSON.stringify(x)).join("\n") + "\n");
    write();
    expect(planCycles(tmp, ["program"], info).pending).toEqual([{ suite: "program", cycle: 1 }]);
    rows[0].cycle = 1;
    write();
    expect(() => planCycles(tmp, ["program"], info)).toThrow();
    rows[0].cycle = 0;
    rows.pop();
    write();
    expect(() => planCycles(tmp, ["program"], info)).toThrow();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("one changed peer gets its own complete, balanced session comparison", () => {
  const candidate = JSON.parse(readFileSync(join(paneArchive, "build.json"), "utf8")).package;
  for (const peer of ["xterm", "wterm"]) {
    const narrow = manifest(candidate, { peer, includeOffscreen: true });
    const arms = comparisonArms(narrow);
    expect(arms).toEqual(["vt", "offscreen", peer, peer === "wterm" ? "wgpu" : "addon"]);
    for (const seed of seeds) {
      const cycle = schedule(seed, arms);
      for (const i of arms.keys()) expect(new Set(cycle.map((row) => row[i])).size).toBe(arms.length);
      expect(new Set(cycle.flatMap((row) => row.slice(1).map((id, i) => row[i] + "/" + id))).size).toBe(12);
    }
    expect(() => readStudy("docs/benchmarks/1.19.0", { candidate, peer, includeOffscreen: true, only: [] })).toThrow();
    expect(() => manifest(candidate, { peer })).toThrow();
  }
  expect(() => manifest(candidate, { peer: "unknown", includeOffscreen: true })).toThrow();
  expect(() => headlessPackages("0.6.2", "latest")).toThrow("Unpinned");
});

test("a pane recording must pin the renderer, its matching engine and the exact WASM", () => {
  const path = join(paneArchive, "data");
  const original = JSON.parse(readFileSync(join(path, "manifest.json"), "utf8"));
  const { candidate, packages } = original.controls;
  const previous = wtermRelease("0.6.1"),
    current = wtermRelease();
  expect(previous.wterm.version).toBe("0.6.1");
  expect(current.wterm.version).toBe("0.6.2");
  expect(previous.wasmSha256).not.toBe(current.wasmSha256);
  expect(() => wtermRelease("latest")).toThrow("Unpinned");
  expect(manifest().packages.wterm.version).toBe(currentWterm);
  expect(() => manifest(undefined, { wtermVersion: "latest" })).toThrow("Unpinned");
  const other = packages.wterm.version === currentWterm ? previous : current;
  const tmp = mkdtempSync(join(tmpdir(), "release-pair-"));
  try {
    const check = () => readStudy(tmp, { only: [], candidate, includeOffscreen: true });
    for (const change of [{ wcore: other.wcore }, { wterm: other.wterm }, { wterm: other.wterm, wcore: other.wcore }]) {
      const modified = { ...original, controls: { ...original.controls, packages: { ...packages, ...change } } };
      writeFileSync(join(tmp, "manifest.json"), JSON.stringify(modified));
      expect(check).toThrow();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a valid headless package set cannot supply a different browser comparison", () => {
  const study = readStudy(archive, { only: [] });
  const browser = study.info.controls.packages;
  const other = browser.wcore.version === currentWterm ? "0.6.1" : currentWterm;
  const packages = headlessPackages(other);
  expect(packages.wcore.name).toBe(browser.wcore.name);
  const host = { short: { packages, environment: study.info.environment } };
  expect(() => summary(study, host)).toThrow("Different versions");
  expect(() => headlessPackages("latest")).toThrow("Unpinned");
});

test("a valid JSONL prefix cannot conceal a malformed or unfinished final observation", () => {
  const lines = '{"text":"λ"}\n{"time":1.25}\n';
  expect(parseRecords(Buffer.from(lines))).toEqual([{ text: "λ" }, { time: 1.25 }]);
  for (const suffix of ['{"sample":', "{", "not-json\n", "}\n"]) {
    expect(() => parseRecords(Buffer.from(lines + suffix))).toThrow(SyntaxError);
  }
});

test("compressed recordings enforce the same complete input and reject competing sources", () => {
  const dir = mkdtempSync(join(tmpdir(), "recording-"));
  const path = join(dir, "observations.jsonl");
  const line = '{"text":"λ"}\n';
  try {
    writeFileSync(path + ".gz", gzipSync(line + "{"));
    expect(() => readRecords(path)).toThrow(SyntaxError);
    writeFileSync(path + ".gz", gzipSync(line));
    expect(readRecords(path)).toEqual([{ text: "λ" }]);
    writeFileSync(path, line);
    expect(() => readRecords(path)).toThrow("Ambiguous benchmark recording");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sequential diagnostics check the last line and the complete gzip input", () => {
  const dir = mkdtempSync(join(tmpdir(), "page-recording-"));
  const path = join(dir, "observations.jsonl");
  const large = { title: "λ界".repeat(16000), n: 123456789 };
  const lines = JSON.stringify(large) + "\r\n";
  const read = () => [...recordingRows(path)];
  try {
    const combined = Buffer.concat([gzipSync(lines), gzipSync('{"final":true}')]);
    writeFileSync(path + ".gz", combined);
    expect(read()).toEqual([large, { final: true }]);
    expect(read()).toEqual(readRecords(path));
    const valid = gzipSync(lines);
    for (const invalid of [valid.subarray(0, -4), Buffer.concat([valid, Buffer.from("bad trailer")])]) {
      writeFileSync(path + ".gz", invalid);
      expect(read).toThrow();
    }
    writeFileSync(path + ".gz", gzipSync(lines + '{"bad":'));
    const rows = recordingRows(path);
    expect(rows.next().value).toEqual(large);
    expect(() => rows.next()).toThrow(SyntaxError);
    writeFileSync(path, lines);
    expect(read).toThrow("Ambiguous benchmark recording");
    rmSync(path + ".gz");
    expect(read()).toEqual([large]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verification exhausts the recording even after the last scheduled page", () => {
  const header = { assets: { vt: {} }, version: "test", smoke: true, controls: {} };
  const study = { info: header, versions: { chromium: header.version } };
  const page = { arm: "vt", block: 0, mode: "sample", start: "2026-12-28T00:00:00.000Z" };
  const schedule = [{ block: 0, mode: "sample", arms: ["vt"] }];
  function* records(extra) {
    yield header;
    yield page;
    if (extra) yield page;
  }
  const check = (lines) => verifyPagePairs(lines, study, schedule, () => ({}));
  expect(check(records(false))).toHaveLength(1);
  expect(() => check(records(true))).toThrow(/Unexpected page/);
  expect(() => check([header])).toThrow();
  function* truncated() {
    yield* records(false);
    throw new SyntaxError("truncated row");
  }
  expect(() => check(truncated())).toThrow(SyntaxError);
});

test("only an identical, previously verified marker can reuse its decoded word", () => {
  const rgb = (id) => [...code(id).toString(2)].map((bit) => (bit === "1" ? "00f040" : "f000d0")).join("");
  for (const id of [0, 513, 1023]) {
    const stripe = rgb(id);
    verifyMarker(stripe, id);
    verifyMarker(stripe, id);
    expect(() => verifyMarker(stripe, id ^ 1)).toThrow();
    expect(() => verifyMarker(stripe.slice(0, -6) + "888888", id)).toThrow();
    expect(() => verifyMarker(stripe.toUpperCase(), id)).toThrow();
    verifyMarker(stripe.replace("00f040", "01f141"), id);
    expect(() => verifyMarker(stripe, id + 1024)).toThrow();
  }
});

test("each Chrome diagnostic repeats the same libraries in order and alternates the setting that starts", () => {
  const order = traceOrder(false);
  expect(order).toHaveLength(2 * traced.length * seeds.length);
  for (let i = 0; i < order.length; i += 2) {
    const [first, second] = order.slice(i, i + 2);
    expect(first.block).toBe(i / 2);
    expect(first.arms.toSorted()).toEqual(traced.toSorted());
    expect(second.arms).toEqual(first.arms);
    expect(second.block).toEqual(first.block);
    expect(first.mode).not.toBe(second.mode);
    if (i) expect(first.mode).toBe(order[i - 1].mode);
  }
});

test("staggering changes arrival times while preserving every pane's bytes and 60 Hz schedule", () => {
  for (const block of [0, 1, 5]) {
    const a = sendPlan(block, "together");
    const b = sendPlan(block, "staggered");
    expect(a.last).toEqual(b.last);
    expect(new Set(a.last).size).toBe(6);
    expect(a.events.length).toBe(b.events.length);
    expect(
      a.events.every(({ bytes, id, pane }, i) => {
        const other = b.events[i];
        return (
          pane === other.pane &&
          bytes[0] === 0 &&
          bytes[1] === pane &&
          id === other.id &&
          bytes.equals(other.bytes) &&
          Math.floor(id / 128) === pane + 1
        );
      }),
    ).toBe(true);
    expect(a.events.every((event, i) => event.offset === a.events[i - (i % 6)].offset)).toBe(true);
    expect(
      b.events.every((event, i) => !i || Math.abs(event.offset - b.events[i - 1].offset - 1000 / 360) < 1e-8),
    ).toBe(true);
    expect(
      b.events.every((event, i) => i < 6 || Math.abs(event.offset - b.events[i - 6].offset - 1000 / 60) < 1e-8),
    ).toBe(true);
  }
});

test("Chrome frame references keep missing markers and missing monotonic clocks distinct", () => {
  const images = new Map([
    [10, { reference: 401_123.456789, at: 7000, bytes: 110 }],
    [13, { at: 7500, bytes: 120 }],
    [11, { reference: 401_123.467576, at: 7300, bytes: 130 }],
  ]);
  expect(matchedFrames(images, 10, 4, 401_123_400_000)).toEqual([
    { swap: 56789, bytes: 110 },
    { swap: 67576, bytes: 130 },
    null,
    { swap: null, bytes: 120 },
  ]);
});

test("the draw experiment keeps one build and balances which schedule goes first", () => {
  const blocks = Object.values(Object.groupBy(drawOrder(false), (row) => row.block));
  expect(blocks).toHaveLength(16);
  for (const pair of blocks) {
    expect(pair.map((row) => row.arms)).toEqual([["vt"], ["vt"]]);
    expect(pair.map((row) => row.mode).sort()).toEqual(["after-parse", "animation-frame"]);
  }
  expect(blocks.filter(([first]) => first.mode === "animation-frame")).toHaveLength(8);
});

test("each CPU setup gets two mirrored visits and every position equally often", () => {
  const blocks = cpuOrder();
  expect(blocks).toHaveLength(16);
  for (const { arms, visits } of blocks) {
    expect(arms.toSorted()).toEqual(traced.toSorted());
    expect(visits.slice(0, 4).toSorted()).toEqual(traced.toSorted());
    expect(visits.slice(4)).toEqual(visits.slice(0, 4).toReversed());
  }
  for (const arm of traced)
    for (let i = 0; i < 4; i++) {
      expect(blocks.filter((b) => b.arms[i] === arm)).toHaveLength(4);
      expect(blocks.filter((b) => b.visits[i] === arm)).toHaveLength(4);
    }
});

test("a reverse pass repeats all WebGL2 upload fixtures with the same device pixel ratios", () => {
  const expanded = uploadOrder().flatMap(({ arms, scale }) => arms.map((id) => [scale, id]));
  const first = [1, 1.5, 2].flatMap((scale) => gpuArms.map((id) => [scale, id]));
  expect(expanded).toEqual([...first, ...first.toReversed()]);
  expect(uploadOrder(true)).toEqual([{ block: 0, scale: 1, arms: gpuArms }]);
});

test("Chrome task duration, thread CPU and process CPU stay distinct across a streaming window", () => {
  const before = {
    Timestamp: 24,
    TaskDuration: 3,
    ThreadTime: 11,
    ProcessTime: 19,
    ScriptDuration: 1,
    LayoutCount: 7,
    RecalcStyleCount: 12,
  };
  const after = {
    Timestamp: 26,
    TaskDuration: 3.2,
    ThreadTime: 11.1,
    ProcessTime: 19.4,
    ScriptDuration: 1.05,
    LayoutCount: 7,
    RecalcStyleCount: 14,
  };
  expect(performanceWindow(before, after)).toEqual({
    elapsed: 2000,
    tasks: 200,
    counters: { thread: 100, process: 400, scripts: 50, layouts: 0, restyles: 2 },
  });
  const clock = performanceWindow(before, { ...after, ThreadTime: 11, ProcessTime: 0 });
  expect(clock.counters.thread).toBeNull();
  expect(clock.counters.process).toBeNull();
});

test("account for the whole browser write interval in the CPU window and keep late work visible", () => {
  const receipts = Array.from({ length: 120 }, (_, i) => [
    Buffer.byteLength(update(36 + i, 10)) + 1,
    100 + i * 16,
    101 + i * 16,
    1,
  ]);
  const check = () => checkDelivery({ delivery: { start: 100, receipts }, elapsed: 2000 });
  expect(check()).toEqual({ delivered: 120, remaining: 95 });
  receipts[0][1] = 99.99;
  receipts.at(-1)[2] = 2105;
  expect(check()).toEqual({ delivered: 118, remaining: -5 });
  receipts[2][2] = receipts[2][1] - 1;
  expect(check).toThrow();
  receipts.pop();
  expect(check).toThrow();
});

test("a missing recipient or a different launch order invalidates a reply comparison", () => {
  const data = json("replies");
  const pair = data.results[0].pairs[0];
  const row = pair[0].cases[1];
  row.delivered--;
  expect(() => verifyReplies(data, artifact, prior)).toThrow();
  row.delivered++;
  pair.reverse();
  expect(() => verifyReplies(data, artifact, prior)).toThrow();
});

test("the screen and cursor fixtures must agree even when a read is faster", () => {
  const data = json("screens");
  const sample = data.results[0].pairs[0][0].cases[0];
  sample.samples.fill(1);
  const bad = (changes) => {
    const copy = globalThis.structuredClone(data);
    Object.assign(copy.results[0].pairs[0][0].cases[0], changes);
    expect(() => verifyScreens(copy, artifact, prior)).toThrow();
  };
  expect(verifyScreens(data, artifact, prior)).toHaveLength(6);
  bad({ checked: sample.checked - 1 });
  bad({ reply: "" });
  bad({ inputSha256: "0".repeat(64) });
});

test("slower measurements change the ranking without failing a release", () => {
  const data = json("replies");
  for (const { pairs } of data.results)
    for (const pair of pairs)
      for (const row of pair) for (const group of row.cases) group.samples.fill(row.version === prior ? 1 : 2);
  const summary = verifyReplies(data, artifact, prior);
  expect(summary).toHaveLength(6);
  for (const group of summary) expect(group.fasterPairs).toBe(0);
});

test("two different screens cannot be paired by matching package order alone", () => {
  const data = records("same-engine");
  const candidate = data.find((r) => r.id === data[2].id && r.workload === "paced");
  candidate.bursts.plain.screen = candidate.bursts.styled.screen;
  expect(() => compareBurstRounds(data)).toThrow();
});

test("native timings require every input byte, the queue drain and a unique reply", () => {
  const data = records("canvas/native");
  const run = data.find((r) => r.id === data[2].id && r.workload === "paced");
  const { bytes, samples } = run.bursts.plain;
  const original = samples[0];
  const check = (row) => replyStages([row], false, bytes);
  expect(check(original).wait.median).toBeGreaterThanOrEqual(0);
  for (const key of ["reply", "drainStart"])
    expect(() => check({ ...original, events: original.events.filter(([event]) => event !== key) })).toThrow();
  for (const fields of [{ input: original.calls.input - 1 }, { native: original.replyMs + 1 }])
    expect(() => check({ ...original, calls: { ...original.calls, ...fields } })).toThrow();
});

test("a WebGL2 comparison requires the same engine, backend, inputs, output and trial order", () => {
  const data = records("webgl/public");
  const reference = data[0];
  const check = (records) => verifyWebglPass(records, "public", "original", reference);
  const summary = check(data);
  expect(summary.submitted).toHaveLength(4);
  for (const change of [
    (p) => (p.digests[0] = "0".repeat(64)),
    (p) => (p.renders.v118.backend = "canvas"),
    (p) => (p.screens.plain = p.screens.styled),
    (p) => (p.rows[0].phase = p.rows[1].phase),
    (p) => p.rows[0].triplet.reverse(),
    (p) => (p.rows[0].triplet[0].reply = -1),
  ]) {
    const copy = globalThis.structuredClone(data);
    change(copy[1]);
    expect(() => check(copy)).toThrow();
  }
  const copy = globalThis.structuredClone(data);
  copy[0].inputs.plain.bytes--;
  expect(() => check(copy)).toThrow();
});

test("WebGL2 controls reject changed pixels, missing GPU results and unchanged alternate screens", () => {
  const [reference] = records("webgl/public");
  for (const [mode, mutate] of [
    ["timers", (p) => (p.rows[0].triplet[0].gpuMs = null)],
    ["timers", (p) => (p.renders.xterm.timer = false)],
    ["pixel", (p) => (p.rows[0].triplet[0].color[0] = 0)],
    ["public", (p) => (p.screens["redraw-changed"] = p.screens.redraw)],
  ]) {
    const data = records("webgl/changing/" + mode);
    const check = () => verifyWebglPass(data, mode, "changing", reference);
    expect(check).not.toThrow();
    mutate(data[1]);
    expect(check).toThrow();
  }
});

test("each stable browser setup has every predecessor and position exactly once per cycle", () => {
  expect(profileFor("duplicate")).toBe("vt");
  expect(schedule(seeds[0])).not.toEqual(schedule(seeds[1]));
  for (const seed of seeds) {
    const design = schedule(seed);
    const edges = new Set();
    for (const [i, row] of design.entries()) {
      expect(row.toSorted()).toEqual(controls.toSorted());
      expect(design.map((order) => order[i]).sort()).toEqual(controls.toSorted());
      for (let j = 1; j < row.length; j++) edges.add(row[j - 1] + "/" + row[j]);
    }
    expect(edges.size).toBe(controls.length * (controls.length - 1));
  }
});

test("each PTY query and marker identifies one transaction", () => {
  const ids = Array.from({ length: 256 }, (_, i) => i);
  expect(new Set(ids.map(expectedReply)).size).toBe(ids.length);
  expect(new Set(ids.map(code)).size).toBe(ids.length);
  expect(question(80)).toBe("\x1b[2;1H\x1b[6n\x1b[20;75H");
  expect(expectedReply(80)).toBe("\x1b[2;1R");
  expect(Buffer.from(marker(80)).toString()).toContain("DONE-0080");
  const rgb = code(80)
    .toString(2)
    .split("")
    .map((bit) => (bit === "1" ? "00f040" : "f000d0"))
    .join("");
  expect(() => verifyMarker(rgb, 80)).not.toThrow();
  expect(() => verifyMarker(rgb, 79)).toThrow();
  expect(() => verifyMarker("888888" + rgb.slice(6), 80)).toThrow();
});

test("unseen updates stay in the denominator and paired differences retain input order", () => {
  expect(distribution([3, null, 1, 8])).toEqual({ n: 4, observed: 3, median: 3, p95: 8 });
  expect(distribution([null])).toEqual({ n: 1, observed: 0, median: null, p95: null });
  expect(captureTargets([5, null, 1, 3])).toEqual({ half: 3, ninetyFive: null });
  expect(captureTargets([5, null, null, null])).toEqual({ half: null, ninetyFive: null });
  expect(captureTargets([null, ...Array.from({ length: 19 }, (_, i) => i + 1)])).toEqual({ half: 10, ninetyFive: 19 });
  const a = [
      [1, 4, 5],
      [4, null, 7],
    ],
    b = [
      [2, 100, 3],
      [5, 8, 8],
    ];
  const result = paired(a, b);
  expect(blockDifferences(a, b)).toEqual({ perBlock: [-1, -1], kept: 5 });
  expect(result.median).toBe(-1);
  expect(result.lower).toBe(2);
  expect(result.kept).toBe(5);
  const span = paired([[null], [2, 6, 91], [12, 9, null]], [[3], [5, 8, 3], [7, 6, 0]]);
  expect([span.low, span.high, span.blocks, span.kept]).toEqual([-2, 4, 2, 5]);
  expect(distribution(a[0]).median).toBeGreaterThan(distribution(b[0]).median);
});

test("the pane plot keeps each paired block on its measured side and omits unmatched positions", () => {
  const ids = ["addon", "wgpu", "coder", "xterm", "wterm", "duplicate"];
  const names = Object.fromEntries(ids.map((id) => [id, id]));
  const samples = Object.fromEntries(ids.map((id) => [id, [[1], [1], [1], [1]]]));
  samples.vt = [[0.5], [null], [1], [1.5]];
  const svg = panePlot(samples, names);
  expect(svg.match(/<title>Block /g)).toHaveLength(18);
  expect(svg).not.toContain("Block 2");
  expect(svg).toContain("Block 1 · −0.50 ms");
  expect(svg).toContain("Block 3 · 0.00 ms");
  expect(svg).toContain("Block 4 · +0.50 ms");
  expect(svg.match(/>1 \/ 3<\/text>/g)).toHaveLength(6);
});

test("equal paired times remain ties after subtraction and JSON publication", () => {
  // In binary floating point these equal and opposite differences do not cancel exactly.
  const pair = paired(
    [
      [0.3, 0.1],
      [0.3, 0.1],
    ],
    [
      [0.2, 0.2],
      [0.2, 0.2],
    ],
  );
  expect(pair.lower).toBe(0);
  expect(pair.median).toBe(0);
  expect(pair).toStrictEqual(JSON.parse(JSON.stringify(pair)));
});

function recording(suite) {
  const [header, ...rows] = readFileSync(archive + "/" + suite + "-1.jsonl", "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const inputs = manifest();
  const check = (row) => checkSeries(header, [row, ...rows.slice(1)], inputs);
  expect(() => check(rows[0])).not.toThrow();
  return {
    header,
    rows,
    rejects(mutate) {
      const row = globalThis.structuredClone(rows[0]);
      mutate(row);
      expect(() => check(row)).toThrow();
    },
  };
}

test("the alternate screen must have zero depth before and after restoring the primary screen", () => {
  const series = recording("alternate");
  series.rejects((r) => r.samples[3].history++);
  series.rejects((r) => r.primaryDepth++);
});

test("a program result requires the right PTY reply, traffic, key schedule and actual overlap", () => {
  const series = recording("program");
  series.rejects((r) => (r.samples[1].answer = r.samples[2].answer));
  series.rejects((r) => (r.samples[3].ack = r.samples[3].sent - 1));
  series.rejects((r) => r.transport.bytes--);
  series.rejects((r) => r.transport.trustedKeys--);
  series.rejects((r) => r.samples[4].late++);
  series.rejects((r) => (r.panes[0].first = "0000"));
  for (const column of [2, 4])
    series.rejects((r) => {
      for (const message of r.transport.background) message[column] = 1;
    });
  series.rejects((r) => (r.cost.messages = 0));
  series.rejects((r) => (r.unmatched = ["neighbors"]));
});

test("one unmatched load withholds the whole group without hiding a different workload", () => {
  const { header, rows } = recording("program");
  const row = rows.find((r) => r.arm === "vt");
  row.unmatched = ["neighbors"];
  for (const packet of row.transport.background) if (packet[0] === "neighbors") packet[2] += 10000;
  expect(() => checkSeries(header, rows, manifest())).not.toThrow();
  const { tables, byBlock } = collect({ info: { smoke: false }, records: { program: rows } });
  for (const metric of ["program", "scheduled", "sent", "afterSend"]) {
    const d = tables[metric].neighbors.vt;
    expect(d).toEqual({ median: null, p95: null, n: 128, observed: 0, blocks: 8, missedBlocks: 1 });
    expect(byBlock[metric].neighbors.vt.flat().every((v) => v === null)).toBe(true);
    expect(tables[metric].busy.vt.median).toBeGreaterThan(0);
  }
});

test("a program suite can use other browser engines without manufacturing Chrome counters", () => {
  const { rows } = recording("program");
  const subset = rows.slice(0, controls.length);
  const records = { "program-firefox": subset, "program-webkit": subset };
  const { tables } = collect({ info: { smoke: false }, records });
  for (const name of ["firefox", "webkit"]) {
    expect(engineFor("program-" + name)).toBe(name);
    expect(tables["program-" + name].quiet.vt.n).toBe(16);
    expect(tables["sent-" + name].quiet.vt.n).toBe(16);
    expect(tables["afterSend-" + name].quiet.vt.n).toBe(16);
  }
  expect(tables.resources).toBeUndefined();
  expect(tables.program).toBeUndefined();
});

test("each block uses its own fastest peer, counts ties separately and avoids ratios for RSS", () => {
  const worker = (...values) => ({ observations: values.map((value, block) => ({ block, value })) });
  const series = { vt118: worker(3, 1, 4), headless: worker(7, 3, 8), coder: worker(3, 9, 9), wcore: worker(4, 6, 2) };
  expect(blockComparison(series)).toEqual({ lower: 1, blocks: 3, minimum: 0.5, median: 1, maximum: 3 });
  expect(blockComparison({ ...series, vt118: worker(-1, 0, 2) }, true)).toEqual({ lower: 2, blocks: 3 });
  series.coder.observations.reverse();
  expect(() => blockComparison(series)).toThrow();
});

test("an image can establish several echoes but cannot prove a future or unlit cell", () => {
  const times = echoPlan(0, true).flatMap(({ entries }, i) => entries.map(({ offset }) => i * 400 + offset));
  const n = times.length;
  const stripe = (green) => "00f040".repeat(green) + "111111".repeat(n + 1 - green);
  const images = [2, 4, 6].map((green) => ({ green, cells: stripe(green), at: times[green - 1] + 5 }));
  const row = {
    block: 0,
    calibration: code(0)
      .toString(2)
      .split("")
      .map((bit) => (bit === "1" ? "00f040" : "f000d0"))
      .join(""),
    cursor: [n, 19],
    region: { left: 0, right: 250, y: 118, w: 500, h: 380 },
    frames: images.length + 2,
    invalid: 0,
    baseline: stripe(0),
    images,
    transport: { trustedKeys: n, echoedSpaces: n, bytes: n },
    samples: times.map((at, i) => ({
      at,
      late: 0,
      start: 1,
      sent: 2,
      dispatch: 0.25,
      captured: i === n - 1 ? null : images[i >> 1].at - at,
    })),
  };
  expect(() => verifyEcho(row, true)).not.toThrow();
  for (const mutate of [
    (r) => r.transport.bytes++,
    (r) => r.images[1].green--,
    (r) => r.images[0].at--,
    (r) => (r.baseline = stripe(1)),
    (r) => (r.samples.at(-1).captured = 1),
    (r) => (r.images[1].cells = "f000d0" + r.images[1].cells.slice(6)),
  ]) {
    const copy = globalThis.structuredClone(row);
    mutate(copy);
    expect(() => verifyEcho(copy, true)).toThrow();
  }
});

test("capture evidence must match the request, the sent bytes and the scheduled deadline", () => {
  const series = recording("capture");
  series.rejects((r) => (r.samples[0].captured = r.samples[0].sent - 0.01));
  series.rejects((r) => (r.samples[0].rgb = "00f040".repeat(16)));
  series.rejects((r) => (r.samples[0].rgb = null));
  series.rejects((r) => (r.capture.frames = 1));
  const subset = series.rows.slice(0, controls.length);
  for (const r of subset) {
    for (const s of r.samples) {
      s.captured = 30;
      s.late = 0;
    }
    // Two quiet inputs never arrive and one misses its deadline solely
    // because of launch lateness. Keep all 16 inputs in both denominators.
    r.samples[4].captured = r.samples[5].captured = null;
    r.samples[6].late = 5;
  }
  const { tables } = collect({ info: { smoke: false }, records: { capture: subset } });
  expect(tables.capture.quiet.vt).toEqual({
    median: 30,
    p95: 30,
    n: 16,
    observed: 14,
    half: 30,
    ninetyFive: null,
    scheduledWithin: 13,
  });
});

test("the scheduling control verifies response order and leaves the inline count observational", () => {
  const proof = JSON.parse(readFileSync(archive + "/dispatch.json", "utf8"));
  const info = JSON.parse(readFileSync(archive + "/manifest.json", "utf8"));
  const versions = Object.fromEntries(Object.entries(proof.browsers).map(([key, entry]) => [key, entry.version]));
  const check = () => checkDispatch(proof, { info, versions });
  const sample = proof.browsers.chromium.results[0];
  const first = sample.observations[0];
  const before = check().chromium[sample.id][first.kind].inline;
  first.inline = !first.inline;
  expect(check().chromium[sample.id][first.kind].inline).toBe(before + (first.inline ? 1 : -1));
  sample.forwarded[0] = "\x1b[1;1R";
  expect(check).toThrow();
});

function observationFile(name) {
  const lines = readFileSync(archive + "/" + name + ".jsonl", "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const info = JSON.parse(readFileSync(archive + "/manifest.json", "utf8"));
  const { browser } = JSON.parse(readFileSync(archive + "/chromium-1.jsonl", "utf8").split("\n", 1)[0]);
  return { lines, study: { info, versions: { chromium: browser } } };
}

test("all seven pane backends and the render event for the matching row must agree", () => {
  const { lines, study } = observationFile("panes");
  const check = (changed) => checkPaneRuns([lines[0], changed, ...lines.slice(2)], study);
  expect(check(lines[1])["auto/auto/capture"].neighbors.keys).toHaveLength(256);
  for (const mutate of [
    (r) => (r.panes[5].backend = "dom"),
    (r) => (r.observation.events.at(-1)[1] = 1),
    (r) => r.observation.events.pop(),
    (r) => r.observation.arrivals.pop(),
    (r) => (r.observation.mode = "other"),
  ]) {
    const row = globalThis.structuredClone(lines[1]);
    mutate(row);
    expect(() => check(row)).toThrow();
  }
});

test("a later surface copy cannot fill in a missing latency or pass for motion", () => {
  const { lines, study } = observationFile("surface");
  const first = lines[1];
  const reality = checkSurface(lines, study)[first.mode][first.arm];
  const prior = first.samples.find((s) => s.captured !== null && s.captured < s.requested && s.rgb === s.surface);
  prior.captured = prior.rgb = null;
  const changed = checkSurface(lines, study)[first.mode][first.arm];
  expect(changed.exact).toBe(reality.exact);
  expect(changed.early).toBe(reality.early - 1);
  expect(changed.later).toBe(reality.later + 1);
  const moving = lines.find((r) => r.mode === "moving");
  for (const sample of moving.samples) sample.position = 10;
  expect(() => checkSurface(lines, study)).toThrow();
});

test("the context diagnostic checks actual alpha attributes and counts mismatched settled pixels", () => {
  const { lines, study } = observationFile("contexts");
  const check = () => checkPaneRuns(lines, study, false, true);
  const row = lines.find((r) => r.observation?.mode === "auto/6/capture");
  const before = check();
  row.observation.pixels.sha256 = "0".repeat(64);
  expect(check().identical).toBe(before.identical - 1);
  row.panes[5].alpha = true;
  expect(check).toThrow();
});

test("the opt-in arms balance positions and predecessors in two ten-block squares", () => {
  const arms = studyArms(true);
  expect(studyArms(false)).toEqual(controls);
  expect(arms).toEqual([...controls, "offscreen", "offscreenRepeat"]);
  expect(profileFor("offscreenRepeat")).toBe("offscreen");
  expect(profileFor("duplicate")).toBe("vt");
  const cycles = seeds.map((seed) => schedule(seed, arms));
  expect(cycles[0]).not.toEqual(cycles[1]);
  expect(cycles.flat()).toHaveLength(20);
  for (const cycle of cycles) {
    const preceding = new Set();
    for (const [position, row] of cycle.entries()) {
      expect(row.toSorted()).toEqual(arms.toSorted());
      expect(cycle.map((r) => r[position]).sort()).toEqual(arms.toSorted());
      for (let i = 1; i < row.length; i++) preceding.add(row[i - 1] + "/" + row[i]);
    }
    expect(preceding.size).toBe(90);
  }
});

test("the candidate opt-in leaves the baseline manifest and report structure intact", () => {
  const candidate = { name: "@gkoreli/ghostty-vt-js" };
  const legacy = manifest(candidate);
  const extended = manifest(candidate, { includeOffscreen: true });
  expect(extended).toEqual({ ...legacy, includeOffscreen: true });
  const original = manifest(candidate, { includeOffscreen: true, wtermVersion: "0.6.1" });
  const { wterm, wcore } = wtermRelease("0.6.1");
  expect(original).toEqual({ ...extended, packages: { ...extended.packages, wterm, wcore } });
  expect(() => manifest(undefined, { includeOffscreen: true })).toThrow("requires --candidate");

  const block = 0;
  const samples = plan(block, true).flatMap(({ entries }) => entries.map(() => ({ captured: 20, late: 0 })));
  const report = (controls, arms) =>
    collect({ info: { controls, smoke: true }, records: { capture: arms.map((arm) => ({ arm, block, samples })) } });
  const legacyReport = report(legacy, studyArms(false));
  expect(Object.keys(legacyReport.tables.capture.neighbors)).toEqual(visible);
  expect(Object.keys(legacyReport.byBlock.capture.neighbors)).toEqual(studyArms(false));

  const { tables, byBlock } = report(extended, studyArms(true));
  expect(Object.keys(tables.capture.neighbors)).toEqual([...visible, "offscreen"]);
  expect(Object.keys(byBlock.capture.neighbors)).toEqual(studyArms(true));
  expect(tables.capture.neighbors.offscreen.scheduledWithin).toBe(5);
  expect(byBlock.capture.neighbors.offscreenRepeat).toEqual(byBlock.capture.neighbors.offscreen);
});

test("each OffscreenCanvas view requires WebGL2 backing dimensions and a live context", () => {
  const direct = { backend: "webgl2", cols: 50, rows: 10, pixels: [315, 170] };
  const offscreen = { width: 315, height: 170, drawingBufferWidth: 315, drawingBufferHeight: 170, contextLost: false };
  expect(() => view(direct, "offscreen", true)).toThrow();
  expect(() => view({ ...direct, offscreen }, "offscreen", true)).not.toThrow();
  expect(() => view({ ...direct, offscreen }, "vt", true)).toThrow();
  expect(() => view({ ...direct, offscreen: { ...offscreen, drawingBufferWidth: 300 } }, "offscreen", true)).toThrow();
  expect(() => view({ ...direct, offscreen: { ...offscreen, contextLost: true } }, "offscreen", true)).toThrow();
});

test("the six diagnostic setups and the two four-frame CPU controls stay balanced", () => {
  const order = traceOrder(false, ["together", "staggered"], true);
  expect(order).toHaveLength(24);
  for (let i = 0; i < order.length; i += 2) {
    const [first, second] = order.slice(i, i + 2);
    expect(first.arms.toSorted()).toEqual(paneArms.toSorted());
    expect(second.arms).toEqual(first.arms);
    expect(first.mode).not.toBe(second.mode);
  }
  const cpu = cpuOrder(false, true);
  expect(cpu).toHaveLength(32);
  for (let i = 0; i < cpu.length; i += 2) {
    const [direct, other] = cpu.slice(i, i + 2);
    expect(direct.arms.includes("vt")).toBe(i % 4 === 0);
    expect(other.arms.includes("vt")).toBe(i % 4 !== 0);
    expect(direct.visits.map((id) => (id === "offscreen" ? "vt" : id))).toEqual(
      other.visits.map((id) => (id === "offscreen" ? "vt" : id)),
    );
    expect(direct.arms.length).toBe(4);
  }
  expect(uploadOrder(false, true).map((s) => s.arms)).toEqual([
    allGpuArms,
    allGpuArms,
    allGpuArms,
    allGpuArms.toReversed(),
    allGpuArms.toReversed(),
    allGpuArms.toReversed(),
  ]);
});

test("surface placement rotates every traffic pattern, position and preceding configuration", () => {
  const order = surfaceOrder(false);
  expect(order).toHaveLength(64);
  expect(surfaceOrder(true)).toEqual(order.slice(0, 4));
  const names = [...paneArms.map((id) => id + "/" + id), "offscreen/vt", "vt/offscreen"].sort();
  for (const cycle of [order.slice(0, 32), order.slice(32)]) {
    for (const mode of surfaceModes) {
      const square = cycle
        .filter((step) => step.mode === mode)
        .map((step) => step.arms.map((arm, i) => arm + "/" + step.neighbors[i]));
      expect(square).toHaveLength(8);
      const transitions = new Set();
      for (const [i, row] of square.entries()) {
        expect(row.toSorted()).toEqual(names);
        expect(square.map((items) => items[i]).sort()).toEqual(names);
        for (let j = 1; j < row.length; j++) transitions.add(row[j - 1] + " " + row[j]);
      }
      expect(transitions.size).toBe(56);
    }
    for (let i = 0; i < 4; i++) {
      const modes = cycle.filter((_, j) => j % 4 === i).map((p) => p.mode);
      expect(modes.toSorted()).toEqual([...surfaceModes, ...surfaceModes].sort());
    }
  }
  expect(surfacePackets(0, "broadcast", true)).toBeUndefined();
  const offsets = (mode) => surfacePackets(0, mode, true).events.map((e) => e.offset);
  expect(offsets("on-demand")).toEqual(offsets("continuous"));
  expect(offsets("on-demand")).not.toEqual(offsets("staggered"));
});

test("each surface comparison keeps its own panes, traffic, matching keys and both cycles", () => {
  const sample = (block, arm, neighbor, ms) => ({
    block,
    arm,
    neighbor,
    mode: "continuous",
    delivery: [ms / 2, ms / 2],
    toBridge: [1, 1],
    visible: [ms, block === 0 ? null : ms + 1],
    ages: [ms + 10, null, ms + 20],
  });
  const data = [4, 6, 13, 15].flatMap((ms, i) => [
    sample(i, "offscreen", "vt", ms),
    sample(i, "vt", "offscreen", 18),
    sample(i, "addon", "addon", 10),
    { ...sample(i, "offscreen", "vt", 99), mode: "broadcast" },
    { ...sample(i, "addon", "addon", 11), mode: "broadcast" },
  ]);
  const compare = (rows) => pairSurfaceLayout(rows, "continuous", "offscreen", "vt", "addon");
  const pair = compare(data);
  expect(pair.image.halves).toEqual([-5, 4]);
  expect(pair.image.median).toBe(-0.5);
  expect(pair.image.lower).toBe(2);
  expect(pair.image.kept).toBe(7);
  expect(pair.delivery.median).toBe(-0.25);
  // A 1 ms dispatch window on each side plus 0.2 ms clock slack on
  // both samples gives [-1.65, 1.15] around the -0.25 ms difference.
  expect(pair.after).toEqual([-1.65, 1.15]);
  const missing = data.map((page) => ({ ...page, visible: [null, null] }));
  expect(compare(missing).after).toEqual([null, null]);
  const reversed = globalThis.structuredClone(data);
  reversed[0].delivery[0] = 8;
  expect(() => compare(reversed)).toThrow(/capture clocks/);
  expect(pair.ages.kept).toBe(8);
  expect(pairSurfaceLayout(data, "continuous", "vt", "offscreen", "addon").image.median).toBe(8);
  expect(pairSurfaceLayout(data, "broadcast", "offscreen", "vt", "addon").ages).toBeNull();
  expect(() => compare(data.filter((p) => p.block !== 2 || p.arm !== "addon"))).toThrow();
  expect(() => compare(data.toReversed())).toThrow();
});

test("the rate sweep rotates each frequency and surface assignment and uses every marker once", () => {
  const order = rateOrder(false);
  expect(order).toHaveLength(36);
  expect(rateOrder(true)).toEqual(order.slice(0, 3));
  const pair = (r, i) => r.arms[i] + "/" + r.neighbors[i];
  const setups = ["vt/vt", "vt/offscreen", "offscreen/offscreen", "addon/addon", "wgpu/wgpu", "coder/coder"].sort();
  const rates = [30, 60, 120];
  for (const start of [0, 18]) {
    const cycle = order.slice(start, start + 18);
    const permutations = new Set();
    for (let block = 0; block < 6; block++) {
      const row = cycle.slice(3 * block, 3 * (block + 1));
      expect(row.map((p) => p.mode).sort((a, b) => a - b)).toEqual(rates);
      permutations.add(row.map((p) => p.mode).join(","));
      expect(row.every((p) => p.block === block + start / 3)).toBe(true);
      for (const p of row) expect(p.arms.map((_, slot) => pair(p, slot)).sort()).toEqual(setups);
    }
    expect(permutations.size).toBe(6);
    for (const hz of rates)
      for (let slot = 0; slot < 6; slot++)
        expect(
          cycle
            .filter((p) => p.mode === hz)
            .map((p) => pair(p, slot))
            .sort(),
        ).toEqual(setups);
  }
  for (const smoke of [true, false]) {
    const plans = rates.map((hz) => surfacePackets(4, hz, smoke));
    const fast = plans.at(-1);
    for (const [index, { events, last }] of plans.entries()) {
      const n = (rates[index] * (smoke ? 6 : 14)) / 10;
      expect(events).toHaveLength(n * 6);
      expect(new Set(events.map((e) => e.id)).size).toBe(n * 6);
      expect(events.every(({ offset }, i) => offset === -200 + (Math.floor(i / 6) * 1000) / rates[index])).toBe(true);
      expect(
        events.every(
          ({ pane, bytes, id }, i) =>
            pane === (4 + i) % 6 &&
            bytes[1] === pane &&
            bytes.equals(fast.events[i].bytes) &&
            id === 1 + 170 * pane + Math.floor(i / 6),
        ),
      ).toBe(true);
      expect(last).toEqual(Array.from({ length: 6 }, (_, i) => String(170 * i + n).padStart(4, "0")));
    }
  }
});

test("the coalescing control balances both policies at both stream rates", () => {
  const order = coalescingOrder(false);
  expect(order).toHaveLength(64);
  expect(coalescingOrder(true)).toEqual(order.slice(0, 4));
  const modes = ["60/normal", "60/once", "120/normal", "120/once"].sort();
  for (let cycle = 0; cycle < 4; cycle++) {
    const rows = order.slice(cycle * 16, (cycle + 1) * 16);
    const precedes = new Set();
    for (let pos = 0; pos < 4; pos++) {
      const block = rows.slice(pos * 4, pos * 4 + 4);
      expect(block.map((x) => x.mode).sort()).toEqual(modes);
      expect(
        block.every(
          (x) =>
            x.block === cycle * 4 + pos &&
            x.arms.length === 1 &&
            x.arms[0] === "vt" &&
            x.neighbors.length === 1 &&
            x.neighbors[0] === "offscreen",
        ),
      ).toBe(true);
      expect(
        rows
          .filter((_, i) => i % 4 === pos)
          .map((x) => x.mode)
          .sort(),
      ).toEqual(modes);
      for (let j = 1; j < 4; j++) precedes.add(block[j - 1].mode + "/" + block[j].mode);
    }
    expect(precedes.size).toBe(12);
  }
});

function diagnostic(name) {
  const path = join(paneArchive, "data");
  const { package: candidate, browsers: versions } = JSON.parse(readFileSync(join(paneArchive, "build.json"), "utf8"));
  const { info } = readStudy(path, { candidate, only: [], includeOffscreen: true });
  const lines = readRecords(join(path, name + ".jsonl"));
  return { lines, study: { info, versions } };
}

test("Chrome records the final fragment. The page must receive and account for every complete message", () => {
  const { lines, study } = diagnostic("frames");
  const page = lines.find((row) => row.arm === "vt" && row.mode === "default");
  const check = () => verifyFrameTraces(lines, study);
  expect(check()).toHaveLength(144);
  const partial = globalThis.structuredClone(page);
  partial.observation.trace.messages[0][1] = 50;
  expect(frameMetrics(partial)).toEqual(frameMetrics(page));
  for (const breakPage of [
    (p) => (p.observation.trace.messages[0][1] = p.observation.delivered[0][0] + 1),
    (p) => p.observation.delivered[0][0]--,
    (p) => p.observation.delivered.find(([, multi]) => !multi)[0]--,
    (p) => p.observation.trace.keys.pop(),
    (p) => (p.observation.marks[1] += 2000),
    (p) => (p.observation.trace.messages[1][0] = p.observation.trace.messages[2][0]),
    (p) => p.observation.marks.pop(),
    (p) => p.observation.frames.pop(),
    (p) => (p.observation.frames.find(Boolean).bytes = -1),
    (p) => (p.observation.frames.find(Boolean).swap = 1.1),
    (p) => p.observation.trace.activations.reverse(),
    (p) => (p.observation.trace.mainFrames[0][1] = -1),
    (p) => (p.observation.atlas.find((v) => !v.main).draws = []),
    (p) => (p.observation.atlas[0].allocations[0][3] = 0),
    (p) => (p.panes[4].backend = "canvas"),
  ]) {
    const copy = globalThis.structuredClone(page);
    breakPage(copy);
    expect(() => frameMetrics(copy)).toThrow();
  }
  const disabled = globalThis.structuredClone(lines.find((p) => p.mode === "without-input-deferral"));
  disabled.observation.trace.policy[0][1] = "discrete_input_response";
  expect(() => frameMetrics(disabled)).toThrow("Input deferral still active");
  const uncertain = globalThis.structuredClone(page);
  const first = uncertain.observation.frames.findIndex(Boolean);
  uncertain.observation.frames[first].swap = null;
  const absent = frameMetrics(uncertain);
  expect(absent.references[first]).toBeNull();
  uncertain.observation.frames[first].swap = -100;
  const stale = frameMetrics(uncertain);
  expect(stale.references[first]).toBeNull();
  expect(stale.stale).toBe(absent.stale + 1);
  expect(() => verifyFrameTraces(lines.slice(0, -1), study)).toThrow();
  lines[0].assets.vt.assets["terminal.js"].sha256 = "0".repeat(64);
  expect(check).toThrow();
});

test("neighbor images keep the right pane, update, delivery schedule and foreground pixels", () => {
  const { lines, study } = diagnostic("streams");
  const check = () => verifyStreams(lines, study);
  expect(check()).toHaveLength(144);
  const page = lines.find((row) => row.arm === "vt" && row.mode === "staggered");
  for (const breakPage of [
    (p) => p.observation.images.reverse(),
    (p) => (p.observation.images[0][0][2] = "0".repeat(96)),
    (p) => p.observation.images[2].reverse(),
    (p) => (p.observation.regions[0].left = p.observation.regions[1].left),
    (p) => p.observation.stamps.pop(),
    (p) => (p.observation.deadlines[0] += 0.1),
    (p) => (p.mode = "together"),
    (p) => (p.panes[2].first = p.panes[1].first),
    (p) => (p.samples.at(-1).rgb = "0".repeat(96)),
  ]) {
    const copy = globalThis.structuredClone(page);
    breakPage(copy);
    expect(() => streamMetrics(copy)).toThrow();
  }
  const { images } = page.observation;
  const n = images[0].length;
  const original = streamMetrics(page);
  images[0].splice(0, n - 1);
  const sparse = streamMetrics(page);
  expect(sparse.delays.length).toBe(original.delays.length - n + 1);
  expect(sparse.ages.filter((v) => v === null).length).toBeGreaterThan(original.ages.filter((v) => v === null).length);
  [lines[1], lines[2]] = [lines[2], lines[1]];
  expect(check).toThrow();
});

test("earlier scheduling needs a real foreground WebGL call in each forced interval", () => {
  const { lines, study } = diagnostic("draw");
  expect(verifyDrawOrder(lines, study)).toHaveLength(32);
  const page = lines.find((p) => p.mode === "after-parse");
  const { requests, atlas } = page.observation;
  const tick = requests[0];
  const main = atlas.find((p) => p.main);
  main.draws = main.draws.filter((t) => t < tick.start || t > tick.end);
  expect(() => drawMetrics(page)).toThrow("Forced draw never reached WebGL");
  expect(() => verifyDrawOrder(lines, study)).toThrow();
});

test("a shared-thread visit requires all visible frames, the correct message count and a fresh final screen", () => {
  const { lines, study } = diagnostic("cpu");
  expect(verifyCpu(lines, study)).toHaveLength(32);
  const page = lines[1],
    order = cpuOrder(false, true)[0];
  for (const change of [
    (p) => (p.boxes[2][0] = p.boxes[1][0]),
    (p) => (p.boxes[0][5] = true),
    (p) => (p.windows[0].cost.counters.thread = -1),
    (p) => p.windows.pop(),
    (p) => p.windows[0].cost.messages--,
    (p) => p.windows[0].cost.delivery.receipts[0][1]--,
    (p) => p.windows[0].cost.delivery.receipts.splice(50, 1),
    (p) => p.windows[2].receipts.reverse(),
    (p) => p.windows[3].receipts[118][0]--,
    (p) => p.windows[3].sent.pop(),
    (p) => (p.windows[5].panes[5].first = p.windows[0].panes[5].first),
    (p) => (p.windows[4].panes[0].backend = "lost"),
  ]) {
    const copy = globalThis.structuredClone(page);
    change(copy);
    expect(() => checkCpuBlock(copy, order)).toThrow();
  }
});

test("placing a second document requires measured renderer placement and the exact foreground packets", () => {
  const { lines, study } = diagnostic("host");
  expect(verifyHosts(lines, study)).toHaveLength(144);
  for (const mode of ["same-site", "cross-site"]) {
    const page = lines.find((p) => p.mode === mode);
    for (const breakPage of [
      (p) => (p.observation.sameThread = !p.observation.sameThread),
      (p) => (p.observation.documents[1][2] = true),
      (p) => (p.observation.documents[0][0] = 1.5),
      (p) => (p.observation.sameProcess = !p.observation.sameProcess),
      (p) => p.observation.arrivals.pop(),
      (p) => p.observation.arrivals[1][0]++,
      (p) => (p.observation.arrivals[1][1] = 0),
      (p) => p.observation.images[3].splice(0),
      (p) => (p.panes[0].cols = 100),
    ]) {
      const copy = globalThis.structuredClone(page);
      breakPage(copy);
      expect(() => hostMetrics(copy)).toThrow();
    }
  }
});

test("GPU traffic requires the typed payload, all six devices or tiles and the full expected text", () => {
  const { lines, study } = diagnostic("uploads");
  expect(verifyUploads(lines, study)).toHaveLength(24);
  const first = lines[1];
  const expected = uploadOrder(false, true)[0];
  for (const change of [
    (p) => (p.samples[0].buffers[1] += 4),
    (p) => (p.samples.at(-1).screen = "1".repeat(64)),
    (p) => p.samples.pop(),
    (p) => (p.samples[2].draws[1][0] = p.samples[2].draws[0][0]),
    (p) => (p.samples[0].targets[1] = 4),
    (p) => (p.samples[3].textures[0][2] = 0),
    (p) => (p.dpr = 4),
    (p) => (p.panes[1].first = "0001"),
  ]) {
    const copy = globalThis.structuredClone(first);
    change(copy);
    expect(() => uploadMetrics(copy, expected, false)).toThrow();
  }
  const shared = globalThis.structuredClone(lines.find((p) => p.arm === "wgpu"));
  shared.samples[0].copies = shared.samples[0].copies.filter((id) => id !== 2);
  expect(() => uploadMetrics(shared, expected, false)).toThrow();
  expect(() => verifyUploads(lines.slice(0, -1), study)).toThrow();
});

test("the published WebGL2 byte counts reconcile with every draw and the two rectangle buffers", () => {
  const { lines, study } = diagnostic("uploads");
  verifyUploads(lines, study);
  for (const { arm, samples } of lines.slice(1)) {
    let slots = 0;
    let total = 0;
    for (const { buffers, draws } of samples) {
      const expected = draws.map(([, count], index) => {
        // In this release xterm.js draws a background, glyphs, then an empty cursor per pane.
        if (arm === "addon" && index % 3 !== 1) {
          expect(count).toBe(index % 3 === 0 ? 1 : 0);
          return 640;
        }
        slots += count;
        return (arm === "addon" ? 44 : 24) * count;
      });
      expect(buffers).toEqual(expected);
      total += buffers.reduce((sum, value) => sum + value, 0);
    }
    expect([slots / samples.length, total / samples.length]).toEqual(
      {
        vt: [970, 23280],
        offscreen: [970, 23280],
        addon: [1590, 77640],
        wgpu: [6000, 144000],
      }[arm],
    );
  }
});

test("a trusted key must reach the correct cursor report on one clock in each browser", () => {
  for (const engine of ["chromium", "firefox", "webkit"]) {
    const { lines, study } = diagnostic("replies-" + engine);
    const results = verifyReplyPaths(lines, study, engine);
    expect(results).toHaveLength(72);
    expect(results.every((r) => r.stages.length === 16)).toBe(true);
    const real = lines.find((p) => p.arm === "vt");
    const valid = replyMetrics(real);
    expect(valid.matched).toBe(true);
    for (const leg of valid.stages) {
      expect(leg.input + leg.trip + leg.report).toBeCloseTo(leg.total, 6);
      expect(leg.call + leg.fromReturn).toBeCloseTo(leg.report, 6);
    }
    for (const change of [
      (p) => p.observation.sends.pop(),
      (p) => (p.observation.sends[0][0] = expectedReply(2)),
      (p) => (p.observation.sends.at(-1)[1] = 0),
      (p) => p.observation.arrivals.pop(),
      (p) => p.observation.arrivals.at(-1)[0]--,
      (p) => (p.observation.arrivals[1][1] = 0),
      (p) => (p.observation.arrivals[2][2] = NaN),
      (p) => (p.observation.arrivals[3][3] = 1),
      (p) => (p.samples.at(-1).dispatch += 500),
      (p) => (p.samples.at(-1).answer = expectedReply(0)),
      (p) => p.transport.verifiedResponses--,
    ]) {
      const copy = globalThis.structuredClone(real);
      change(copy);
      expect(() => replyMetrics(copy)).toThrow();
    }
    const late = globalThis.structuredClone(real);
    late.observation.sends.at(-1)[1] += 500;
    expect(replyMetrics(late).overrun).toBeGreaterThan(valid.overrun);
    lines[0].version = "other";
    expect(() => verifyReplyPaths(lines, study, engine)).toThrow();
  }
});

test("surface placement and page animation require evidence on the correct panes during the keys", () => {
  const { lines, study } = diagnostic("surfaces");
  const results = verifySurfaces(lines, study);
  expect(results).toHaveLength(512);
  const shared = lines.find((p) => p.mode === "broadcast" && p.arm === "vt" && p.neighbor === "offscreen");
  expect(surfaceMetrics(shared).counts).toBeUndefined();
  expect(() => surfaceMetrics({ ...shared, mode: "on-demand" })).toThrow();
  expect(() => surfaceMetrics({ ...shared, observation: { ...shared.observation, arrivals: [] } })).toThrow();
  const spaced = lines.find((p) => p.mode === "staggered");
  expect(() => surfaceMetrics({ ...spaced, mode: "on-demand" })).toThrow();
  const side = lines.find((p) => p.mode === "continuous" && p.arm === "vt" && p.neighbor === "offscreen");
  expect(surfaceMetrics(side).ticks).toBeGreaterThan(0);
  for (const change of [
    (p) => p.observation.hostTicks.reverse(),
    (p) => (p.observation.hostTicks = []),
    (p) => (p.observation.hostTicks = p.observation.hostTicks.slice(0, 1)),
    (p) => (p.mode = "on-demand"),
    (p) => (p.neighbor = "vt"),
    (p) => (p.arm = "offscreen"),
    (p) => (p.panes[3].offscreen = undefined),
    (p) => (p.panes[1].offscreen.contextLost = true),
    (p) => (p.view.offscreen = p.panes[0].offscreen),
  ]) {
    const copy = globalThis.structuredClone(side);
    change(copy);
    expect(() => surfaceMetrics(copy)).toThrow();
  }
  const direct = lines.find(
    (p) => p.mode === "continuous" && p.arm === "vt" && p.neighbor === "vt" && p.block === side.block,
  );
  const left = lines.indexOf(direct),
    right = lines.indexOf(side);
  [lines[left], lines[right]] = [lines[right], lines[left]];
  expect(() => verifySurfaces(lines, study)).toThrow();
});

test("both WebGL2 modes have their own noise control, median and point count", () => {
  const keys = ["vt", "duplicate", "offscreen", "offscreenRepeat", "addon", "wgpu", "coder", "wterm", "xterm"];
  const samples = Object.fromEntries(
    keys.map((id) => [
      id,
      Array.from({ length: 20 }, () => [id === "vt" ? 30 : id === "offscreen" || id === "offscreenRepeat" ? 15 : 31]),
    ]),
  );
  const labels = Object.fromEntries(keys.map((k) => [k, k]));
  const direct = panePlot(samples, labels),
    other = panePlot(samples, labels, "offscreen");
  for (const p of [direct, other]) expect(p.match(/<title>Block /g)).toHaveLength(120);
  expect(direct.match(/>20 \/ 20<\/text>/g)).toHaveLength(6);
  expect(other.match(/>20 \/ 20<\/text>/g)).toHaveLength(5);
  expect(other).toContain("Block 20 · 0.00 ms");
  expect(other).toContain("Block 20 · −16.00 ms");
});

test("recorded half hundredths use the same decimal convention as the interactive charts", () => {
  expect([0.045, 2.985, -0.045, -0.001, null].map(hundredths)).toEqual(["0.05", "2.99", "-0.05", "0.00", "—"]);
});

test("shared WebGL2 copy timing requires all seven targets on one device and a control with no wrapper", () => {
  for (const engine of ["chromium", "firefox", "webkit"]) {
    const { lines, study } = diagnostic("copies-" + engine);
    const replay = () => verifyCopies(lines, study, engine);
    const data = replay();
    expect(data).toHaveLength(8);
    expect(data.filter((p) => p.durations)).toHaveLength(4);
    expect(data.filter((p) => p.matched)).toHaveLength(engine === "firefox" ? 0 : 8);
    const measured = lines.find((p) => p.mode === engine + "/measured");
    const plain = lines.find((p) => p.mode === engine + "/ordinary");
    const { tiles } = measured.observation;
    expect(copyMetrics(plain).inside).toBeUndefined();
    const timed = copyMetrics(measured);
    expect(timed.sizes).toEqual(["4096 × 4096"]);
    expect(timed.inside).toBeLessThanOrEqual(timed.elapsed);
    // Replay a call crossing each edge of the window. Only whole calls
    // enter the percentile, but the time inside both partial calls counts.
    const clipped = globalThis.structuredClone(measured);
    const traffic = clipped.transport.background.filter(([group]) => group === "neighbors");
    const start = traffic[0][4];
    const end = Math.max(traffic.at(-1)[5], clipped.observation.sends.at(-1)[1]);
    const call = (a, b, where = 0) => [a, b, where, 4096, 4096];
    const tick = Math.ceil(start) + 5;
    clipped.observation.tiles.calls = [
      call(start - 5, start - 4),
      call(start - 2, start + 1),
      ...Array.from({ length: 7 }, (_, id) => call(tick + 3 * id, tick + 3 * id + 1, id)),
      call(end - 2, end + 8),
      call(end + 10, end + 12),
    ];
    const testWindow = copyMetrics(clipped);
    expect(testWindow.inside).toBeCloseTo(10, 7);
    expect(testWindow.durations).toEqual(Array(7).fill(1));
    for (const change of [
      (p) => p.observation.tiles.devices++,
      (p) => (p.observation.tiles.calls[1][1] = -1),
      (p) => (p.observation.tiles.calls[0][0] = NaN),
      (p) => p.observation.tiles.calls.reverse(),
      (p) => (p.observation.tiles.calls[0][4] = 0),
      (p) => (p.observation.tiles.calls[0][2] = 7),
      (p) => (p.observation.tiles.calls = p.observation.tiles.calls.filter(([, , id]) => id !== 4)),
      (p) =>
        p.observation.tiles.calls.forEach((c) => {
          c[0] += 1e6;
          c[1] += 1e6;
        }),
      (p) => p.observation.sends.pop(),
      (p) => (p.arm = "wterm"),
    ]) {
      const copy = globalThis.structuredClone(measured);
      change(copy);
      expect(() => copyMetrics(copy)).toThrow();
    }
    plain.observation.tiles = tiles;
    expect(replay).toThrow();
    delete plain.observation.tiles;
    lines[0].version = "other";
    expect(replay).toThrow();
  }
});

test("a rate change requires its own six streams, exact timings, correct pixels and visible backends", () => {
  const { lines, study } = diagnostic("rates");
  const results = verifyRates(lines, study);
  expect(results).toHaveLength(216);
  for (const rate of [30, 60, 120]) {
    const pages = results.filter((p) => p.mode === rate);
    expect(pages).toHaveLength(72);
    expect(pages.every((p) => p.late.length === (6 * rate * 14) / 10 && p.ages.length === 96)).toBe(true);
    const r = lines.find((p) => p.mode === rate && p.arm === "vt" && p.neighbor === "offscreen");
    for (const change of [
      (p) => (p.mode = rate === 30 ? 120 : 30),
      (p) => (p.observation.deadlines[12] += 0.2),
      (p) => (p.observation.images[3][0] = p.observation.images[0][0]),
      (p) => p.observation.images[4].reverse(),
      (p) => p.observation.arrivals.splice(12, 1),
      (p) => p.transport.background.pop(),
      (p) => (p.observation.cost.start += 5000),
      (p) => (p.observation.cost.elapsed = 1),
      (p) => (p.observation.cost.counters.thread = null),
      (p) => (p.panes[4].offscreen = undefined),
      (p) => p.observation.hostTicks.push(31),
      (p) => (p.neighbor = "vt"),
    ]) {
      const copy = globalThis.structuredClone(r);
      change(copy);
      expect(() => rateMetrics(copy)).toThrow();
    }
  }
  [lines[1], lines[2]] = [lines[2], lines[1]];
  expect(() => verifyRates(lines, study)).toThrow();
});

test("the coalescing control verifies the actual decision, draw counts, vertex bytes and CPU window", () => {
  const { lines, study } = diagnostic("coalescing");
  const results = verifyCoalescing(lines, study);
  expect(results).toHaveLength(64);
  for (const hz of [60, 120])
    for (const once of [false, true]) {
      const pages = results.filter((p) => p.hz === hz && p.once === once);
      expect(pages).toHaveLength(16);
      expect(pages.every((p) => p.frames > 0 && p.frames >= p.windows && p.bytes > 0 && p.thread > 0)).toBe(true);
      expect(pages.every((p) => (once ? p.accepted : p.suppressed) === 0)).toBe(true);
      if (hz === 120) expect(pages.some((p) => (once ? p.suppressed : p.accepted) > 0)).toBe(true);
    }
  const trial = lines.find(
    (p) =>
      p.mode === "120/normal" &&
      p.observation.events[0].some(([type, , eligible, used]) => type === 0 && eligible && used),
  );
  const first = (r, kind) => r.observation.events[0].find((e) => e[0] === kind);
  for (const change of [
    (r) => (first(r, 0)[2] = !first(r, 0)[2]),
    (r) => (first(r, 0)[3] = !first(r, 0)[3]),
    (r) => (first(r, 1)[1] = NaN),
    (r) => (first(r, 1)[2] = 1),
    (r) => (first(r, 1)[3][0] += 4),
    (r) => first(r, 1)[4][1]++,
    (r) => (r.observation.events[0] = []),
    (r) => r.observation.events.pop(),
    (r) => (r.observation.cost.counters.thread = null),
    (r) => (r.observation.cost.start += 5000),
    (r) => (r.observation.cost.elapsed = 1),
    (r) => (r.arm = "offscreen"),
    (r) => (r.mode = "60/normal"),
  ]) {
    const copy = globalThis.structuredClone(trial);
    change(copy);
    expect(() => coalescingMetrics(copy)).toThrow();
  }
  const control = lines.find(
    (p) =>
      p.mode === "120/once" &&
      p.observation.events.some((seq) => seq.some(([type, , eligible, used]) => type === 0 && eligible && !used)),
  );
  expect(() => coalescingMetrics({ ...control, mode: "120/normal" })).toThrow("Wrong coalescing control");
  expect(() => verifyCoalescing(lines.slice(0, -1), study)).toThrow();
});

test("the slowest five percent use one set of confirmed requests across every bridge interval", () => {
  const ordinary = { start: 1, sent: 2, reply: 3, ack: 4 };
  const commands = Array.from({ length: 40 }, (_, block) => ({ block, key: ordinary }));
  commands[3] = { block: 4, key: { start: 0, sent: 1, reply: 9, ack: 10 } };
  commands[4] = { block: 4, key: { start: 3, sent: 4, reply: 8, ack: 10 } };
  commands[5] = { block: 5, key: { start: 7, sent: 8, reply: 9, ack: 10 } };
  const before = globalThis.structuredClone(commands);
  expect(slowestReplies(commands)).toEqual({ blocks: 1, intervals: [1.5, 1, 6, 1.5], total: 10 });
  expect(commands).toEqual(before);
});

test("one-millisecond reply counts respect the recorded clock precision", () => {
  const stages = [0, 0.999, 1 - Number.EPSILON, 16.055].map((report) => ({ report }));
  expect(reportDelays(stages)).toEqual({ long: 2, max: 16.055 });
});

test("send timestamps on either side of write return keep clock ties and count only positive delays", () => {
  const order = replyOrder([-0.07, 0, Number.EPSILON, 0.003, 0.013].map((fromReturn) => ({ call: 0.08, fromReturn })));
  expect(order).toEqual({
    earlier: 1,
    tied: 2,
    later: 2,
    call: { n: 5, median: 0.08, p95: 0.08 },
    gap: { n: 2, median: 0.008, p95: 0.013 },
  });
});
