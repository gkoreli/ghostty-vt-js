import { coalescingOrder } from "./peers/pane-coalescing.mjs";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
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
} from "./peers/summarize.mjs";
import { panePlot } from "./peers/pane-plot.mjs";
import { engineFor, manifest } from "./peers/manifest.mjs";
import { echoPlan, plan } from "./peers/pty.mjs";
import { matchedFrames, traceOrder, traced, paneArms } from "./peers/frame-trace.mjs";
import { sendPlan } from "./peers/pane-streams.mjs";
import { rateOrder, surfaceModes, surfaceOrder, surfacePackets } from "./peers/pane-surfaces.mjs";
import { drawOrder } from "./peers/draw-order.mjs";
import { cpuOrder } from "./peers/stream-cpu.mjs";
import { gpuArms, uploadOrder, allGpuArms } from "./peers/pane-uploads.mjs";
import { performanceWindow } from "./peers/trial.mjs";
import {
  checkDelivery,
  checkDispatch,
  checkPaneRuns,
  checkSeries,
  checkSurface,
  parseRecords,
  readRecords,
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
