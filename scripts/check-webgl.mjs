// bun scripts/check-webgl.mjs [measurements directory] [--json]
// The archived producer used the original inputs in every pass header.
// Reconstruct both sets of expected rows, including the changing control.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { orders } from "./benchmark-packages.mjs";
import { burstTail } from "./canvas-workloads.mjs";
import { expectedVisibleHashes } from "./check-canvas-cells.mjs";
import { median, p95, verifyPath } from "./check-path.mjs";

export const webglArchive = "docs/benchmarks/1.18.0/webgl";
const ids = ["v117", "v118", "xterm"];
const works = ["plain", "styled", "unicode", "redraw"];
const phases = Array.from({ length: 8 }, (_, i) => i / 8);
const order = orders(ids, 6);
const variants = {
  original: ["public", "trace", "timers", "pixel"],
  changing: ["public", "trace", "timers", "pixel"],
  equal: ["timers"],
  nohistory: ["public"],
};
const metrics = { public: ["returned", "reply", "submitted"], trace: ["draw"], timers: ["gpuMs"], pixel: ["pixel"] };
const screens = [expectedVisibleHashes(false), expectedVisibleHashes(true)];
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const lines = (file, limit) => readFileSync(file, "utf8").trim().split("\n", limit).map(JSON.parse);
const [control] = lines("docs/benchmarks/1.18.0/canvas/draw.jsonl", 1);
const imports = json("docs/benchmarks/1.18.0/bundles.json");
const stats = (values) => ({ median: median(values), p95: p95(values) });

function verifyBuilds(meta, bundle) {
  assert.equal(bundle.bun, imports.bun);
  assert.equal(bundle.brotliQuality, imports.brotliQuality);
  assert.equal(bundle.gzipLevel, imports.gzipLevel);
  assert.deepEqual(
    bundle.base,
    imports.results.find((p) => p.name === "@xterm/xterm"),
  );
  assert.deepEqual(bundle.addon, { name: "@xterm/addon-webgl", version: "0.19.0" });
  assert.match(bundle.terminal.sha256, /^[0-9a-f]{64}$/);
  for (const key of ["raw", "gzip", "brotli"])
    assert(Number.isSafeInteger(bundle.terminal[key]) && bundle.terminal[key] > 0);
  for (const [id, expected] of Object.entries({
    v117: imports.results[0],
    v118: imports.results.at(-1),
    xterm: bundle.base,
    addon: bundle.addon,
  })) {
    const build = meta[id];
    assert.equal(build.name, expected.name);
    assert.equal(build.version, expected.version);
    assert.match(build.js, /^[0-9a-f]{64}$/);
    if (expected.wasm) assert.equal(build.wasm, expected.wasm.sha256);
  }
  assert.match(meta.xterm.css, /^[0-9a-f]{64}$/);
}

function checkEntry(entry, mode, variant, index) {
  for (const key of ["arrival", "returned", "reply", "submitted"])
    assert(Number.isFinite(entry[key]) && entry[key] >= 0, key);
  assert(entry.returned <= entry.reply && entry.reply <= entry.submitted);
  assert(Number.isSafeInteger(entry.frames) && entry.frames > 0);
  assert(Number.isSafeInteger(entry.history) && (variant === "nohistory" ? entry.history === 0 : entry.history >= 100));
  if (mode === "public") {
    assert.equal(entry.draw, undefined);
    assert.equal(entry.count, undefined);
  } else {
    assert(Number.isSafeInteger(entry.count) && entry.count > 0);
    assert(Number.isFinite(entry.draw) && entry.draw >= 0 && entry.draw <= entry.submitted);
  }
  if (mode === "timers") assert(Number.isFinite(entry.gpuMs) && entry.gpuMs > 0, "Missing or disjoint GPU query");
  else assert.equal(entry.gpuMs, undefined);
  if (mode === "pixel") {
    assert(Number.isFinite(entry.pixel) && entry.pixel >= entry.submitted);
    // Four warmups + eight observations per workload, alternating marker color.
    assert.deepEqual(entry.color, [burstTail((index + 4) % 6).red, 32, 48, 255]);
  } else {
    assert.equal(entry.pixel, undefined);
    assert.equal(entry.color, undefined);
  }
}

function summarize(workload, rows, key) {
  assert.equal(rows.length, 48);
  const values = ids.map((id) => rows.map((row) => row[id][key]));
  const lower = (a, b) => values[a].filter((v, i) => v < values[b][i]).length;
  // Browser timestamps are logged in µs and timer queries in ns. Average
  // integral ticks so that a half-step rounds the same way in every table.
  const scale = key === "gpuMs" ? 1e6 : 1e3;
  const measurements = values.map((series) => {
    const ticks = series.map((v) => Math.round(v * scale));
    return { median: median(ticks) / scale, p95: p95(ticks) / scale };
  });
  const close = (r) => Math.abs(Math.round(r.v118.arrival * 1000) - Math.round(r.xterm.arrival * 1000)) <= 1000;
  return {
    workload,
    measurements,
    lower: { previousVsXterm: lower(0, 2), currentVsXterm: lower(1, 2), currentVsPrevious: lower(1, 0) },
    ...(key === "submitted"
      ? {
          withinOneMs: rows.filter(close).length,
          lowerWithinOneMs: rows.filter((r) => close(r) && r.v118.submitted < r.xterm.submitted).length,
          retained: ids.map((id) => {
            const sizes = rows.map((r) => r[id].history);
            return [Math.min(...sizes), Math.max(...sizes)];
          }),
        }
      : {}),
    ...(key === "draw" || key === "gpuMs"
      ? { multipleCalls: ids.map((id) => rows.filter((r) => r[id].count > 1).length) }
      : {}),
  };
}

export function verifyWebglPass(records, mode, variant, reference) {
  const [header, ...pages] = records;
  assert.deepEqual(header, { ...reference, mode, ...(variant === "original" ? {} : { variant }) });
  assert.equal(pages.length, 6);
  const groups = Object.fromEntries(works.map((k) => [k, []]));
  for (const [i, page] of pages.entries()) {
    assert.equal(page.round, i);
    assert.deepEqual(page.ids, order[i]);
    assert.deepEqual(page.digests, [header.meta.v117.wasm, header.meta.v118.wasm]);
    assert.deepEqual(page.screens, screens[Number(variant === "changing")]);
    assert(Number.isFinite(page.interval) && page.interval > 0);
    assert.deepEqual(page.renders.v117, page.renders.v118, "VT.js renderer configuration changed");
    for (const id of ids) {
      const device = page.renders[id];
      const xt = id === "xterm";
      assert.equal(device.backend, xt ? "WebglAddon" : "webgl2");
      assert.equal(device.preference, xt ? "WebglAddon" : "auto");
      assert.deepEqual(device.grid, [80, 20]);
      assert.equal(device.gpu, page.renders.v118.gpu);
      assert.deepEqual(device.size, [variant === "equal" ? 720 : xt ? 640 : 680, 320]);
      assert.equal(device.attributes.alpha, xt);
      assert.equal(device.attributes.preserveDrawingBuffer, false);
      if (mode === "timers") assert.equal(device.timer, true);
    }
    assert.equal(page.rows.length, works.length * phases.length);
    for (const [j, row] of page.rows.entries()) {
      assert.equal(row.name, works[Math.floor(j / phases.length)]);
      assert.equal(row.phase, phases[(i + j) % phases.length]);
      assert.deepEqual(
        row.triplet.map((e) => e.id),
        page.ids,
      );
      for (const entry of row.triplet) checkEntry(entry, mode, variant, j);
      groups[row.name].push(Object.fromEntries(row.triplet.map((e) => [e.id, e])));
    }
  }
  return Object.fromEntries(metrics[mode].map((key) => [key, works.map((k) => summarize(k, groups[k], key))]));
}

function sessions(dir, header, gpu) {
  const versions = ["1.17.0", "1.18.0"];
  const times = [];
  const builds = versions.map((v, version) =>
    Array.from({ length: 6 }, (_, i) => {
      const record = json(join(dir, "path", `pair-${i + 1}-${v}.json`));
      verifyPath(record, v, "gpu");
      times[2 * i + (i % 2 === 0 ? version : 1 - version)] = Date.parse(record.measuredAt);
      assert.equal(record.browser, "Chromium " + header.chromium);
      assert.equal(record.machine.cpu, header.cpu);
      assert.equal(record.machine.platform, header.platform + "/" + header.arch);
      assert.equal(record.bun, header.bun);
      assert.equal(record.results.gpu, gpu);
      return record.results;
    }),
  );
  assert(
    times.every((at, i) => Number.isFinite(at) && (i === 0 || at > times[i - 1])),
    "Session pair order changed",
  );
  const keys = (scenario) => builds.map((runs) => stats(runs.flatMap((run) => run[scenario].total.samples)));
  const typical = (get) => builds.map((runs) => median(runs.map(get)));
  return {
    firstCompleted: new Date(times[0]).toISOString(),
    lastCompleted: new Date(times.at(-1)).toISOString(),
    quiet: keys("key, quiet page"),
    busy: keys("key, 6 streaming panes"),
    thread: typical((s) => s["panes 6"].threadBusyPercent),
    fps: typical((s) => s["panes 6"].fps),
    flood: typical((s) => s.flood.parsedMiBPerSecond),
    interrupt: typical((s) => s.flood.ctrlCToStoppedMs),
    skips: typical((s) => s.flood.skips),
    first: typical((s) => s.open.firstDrawn.median),
    next: typical((s) => s.open.nextDrawn.median),
  };
}

export function verifyWebgl(dir = webglArchive) {
  const [reference, first] = lines(join(dir, "public.jsonl"), 2);
  const bundle = json(join(dir, "bundle.json"));
  verifyBuilds(reference.meta, bundle);
  assert.equal(reference.variant, undefined);
  assert.equal(reference.mode, "public");
  assert.equal(reference.rounds, order.length);
  assert.equal(reference.warmups, 4);
  assert.equal(reference.bun, bundle.bun);
  assert.deepEqual(reference.phases, phases);
  assert.deepEqual(reference.inputs, control.inputs);
  assert.deepEqual(reference.tails, control.tails);
  const gpu = first.renders.v118.gpu;
  assert(typeof gpu === "string" && gpu.length > 0);
  const cases = {};
  for (const [variant, modes] of Object.entries(variants)) {
    const folder = variant === "original" ? dir : join(dir, variant);
    cases[variant] = {};
    for (const mode of modes) {
      const data = lines(join(folder, mode + ".jsonl"));
      for (const page of data.slice(1)) assert.equal(page.renders.v118.gpu, gpu);
      Object.assign(cases[variant], verifyWebglPass(data, mode, variant, reference));
    }
  }
  return {
    browser: reference.chromium,
    platform: reference.platform + "/" + reference.arch,
    cpu: reference.cpu,
    gpu,
    meta: reference.meta,
    bundle,
    cases,
    sessions: sessions(dir, reference, gpu),
  };
}

// These runs on one machine use the same npm builds. Neither their order
// of finish nor the size of any timing difference is a release condition.
export function verifyWebglArchive(dir = webglArchive) {
  const first = verifyWebgl(dir);
  const repeat = verifyWebgl(join(dir, "repeat"));
  for (const key of ["meta", "bundle", "browser", "cpu", "platform", "gpu"])
    assert.deepEqual(repeat[key], first[key], "Changed WebGL2 control: " + key);
  assert(first.sessions.lastCompleted < repeat.sessions.firstCompleted, "Overlapping WebGL2 sessions");
  return [first, repeat];
}

if (import.meta.main) {
  const arg = process.argv.slice(2).find((s) => s !== "--json");
  const report = verifyWebgl(arg);
  if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    const labels = {
      returned: "Return to caller",
      reply: "Cursor reply",
      submitted: "Time to render event",
      draw: "Renderer calls",
      gpuMs: "GPU timer",
      pixel: "Pixel readback",
    };
    console.log("Median / p95 for VT.js 1.17.0, VT.js 1.18.0 and xterm.js 6.0.0 + WebGL addon");
    for (const [metric, rows] of Object.entries(report.cases.original)) {
      const micros = ["returned", "draw", "gpuMs"].includes(metric);
      console.log(labels[metric], micros ? "(µs)" : "(ms)");
      const digits = micros ? 1 : 2;
      const nf = new Intl.NumberFormat("en", { minimumFractionDigits: digits, maximumFractionDigits: digits });
      console.table(
        rows.map(({ workload, measurements }) => ({
          workload,
          ...Object.fromEntries(
            measurements.map(({ median, p95 }, i) => {
              const show = (n) => nf.format(n * (micros ? 1000 : 1));
              return [ids[i], show(median) + " / " + show(p95)];
            }),
          ),
        })),
      );
    }
    console.log("Sessions for VT.js 1.17.0 and 1.18.0. Times in ms.");
    console.log(report.sessions);
  }
}
