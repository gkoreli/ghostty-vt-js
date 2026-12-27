// bun scripts/check-canvas-paired.mjs [measurements directory] [unpacked candidate] [--json]
// Rebuild the corpus and check invariants. Timings and winner counts are observations.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { artifact, hash, speedHash } from "./benchmark-canvas.mjs";
import { orders } from "./benchmark-packages.mjs";
import { burstCases, burstTail, logBatch } from "./canvas-workloads.mjs";
import { expectedCellHashes } from "./check-canvas-cells.mjs";
import { summarizeCadence } from "./summarize-cadence.mjs";

const ids = ["coder", "release", "candidate"];
const phases = Array.from({ length: 8 }, (_, i) => i / 8);
const jsonl = (path) => readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
const digest = (value) => assert.match(value, /^[0-9a-f]{64}$/);
function distribution(values) {
  assert(values.length && values.every(Number.isFinite));
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  return {
    min: sorted[0],
    median: (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2,
    p95: sorted[Math.ceil(0.95 * n) - 1],
    max: sorted.at(-1),
  };
}
function summarize(groups) {
  const rows = [];
  for (const [condition, pairs] of groups) {
    const [workload, kind] = condition.split("/");
    for (const id of ids) {
      const values = pairs.map((pair) => pair[id]);
      const row = { workload, kind, id, n: values.length, extraFrames: values.filter((v) => v.frames > 1).length };
      for (const key of ["arrival", "returned", "reply", "draw", "submit", "history", "pixel"]) {
        if (values[0][key] === undefined) continue;
        row[key] = distribution(values.map((v) => v[key]));
      }
      if (values[0].trace) {
        for (const key of ["native", "first", "allocations", "bytes", "queries", "captures", "capacity"])
          row[key] = distribution(values.map((x) => x.trace[key]));
        row.outsideNative = distribution(values.map((x) => x.reply - x.trace.native));
        for (const key of ["fillRect", "fillText", "selections", "cellReads"])
          row[key] = distribution(values.map((x) => x.trace.paint[key]));
      }
      if (id === "candidate") {
        row.paired = {};
        for (const peer of ["coder", "release"]) {
          const deltas = {};
          for (const key of ["returned", "reply", "draw", "submit", "pixel"]) {
            if (!row[key]) continue;
            const times = pairs.map((p) => +(p[id][key] - p[peer][key]).toFixed(3));
            deltas[key] = {
              ...distribution(times),
              faster: times.filter((d) => d < 0).length,
              ties: times.filter((d) => !d).length,
            };
          }
          row.paired[peer] = deltas;
        }
      }
      rows.push(row);
    }
  }
  return rows;
}

function verifyStorage([header, ...runs], artifacts, chromium, baseline) {
  assert.deepEqual(header, { artifact: artifacts[2], chromium, warmups: 4, rounds: 6 });
  assert.equal(runs.length, 12);
  const keys = Object.keys(baseline);
  const buffersPerPage = (header.warmups + 8) * 32 * keys.length;
  const rows = new Map();
  let seen = 0,
    reachable = 0;
  for (const [index, run] of runs.entries()) {
    const trace = index >= header.rounds;
    assert.equal(run.trace, trace);
    assert.deepEqual(run.ids, index % 2 ? ["fresh", "reuse"] : ["reuse", "fresh"]);
    if (trace) {
      assert.deepEqual(
        run.afterGc.map((x) => x.id),
        run.ids,
      );
      for (const gc of run.afterGc) {
        assert(Number.isSafeInteger(gc.buffers) && gc.buffers > 0 && gc.buffers <= buffersPerPage);
        if (gc.id === "fresh") assert.equal(gc.buffers, buffersPerPage);
        assert(Number.isSafeInteger(gc.reachable) && gc.reachable >= 0 && gc.reachable <= gc.buffers);
        assert(Number.isSafeInteger(gc.spare) && gc.spare >= 0 && gc.spare <= 2 * 1024 * 1024);
        seen += gc.buffers;
        reachable += gc.reachable;
      }
    }
    assert.equal(run.samples.length, 8 * keys.length);
    for (const [i, { workload, pair }] of run.samples.entries()) {
      assert.equal(workload, keys[Math.floor(i / 8)]);
      assert.equal(run.screens[workload], baseline[workload].screen);
      assert.deepEqual(
        pair.map((x) => x.id),
        run.ids,
      );
      const entry = rows.get(workload) ?? { measurements: [], reused: 0, spare: 0, bytes: 0, controlBytes: 0 };
      const { reuse, fresh: control } = Object.fromEntries(pair.map((r) => [r.id, r]));
      if (trace) {
        const bytes = baseline[workload].bytes;
        assert.equal(control.fresh, bytes);
        assert.equal(control.reused, 0);
        assert.equal(control.spare, 0);
        assert(Number.isSafeInteger(reuse.reused) && reuse.reused >= 0 && reuse.reused <= 32);
        assert(Number.isSafeInteger(reuse.fresh) && reuse.fresh >= 0 && reuse.fresh <= bytes);
        assert.equal(reuse.fresh === 0, reuse.reused === 32);
        assert(Number.isSafeInteger(reuse.spare) && reuse.spare >= 0 && reuse.spare <= 2 * 1024 * 1024);
        entry.reused += reuse.reused;
        entry.bytes += reuse.fresh;
        entry.controlBytes += bytes;
        entry.spare = Math.max(entry.spare, reuse.spare);
      } else {
        for (const r of pair) assert(r.reply >= r.returned && r.returned >= 0);
        entry.measurements.push({ reuse, fresh: control });
      }
      rows.set(workload, entry);
    }
  }
  const results = [];
  for (const [workload, { measurements, ...counts }] of rows) {
    const times = (key) => ({
      fresh: distribution(measurements.map((row) => row.fresh[key])),
      reuse: distribution(measurements.map((row) => row.reuse[key])),
      faster: measurements.filter((row) => row.reuse[key] < row.fresh[key]).length,
    });
    results.push({ workload, ...counts, returned: times("returned"), reply: times("reply") });
  }
  return { seen, reachable, results };
}

function verifyImages(pixels, artifacts, keys) {
  assert.deepEqual(pixels.artifacts, artifacts.slice(1));
  const scales = new Set();
  let total = 0;
  for (const { width, height, dpr, background, hashes } of pixels.comparisons) {
    assert([1, 1.25, 1.5, 2].includes(dpr) && ["#102030", "rgba(16,32,48,0.35)"].includes(background));
    scales.add(dpr + background);
    assert.deepEqual([width, height], [800 * dpr, 320 * dpr]);
    assert.deepEqual(Object.keys(hashes), [...keys, "mixed", "partial"]);
    for (const value of Object.values(hashes)) digest(value);
    assert.equal(new Set(Object.values(hashes)).size, 6);
    total += 6 * width * height;
  }
  assert.equal(scales.size, 8);
  assert.equal(pixels.comparisons.length, 8);
  return total;
}

// Derive the intervals for each individual burst before taking quantiles.
// The peer can reply while the producer is still on the stack.
export function replyStages(rows, synchronous, bytes) {
  const events = (row, key) => row.events.filter(([event]) => event === key);
  const first = (row, key) => events(row, key)[0][1];
  for (const row of rows) {
    const { calls, replyMs } = row;
    assert.equal(calls.input, bytes + burstTail(0).tail.length);
    assert.equal(calls.writes, 33);
    // The 33 non-overlapping calls have returned before the public reply.
    // Allow rounding of the three timestamps to the nearest microsecond.
    assert(calls.native >= 0 && calls.first >= 0 && calls.first + calls.native <= replyMs + 0.002);
    for (const count of [calls.allocations, calls.bytes, calls.queries, calls.captures])
      assert(Number.isSafeInteger(count) && count >= 0);
    assert(Number.isSafeInteger(calls.capacity) && calls.capacity > 0);
    assert.equal(row.events[0][0], "enqueue");
    let last = 0;
    for (const [, time] of row.events) {
      assert(Number.isFinite(time) && time >= last);
      last = time;
    }
    for (const key of ["enqueue", "returned", "reply"]) assert.equal(events(row, key).length, 1);
    assert(first(row, "reply") >= replyMs);
    const drains = events(row, "drainStart").length;
    assert.equal(events(row, "drainEnd").length, drains);
    assert.equal(drains === 0, synchronous);
    const returned = first(row, "returned");
    if (synchronous) assert(returned >= replyMs);
    else assert(returned <= first(row, "drainStart") && first(row, "drainStart") <= calls.first);
  }
  const stats = (read) => distribution(rows.map(read));
  return {
    returned: stats((row) => first(row, "returned")),
    ...(synchronous
      ? {}
      : {
          wait: stats((row) => first(row, "drainStart") - first(row, "returned")),
          yielded: rows.filter((row) => events(row, "drainStart").length > 1).length,
        }),
    firstNative: stats((row) => row.calls.first),
    native: stats((row) => row.calls.native),
    outsideNative: stats((row) => row.replyMs - row.calls.native),
    allocations: stats((row) => row.calls.allocations),
  };
}

export async function verifyCanvas(dir = "docs/benchmarks/1.18.0/canvas", candidate) {
  // Checking a tarball also rebuilds its browser entry with the pinned Bun.
  // Preserve the Node release driver's verification path and its digest check.
  if (candidate && !globalThis.Bun)
    return JSON.parse(execFileSync("bun", [import.meta.filename, dir, candidate, "--json"], { encoding: "utf8" }));
  const workloads = burstCases(Array.from({ length: 32 }, (_, i) => logBatch(i + 1).chunk));
  const keys = Object.keys(workloads);
  const read = (name) => jsonl(join(dir, name + ".jsonl"));
  const reference = jsonl(new URL("../docs/benchmarks/1.17.0/same-engine.jsonl", import.meta.url));
  const baseline = reference.find((r) => r.workload === "paced").bursts;
  const { artifacts, chromium, bun } = read("draw")[0];
  const signed = reference[0].wasm;
  assert.deepEqual(
    artifacts.map((a) => a.id),
    ids,
  );
  assert.deepEqual(artifacts[0], reference[0]);
  assert.deepEqual(artifacts[1], { ...reference[2], id: "release" });
  assert.equal(artifacts[2].package, artifacts[1].package);
  if (candidate) {
    const built = await artifact("candidate", resolve(candidate), artifacts[2].package);
    assert.deepEqual(built.metadata, artifacts[2], "Different Canvas build");
  }
  const report = { storage: verifyStorage(read("storage"), artifacts, chromium, baseline) };
  const variants = ["cadence", "probe-first"];
  if (artifacts[2].version !== "1.17.0" || existsSync(join(dir, "native.jsonl"))) variants.push("native");
  if (existsSync(join(dir, "fast.jsonl"))) variants.push("fast");
  for (const kind of ["callback", "parsed"]) if (existsSync(join(dir, kind + ".jsonl"))) variants.push(kind);
  for (const name of variants) {
    const records = read(name);
    const wasm = name === "fast" ? speedHash : signed;
    for (const [i, item] of artifacts.entries()) {
      digest(item.js);
      assert.equal(item.wasm, signed);
      assert.deepEqual({ ...item, wasm }, { ...records[i], id: item.id });
    }
    assert.equal(records[3].chromium, chromium);
    assert.equal(records[3].bun, bun);
    assert.equal(records[3].trace, name === "native");
    assert.equal(records[3].native ?? false, name === "native");
    assert.equal(records[3].speedBuild ?? false, name === "fast");
    const signal = name === "callback" || name === "parsed";
    assert.equal(records[3].delivery, signal ? name : undefined);
    assert.equal(records[3].probeFirst, name === "probe-first");
    assert.deepEqual([records[3].cols, records[3].rows, records[3].scrollback, records[3].dpr], [80, 20, 100, 1]);
    const samples = records.slice(4);
    const order = orders(
      records.slice(0, 3).map((r) => r.id),
      6,
    );
    assert.equal(samples.length, 54);
    for (const [round, row] of order.entries()) {
      for (const key of ["retained", "paced", "phase"]) {
        assert.deepEqual(
          samples.filter((s) => s.workload === key && s.round === round).map((s) => s.id),
          row,
        );
      }
    }
    for (const sample of samples) {
      if (artifacts[2].version !== "1.17.0" || records[3].native !== undefined) assert.equal(sample.module, wasm);
      assert.deepEqual(Object.keys(sample.bursts), sample.workload === "paced" ? keys : ["plain"]);
      for (const event of sample.samples) assert.equal(event.notices, undefined);
      for (const [key, burst] of Object.entries(sample.bursts)) {
        assert.equal(burst.screen, baseline[key].screen);
        assert.equal(burst.bytes, baseline[key].bytes);
        for (const { notices } of burst.samples) {
          if (!signal) assert.equal(notices, undefined);
          else if (name === "callback") assert.equal(notices, 33);
          else assert(Number.isSafeInteger(notices) && notices >= 1 && notices <= 33);
        }
      }
    }
    const summary = summarizeCadence(records);
    assert.equal(summary.length, 21);
    for (const row of summary) {
      if (name === "native" && row.workload.startsWith("burst ")) {
        const key = row.workload.slice(6);
        const bursts = samples.filter((s) => s.id === row.id).flatMap((s) => s.bursts[key]?.samples ?? []);
        assert.equal(bursts.length, row.n);
        row.stages = replyStages(bursts, row.id === records[0].id, baseline[key].bytes);
      }
      row.id = ids[records.slice(0, 3).findIndex((record) => record.id === row.id)];
      assert(row.id);
      assert.equal(row.n, row.workload === "burst plain" ? 90 : row.workload.startsWith("burst ") ? 30 : 192);
    }
    report[name] = summary;
  }
  const expectedOrders = orders(ids, 6);
  for (const mode of ["draw", "pixel", "trace", "match"]) {
    const [header, ...runs] = read(mode);
    const diagnostic = mode === "trace" || mode === "match";
    assert.equal(header.mode, diagnostic ? "trace" : mode);
    assert.equal(header.matched, mode === "match");
    assert.deepEqual(header.artifacts, artifacts);
    assert.equal(header.chromium, chromium);
    assert.equal(header.bun, bun);
    assert.deepEqual(
      [header.cols, header.rows, header.dpr, header.font, header.warmups],
      [80, 20, 1, "14px monospace", 4],
    );
    assert.deepEqual(header.scrollback, { coder: header.matched ? 773 : 100, release: 100, candidate: 100 });
    assert.deepEqual(header.phases, phases);
    assert.deepEqual(
      header.tails,
      Array.from({ length: 6 }, (_, i) => hash(burstTail(i).tail)),
    );
    for (const key of keys)
      assert.deepEqual(header.inputs[key], { bytes: baseline[key].bytes, hash: hash(Buffer.concat(workloads[key])) });
    assert.equal(header.rounds, 6);
    assert.equal(runs.length, 6);
    const groups = new Map();
    for (const [round, page] of runs.entries()) {
      assert.equal(page.round, round);
      assert.deepEqual(page.order, expectedOrders[round]);
      assert.deepEqual(
        page.digests,
        ids.map(() => signed),
      );
      assert(page.interval > 0);
      for (const key of keys) assert.equal(page.screens[key], baseline[key].screen);
      const seen = new Set();
      for (const { workload, callback, phase, triplet } of page.results) {
        assert(keys.includes(workload) && typeof callback === "boolean" && phases.includes(phase));
        const condition = workload + "/" + (callback ? "queued" : "default");
        const trial = condition + "/" + phase;
        assert(!seen.has(trial));
        seen.add(trial);
        assert.deepEqual(
          triplet.map((v) => v.id),
          page.order,
        );
        const pair = Object.fromEntries(triplet.map((v) => [v.id, v]));
        assert.equal(pair.candidate.history, pair.release.history);
        if (header.matched) assert.equal(pair.coder.history, pair.release.history);
        for (const s of triplet) {
          assert(Number.isInteger(s.history) && s.history >= (s.id === "coder" ? 0 : 100));
          assert(Number.isSafeInteger(s.frames) && s.frames >= 1 && Number.isSafeInteger(s.draws) && s.draws >= 1);
          assert.equal(s.painted.length, 2);
          assert(Number.isInteger(s.painted[0]) && s.painted[0] >= 0 && s.painted[0] < header.rows);
          assert.equal(s.painted[1], header.rows - 1, "The marker row was not repainted");
          assert(s.returned >= 0 && s.reply >= 0 && s.submit >= s.reply && s.draw >= 0);
          assert(s.id === "coder" && !callback ? s.reply <= s.returned : s.reply >= s.returned);
          assert.equal(s.pixel !== undefined, mode === "pixel");
          if (mode === "pixel") assert(s.pixel >= s.submit);
          assert.equal(!!s.trace, diagnostic);
          if (!diagnostic) continue;
          const t = s.trace;
          assert.equal(t.writes, 33);
          assert.equal(t.input, header.inputs[workload].bytes + burstTail(0).tail.length);
          assert(t.first >= 0 && t.native >= 0 && t.capacity > 0);
          for (const n of [
            t.bytes,
            t.allocations,
            t.queries,
            t.captures,
            t.cellReads ?? 0,
            t.selections ?? 0,
            ...Object.values(t.paint),
          ])
            assert(Number.isSafeInteger(n) && n >= 0);
        }
        if (diagnostic) {
          const { release, candidate } = pair;
          if (workload === "redraw") {
            // Never win by missing the first synchronized prefix. A display
            // tick during a queued burst can add its own native update.
            assert(candidate.trace.captures >= 512 && pair.coder.trace.captures >= 512);
            if (candidate.draws === 1) {
              assert.equal(candidate.trace.selections ?? 0, 0);
              assert.equal(candidate.trace.cellReads ?? 0, 0);
            }
          }
          assert.equal(candidate.trace.paint.fillText, release.trace.paint.fillText);
          if (candidate.draws === 1 && release.draws === 1) {
            // The scheduler may yield and resume before a single display
            // callback. Each drain can need a new window even in that case.
            assert(release.trace.allocations >= 32);
            assert(candidate.trace.allocations >= 1 && candidate.trace.allocations < release.trace.allocations);
            assert(candidate.trace.paint.fillRect < release.trace.paint.fillRect);
            assert(candidate.trace.paint.selections < release.trace.paint.selections);
            assert(candidate.trace.paint.cellReads < release.trace.paint.cellReads);
          }
        }
        if (!groups.has(condition)) groups.set(condition, []);
        groups.get(condition).push(pair);
      }
      assert.equal(seen.size, keys.length * 2 * phases.length);
    }
    report[mode] = summarize(groups);
  }
  const cells = JSON.parse(readFileSync(join(dir, "cells.json"), "utf8"));
  assert.equal(cells.chromium, chromium);
  assert.deepEqual(cells.artifacts, artifacts);
  const expected = expectedCellHashes();
  for (const id of ids) assert.deepEqual(cells.hashes[id], expected, id + " viewport contents");
  let total = 0;
  const browsers = {};
  for (const engine of ["chromium", "firefox", "webkit"]) {
    const path = join(dir, engine === "chromium" ? "bitmaps.json" : "bitmaps-" + engine + ".json");
    if (engine !== "chromium" && !existsSync(path)) continue;
    const pixels = JSON.parse(readFileSync(path, "utf8"));
    assert.match(pixels[engine], /^\d+(?:\.\d+)+$/);
    if (engine === "chromium") assert.equal(pixels[engine], chromium);
    browsers[engine] = pixels[engine];
    total += verifyImages(pixels, artifacts, keys);
  }
  const paired = {};
  for (const metric of ["returned", "reply", "draw", "submit", "pixel"]) {
    const candidates = report[metric === "pixel" ? "pixel" : "draw"].filter((row) => row.id === "candidate");
    const wins = (peer) => candidates.reduce((n, row) => n + row.paired[peer][metric].faster, 0);
    paired[metric] = {
      pairs: candidates.reduce((n, row) => n + row.n, 0),
      fasterThanPeer: wins("coder"),
      fasterThanRelease: wins("release"),
    };
  }
  return { artifacts, chromium, browsers, pixels: total, paired, ...report };
}

if (import.meta.main) {
  const args = process.argv.slice(2).filter((a) => a !== "--json");
  const report = await verifyCanvas(...args);
  if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    const fmt = (v) => [v.median, v.p95].map((n) => +n.toFixed(3)).join(" / ");
    console.table(
      report.draw.map(({ workload, kind, id, returned, reply, draw, submit }, i) => ({
        workload,
        kind,
        id,
        returned: fmt(returned),
        reply: fmt(reply),
        draw: fmt(draw),
        submit: fmt(submit),
        pixel: fmt(report.pixel[i].pixel),
      })),
    );
    console.table(report.paired);
    console.log(
      "Verified",
      report.pixels,
      "paired Canvas pixels and",
      report.draw.reduce((n, r) => n + r.n, 0),
      "samples per pass",
    );
  }
}
