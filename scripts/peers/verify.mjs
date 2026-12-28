// Reconstruct the timed work from source. Samples include losses and launch
// lateness. Rankings and elapsed time are never pass conditions.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { expectedVisibleHashes } from "../check-canvas-cells.mjs";
import { expectedRows, checkpoints } from "./proof.mjs";
import { dispatchPlan, variants } from "./dispatch.mjs";
import { inspectAfter, modes, screenPlan } from "./surface.mjs";
import { wtermRelease } from "./wterm.mjs";
import { packages as headless } from "../peers-node-fixtures.mjs";
import {
  banner,
  code,
  label,
  marker,
  number,
  packetSize,
  expectedReply,
  question,
  report,
  update,
} from "./fixtures.mjs";
import {
  comparisonArms,
  engineFor,
  manifest,
  programSuites,
  session,
  sessionSuites,
  suites,
  viewport,
} from "./manifest.mjs";
import { contextModes, paneModes, panePlan } from "./panes.mjs";
import { echoPlan, plan } from "./pty.mjs";
import { grid, profiles, profileFor, schedule, seeds, visible, workloadNames } from "./profiles.mjs";

const hashes = expectedVisibleHashes(false);
const positive = (n) => assert(Number.isFinite(n) && n > 0);
const finite = (n) => assert(Number.isFinite(n) && n >= 0);
const count = (n) => assert(Number.isSafeInteger(n) && n >= 0);
const digest = (s) => assert.match(s, /^[a-f0-9]{64}$/);
const checkBuilds = (assets, candidate, release) => {
  assert.deepEqual(Object.keys(assets), visible);
  for (const [id, { assets: files, engine }] of Object.entries(assets)) {
    const pkg = profiles[id].pkg;
    const expected =
      pkg === "vt118" && candidate
        ? candidate.wasm.sha256
        : pkg === "wterm"
          ? release.wasmSha256
          : headless[pkg === "xterm" ? "headless" : pkg].wasmSha256;
    assert.equal(engine, expected);
    const required = ["terminal.js"];
    if (pkg === "vt118") {
      required.push("ghostty-vt.wasm");
      assert.equal(files["ghostty-vt.wasm"].sha256, engine);
    }
    if (pkg === "wterm" || pkg === "xterm") required.push("terminal.css");
    assert.deepEqual(Object.keys(files).sort(), required.sort());
    for (const file of Object.values(files)) {
      digest(file.sha256);
      for (const k of ["raw", "gzip", "brotli"]) {
        count(file[k]);
        positive(file[k]);
      }
    }
  }
  assert.deepEqual(assets.wgpu, assets.wterm);
  assert.deepEqual(assets.xterm.assets["terminal.css"], assets.addon.assets["terminal.css"]);
  assert.deepEqual(assets.canvas.assets["ghostty-vt.wasm"], assets.vt.assets["ghostty-vt.wasm"]);
};
export function view(v, id, small = false, scale = 1) {
  assert.equal(v.backend, profiles[id].backend);
  assert.equal(v.cols, small ? 50 : grid.cols);
  assert.equal(v.rows, small ? 10 : grid.rows);
  assert(v.pixels[0] > 100 && v.pixels[0] <= viewport.width && v.pixels[1] > 40 && v.pixels[1] <= viewport.height);
  if (!small && ["vt", "addon", "offscreen"].includes(id)) assert(typeof v.gpu === "string" && v.gpu.length > 0);
  if (id === "offscreen") {
    const [width, height] = v.pixels.map((n) => Math.round(n * scale));
    count(width);
    count(height);
    assert.deepEqual(v.offscreen, {
      width,
      height,
      drawingBufferWidth: width,
      drawingBufferHeight: height,
      contextLost: false,
    });
  } else assert.equal(v.offscreen, undefined);
}

function direct(row, smoke) {
  const slots = smoke ? 2 : 8;
  assert.equal(row.samples.length, slots * workloadNames.length);
  assert.deepEqual(row.screens, hashes);
  positive(row.interval);
  for (const [i, s] of row.samples.entries()) {
    assert.equal(s.name, workloadNames[(row.block + Math.floor(i / slots)) % 4]);
    assert.equal(s.phase, (row.block + (i % slots)) % 8);
    [s.arrival, s.returned, s.reply].forEach(finite);
    count(s.history);
  }
}

function markerWord(rgb) {
  assert.match(rgb, /^[a-f0-9]{96}$/);
  const b = Buffer.from(rgb, "hex");
  let bits = 0;
  for (let i = 0; i < b.length; i += 3) {
    const green = b[i + 1] > Math.max(b[i], b[i + 2]) + 80;
    const magenta = b[i + 1] + 80 < Math.min(b[i], b[i + 2]);
    assert(green || magenta, "Indeterminate marker color");
    bits = (bits << 1) | Number(green);
  }
  return bits;
}

// Every update carries a ten-bit sequence number. Different runs can show
// exactly the same 16 RGB samples. Reuse a successful decode only when the
// entire stripe matches. Any change must pass the color tests again.
const validatedStripe = new Map();

export function verifyMarker(rgb, id) {
  const expected = code(id);
  if (typeof rgb === "string" && validatedStripe.get(expected) === rgb) return;
  assert.equal(markerWord(rgb), expected, "Captured a different terminal update");
  validatedStripe.set(expected, rgb);
}

function checkEnvironments(proof, study) {
  assert.deepEqual(proof.assets, study.info.assets);
  assert.deepEqual(Object.keys(proof.browsers).sort(), ["chromium", "firefox", "webkit"]);
  for (const [name, { version, results }] of Object.entries(proof.browsers)) {
    assert.equal(version, study.versions[name]);
    assert.deepEqual(
      results.map((r) => r.id),
      visible,
    );
  }
}

export function checkDispatch(proof, study) {
  checkEnvironments(proof, study);
  const order = dispatchPlan();
  const messages = order.flatMap((kind) => (kind.startsWith("afterKey") ? ["a", report] : [report]));
  const outcome = {};
  for (const [name, { results }] of Object.entries(proof.browsers)) {
    outcome[name] = {};
    for (const { id, view: actual, trustedKeys, observations, forwarded } of results) {
      view(actual, id);
      assert.deepEqual(
        observations.map((r) => r.kind),
        order,
      );
      assert.deepEqual(forwarded, messages);
      assert.equal(trustedKeys, messages.length - observations.length);
      assert(observations.every((r) => typeof r.inline === "boolean"));
      outcome[name][id] = Object.fromEntries(
        variants.map((kind) => {
          const group = observations.filter((r) => r.kind === kind);
          return [kind, { inline: group.filter((r) => r.inline).length, n: group.length }];
        }),
      );
    }
  }
  return outcome;
}

export function checkRendering(proof, study) {
  checkEnvironments(proof, study);
  const expected = expectedRows();
  const outcomes = {};
  for (const [name, { results }] of Object.entries(proof.browsers)) {
    outcomes[name] = {};
    for (const { id, checks, loaded, markers, model } of results) {
      const wasm = proof.assets[id].engine;
      assert.deepEqual(loaded, wasm ? [wasm] : [], "Unexpected engine in " + name + " " + id);
      for (const [kind, total] of Object.entries(checkpoints)) {
        assert.equal(checks[kind].count, total);
        assert.equal(checks[kind].sha256, expected[kind], "Unexpected " + kind + " rows in " + name + " " + id);
        count(checks[kind].currentAtCompletion);
        assert(checks[kind].currentAtCompletion <= total);
        digest(checks[kind].completionSha256);
        assert.equal(checks[kind].completionSha256 === expected[kind], checks[kind].currentAtCompletion === total);
      }
      assert.equal(checks.styled.bold, checkpoints.styled * grid.rows);
      assert.equal(checks.styled.colors, 8);
      assert.equal(markers.length, 6);
      assert.equal(model.length, 6);
      assert.equal(model[0], label(1));
      assert.equal(model[5], label(3));
      verifyMarker(markers[0], 1);
      verifyMarker(markers[5], 3);
      const [, during, release, late, wake] = markers.map((rgb) => (rgb === null ? null : markerWord(rgb)));
      if (during === code(2)) outcomes[name][id] = "changed during hold";
      else if (during !== code(1)) outcomes[name][id] = "unresolved";
      else if (release === code(2) && late === code(2)) outcomes[name][id] = "held and released";
      else if (late === code(2)) outcomes[name][id] = "delayed";
      else if (wake === code(2)) outcomes[name][id] = "seen after next write";
      else outcomes[name][id] = "release not observed";
    }
  }
  return outcomes;
}

// An independent copy can show what is on the surface at inspection.
// Never fill a missing screencast latency using that copy.
export function checkSurface(lines, study, smoke = false) {
  const [header, ...pages] = lines;
  assert.equal(header.version, study.versions.chromium);
  assert.deepEqual(header.assets, study.info.assets);
  assert.equal(header.inspectAfter, inspectAfter);
  assert.equal(header.smoke, smoke);
  assert.equal(header.seed, seeds[0]);
  const summary = {};
  const order = schedule(header.seed);
  let i = 0;
  for (const [block, arms] of order.entries()) {
    const groups = screenPlan(block, smoke);
    const { bytes, packets, keys } = work(groups, false, study.info.controls.inputs);
    const expected = groups
      .filter((g) => workloadNames.includes(g.name))
      .flatMap((g) => g.entries.map((e) => [e.id, g.name]));
    for (const arm of arms)
      for (const mode of modes(block)) {
        const row = pages[i++];
        assert.equal(row.arm, arm);
        assert.equal(row.block, block);
        assert.equal(row.mode, mode);
        assert.equal(row.bytes, bytes);
        assert.equal(row.packets, packets);
        assert.equal(row.trustedKeys, keys);
        count(row.peak);
        assert(row.peak <= 4 * 1024 * 1024);
        count(row.invalid);
        positive(row.frames);
        view(row.view, profileFor(arm));
        verifyMarker(row.calibration, 0);
        assert.equal(row.samples.length, expected.length);
        const seen = new Set();
        const total = ((summary[mode] ??= {})[arm] ??= { n: 0, early: 0, exact: 0, later: 0 });
        for (const [index, s] of row.samples.entries()) {
          const [serial, name] = expected[index];
          assert.equal(s.serial, serial);
          assert.equal(s.screen, hashes[name]);
          count(s.history);
          finite(s.at);
          if (index) {
            const before = row.samples[index - 1];
            assert(s.at > before.at + before.completed, "Overlapping inspections");
          } else assert.equal(s.at, 0);
          positive(s.sent);
          assert(s.requested >= inspectAfter && s.completed >= s.requested);
          count(s.position);
          assert(s.position >= 9 && s.position <= 511);
          seen.add(s.position);
          if (s.captured === null) assert.equal(s.rgb, null);
          else {
            assert(s.captured >= s.sent);
            verifyMarker(s.rgb, serial);
          }
          const early = s.captured !== null && s.captured < s.requested;
          const exact = s.surface !== null && markerWord(s.surface) === code(serial);
          total.n++;
          if (early) total.early++;
          if (exact) total.exact++;
          if (!early && exact) total.later++;
        }
        if (mode === "fixed") assert.deepEqual([...seen], [10]);
        else assert(seen.size >= Math.min(6, expected.length), "External motion missing");
      }
    if (smoke) break;
  }
  assert.equal(pages.length, i);
  return summary;
}

function work(groups, ask, inputs, streams) {
  let bytes = 0,
    packets = 0,
    keys = 0;
  const background = [];
  const responseBytes = [];
  const endings = {};
  for (const { name, entries } of groups) {
    for (const { key, id } of entries) {
      const body = inputs[name]
        ? inputs[name].bytes + 2
        : Buffer.byteLength(key === "!" ? banner : key === "m" ? update(id) : "\x1b[19;1H$ a " + number(id) + "\x1b[K");
      const n = body + marker(id).length + (ask ? question(id).length : 0);
      responseBytes[id] = n;
      bytes += n;
      packets += Math.ceil(n / packetSize);
      if (key !== "m" && key !== "!") keys++;
    }
    if (name === "neighbors" && streams) {
      for (const [i, bytes] of streams.lengths.entries()) background.push([name, i, bytes]);
      packets += streams.lengths.length;
      endings.neighbors = streams.last;
    } else if (name === "busy" || name === "neighbors") {
      for (let i = 0; (i * 1000) / 60 < entries.at(-1).offset + 310; i++) {
        const n = name === "busy" ? Buffer.byteLength(update(i) + "\x1b[20;75H") : Buffer.byteLength(update(i, 10)) + 1;
        background.push([name, i, n]);
        endings[name] = number(i);
        packets++;
      }
    }
  }
  return { groups, bytes, packets, keys, background, endings, responseBytes };
}

function checkRegion({ left, right, y, w, h }) {
  assert(w > 0 && h > 0 && left >= 0 && right > left && right < w && y >= 0 && y < h);
}

// The common CPU load uses the same sequence of packet lengths on both visits.
const streamLengths = Array.from({ length: 120 }, (_, i) => Buffer.byteLength(update(36 + i, 10)) + 1);
export function checkDelivery({ delivery, elapsed }) {
  const { start, receipts } = delivery;
  positive(start);
  positive(elapsed);
  assert.equal(receipts.length, streamLengths.length);
  for (const [i, [length, began, returned, multi]] of receipts.entries()) {
    assert.equal(multi, 1);
    assert.equal(length, streamLengths[i]);
    finite(began);
    finite(returned);
    assert(began >= (receipts[i - 1]?.[2] ?? 0) && returned >= began);
  }
  return {
    delivered: receipts.filter(([, began, returned]) => began >= start && returned <= start + elapsed).length,
    remaining: start + elapsed - receipts.at(-1)[2],
  };
}

export function checkClock(cost) {
  positive(cost.elapsed);
  positive(cost.tasks);
  if (cost.delivery !== undefined) checkDelivery(cost);
  if (cost.counters !== undefined) {
    const { thread, process, scripts, layouts, restyles } = cost.counters;
    if (thread !== null) positive(thread);
    if (process !== null) positive(process);
    finite(scripts);
    count(layouts);
    count(restyles);
  }
}

function path(row, task, suite, neighbors = Array(6).fill(profileFor(row.arm))) {
  const ask = programSuites.includes(suite);
  const { groups, bytes, packets, keys, background, endings } = task;
  const { samples, checks, transport, panes, capture, cost } = row;
  assert.equal(
    samples.length,
    groups.reduce((n, g) => n + g.entries.length, 0),
  );
  assert.equal(samples[0].at, 0);
  assert.equal(transport.bytes, bytes);
  assert.equal(transport.trustedKeys, keys);
  assert.equal(transport.verifiedResponses, ask ? samples.length : 0);
  assert.equal(transport.packets, packets);
  count(transport.peak);
  assert(transport.peak <= 4 * 1024 * 1024);
  assert.deepEqual(
    transport.background.map(([name, i, at, len, began, returned], j) => {
      positive(at);
      positive(began);
      assert(returned >= began);
      if (j) {
        assert(transport.background[j - 1][2] <= at);
        assert(transport.background[j - 1][4] <= began);
      }
      return [name, i, len];
    }),
    background,
  );
  assert.equal(checks.length, groups.length);
  assert.equal(panes.length, 6);
  for (const [i, pane] of panes.entries()) {
    view(pane, neighbors[i], true);
    assert.equal(pane.first, Array.isArray(endings.neighbors) ? endings.neighbors[i] : endings.neighbors);
  }
  if (ask) assert(!capture);
  if (suite === "program") {
    checkClock(cost);
    positive(cost.usedSize);
    count(cost.backingStorageSize);
    assert.equal(cost.messages, 156);
    assert.deepEqual(cost.panes, Array(6).fill("0155"));
    assert(cost.gaps.length > 0);
    cost.gaps.forEach(finite);
  } else assert(!cost);
  if (suite === "unrecorded") assert(!capture);
  else if (!ask) {
    positive(capture.frames);
    count(capture.invalid);
    checkRegion(capture.region);
    assert(samples[0].captured !== null);
    assert(capture.frames >= samples.filter((s) => s.captured !== null).length);
  }
  const missed = [];
  for (const [i, { name, entries }] of groups.entries()) {
    assert.deepEqual(checks[i].view, row.view);
    assert.equal(checks[i].screen, hashes[name]);
    count(checks[i].history);
    if (name === "busy") assert.equal(checks[i].first, endings.busy);
    const first = samples[entries[0].id];
    if (name === "busy" || name === "neighbors") {
      const packets = transport.background.filter((r) => r[0] === name);
      const last = samples[entries.at(-1).id];
      // Compare timestamps on the same clock: browser delivery against
      // keydown and controller sends against play requests.
      for (const [col, from, to] of [
        [4, first.keyAt, last.keyAt],
        [2, first.at, last.at],
      ]) {
        if (
          packets[0][col] >= from ||
          packets.at(-1)[col] <= to ||
          !packets.some((row) => row[col] > from && row[col] < to)
        ) {
          missed.push(name);
          break;
        }
      }
    }
    const origin = first.at - first.late - entries[0].offset;
    for (const { id, offset, key } of entries) {
      const s = samples[id];
      [s.at, s.start, s.output, s.sent].forEach(finite);
      assert(s.start <= s.output && s.output <= s.sent);
      assert(id === 0 || s.at >= samples[id - 1].at);
      assert(Number.isFinite(s.late) && Math.abs(s.at - s.late - offset - origin) < 0.004, "Changed offered schedule");
      if (key === "m" || key === "!") {
        assert.equal(s.dispatch, null);
        assert.equal(s.keyAt, null);
      } else {
        finite(s.dispatch);
        positive(s.keyAt);
      }
      if (ask) {
        assert.equal(s.answer, expectedReply(id));
        assert(s.sent <= s.reply && s.reply <= s.ack && Number.isFinite(s.ack));
        assert.equal(s.captured, undefined);
      } else if (s.captured === null) {
        assert.equal(s.rgb, null);
      } else {
        assert(capture);
        positive(s.captured);
        assert(s.captured >= s.sent, "Captured marker predates output");
        verifyMarker(s.rgb, id);
      }
    }
  }
  if (!ask) assert.deepEqual(missed, [], "Load did not span the keys");
  assert.deepEqual(row.unmatched ?? [], missed, "Unreported or incorrect load mismatch");
}

function checkArrivals(row, task) {
  const { arrivals } = row.observation;
  assert.equal(arrivals.length, task.responseBytes.length);
  for (const [id, [bytes, at]] of arrivals.entries()) {
    assert.equal(bytes, task.responseBytes[id]);
    assert(Number.isFinite(at) && at >= (row.samples[id].keyAt ?? 0) && at >= (arrivals[id - 1]?.[1] ?? 0));
  }
}

/** Verify the short program using the same input, PTY, load and acknowledgement rules as the main run. */
export function checkProgramPanes(row, smoke) {
  const suite = programSuites.find((name) => engineFor(name) === row.mode);
  assert(suite);
  view(row.view, profileFor(row.arm));
  const task = work(panePlan(row.block, smoke), true, {});
  path(row, task, suite);
  checkArrivals(row, task);
  return task.groups;
}

/** A short captured trial uses the same PTY and images as the main session comparison. */
export function checkCapturedPanes(row, smoke, streams, neighbors) {
  view(row.view, profileFor(row.arm));
  const task = work(panePlan(row.block, smoke), false, {}, streams);
  path(row, task, "capture", neighbors);
  if (streams || neighbors) checkArrivals(row, task);
  // The short status on each key fits one WebSocket message. Use the same independent
  // byte accounting as the full study without building the large foreground corpora.
  return task.groups.at(-1).entries.map(({ id }) => ({ id, bytes: task.responseBytes[id] }));
}

export function checkPaneRuns(lines, study, smoke = false, contexts = false) {
  const [header, ...pages] = lines;
  assert.deepEqual(header, {
    asset: study.info.assets.vt,
    version: study.versions.chromium,
    seeds,
    smoke,
    ...(contexts ? { contexts } : {}),
  });
  const design = seeds.flatMap((seed) => schedule(seed, contexts ? contextModes : paneModes));
  const result = {};
  const pixels = new Map();
  let i = 0;
  for (const [block, order] of design.entries()) {
    const groups = panePlan(block, smoke);
    const task = work(groups, false, study.info.controls.inputs);
    for (const mode of order) {
      const row = pages[i++];
      assert.equal(row.block, block);
      assert.equal(row.arm, "vt");
      const [front, neighbors, endpoint] = mode.split("/");
      const recorded = endpoint === "capture";
      view(row.view, front === "canvas" ? "canvas" : "vt");
      const gpuCount =
        neighbors === "canvas" ? 0 : neighbors === "auto" || neighbors === "rgba" ? 6 : Number(neighbors);
      const renderers = Array.from({ length: 6 }, (_, i) => (i < gpuCount ? "vt" : "canvas"));
      path(row, task, recorded ? "capture" : "unrecorded", renderers);
      const observer = row.observation;
      assert.equal(observer.mode, mode);
      if (contexts) {
        assert.equal(row.view.alpha, front === "rgba");
        for (const [i, pane] of row.panes.entries())
          assert.equal(pane.alpha, i < gpuCount ? neighbors === "rgba" : undefined);
        const { width, height, sha256 } = observer.pixels;
        assert.deepEqual({ width, height }, viewport);
        digest(sha256);
        if (gpuCount === 6) {
          if (!pixels.has(block)) pixels.set(block, new Set());
          pixels.get(block).add(sha256);
        }
      }
      assert.equal(observer.arrivals.length, row.samples.length);
      const seen = new Map();
      let last = -1;
      for (const [key, at] of observer.events) {
        assert.match(key, /^DONE-\d{4}$/);
        const id = Number(key.slice(5));
        assert(id < row.samples.length && id > last);
        last = id;
        positive(at);
        assert(at >= observer.arrivals[id][0]);
        seen.set(id, at);
      }
      assert.equal(last, row.samples.length - 1, "No final render event for the last status");
      const totals = (result[mode] ??= {});
      for (const { name, entries } of groups) {
        if (name === "open" || name === "warm") continue;
        const d = (totals[name] ??= { keys: [], render: [], after: [], captured: [] });
        for (const { id } of entries) {
          const s = row.samples[id],
            [start, end] = observer.arrivals[id];
          assert(start >= s.keyAt && end >= start);
          d.keys.push(start - s.keyAt);
          d.render.push(seen.has(id) ? seen.get(id) - s.keyAt : null);
          d.after.push(seen.has(id) ? seen.get(id) - start : null);
          if (recorded) d.captured.push(s.captured);
        }
      }
    }
    if (smoke) break;
  }
  assert.equal(i, pages.length);
  if (contexts)
    return { modes: result, compared: pixels.size, identical: [...pixels.values()].filter((s) => s.size === 1).length };
  return result;
}

export function verifyEcho(row, smoke) {
  const groups = echoPlan(row.block, smoke);
  const { samples, images } = row;
  const n = groups.reduce((sum, g) => sum + g.entries.length, 0);
  assert.equal(samples.length, n);
  assert.equal(samples[0].at, 0);
  assert.deepEqual(row.transport, { trustedKeys: n, echoedSpaces: n, bytes: n });
  assert.deepEqual(row.cursor, [n, 19]);
  verifyMarker(row.calibration, 0);
  checkRegion(row.region);
  count(row.invalid);
  count(row.frames);
  assert(row.frames >= images.length + 2);
  const readStripe = ({ green, cells }) => {
    count(green);
    assert(green <= n);
    assert.match(cells, /^[0-9a-f]+$/);
    assert.equal(cells.length, (n + 1) * 6);
    const stripe = Buffer.from(cells, "hex");
    for (let x = 0; x <= n; x++) {
      const k = x * 3;
      const lit = stripe[k + 1] > Math.max(stripe[k], stripe[k + 2]) + 80;
      assert(stripe[k + 1] + 80 >= Math.min(stripe[k], stripe[k + 2]), "Calibration is still visible");
      assert.equal(lit, x < green, "Incorrect cell in the captured echo");
    }
  };
  readStripe({ green: 0, cells: row.baseline });
  for (const [i, image] of images.entries()) {
    positive(image.at);
    if (i) assert(image.at >= images[i - 1].at);
    readStripe(image);
  }
  let index = 0;
  for (const { entries } of groups) {
    const base = samples[index].at - samples[index].late - entries[0].offset;
    for (const { offset } of entries) {
      const sample = samples[index];
      [sample.at, sample.start, sample.sent, sample.dispatch].forEach(finite);
      assert(index === 0 || sample.at > samples[index - 1].at);
      assert(sample.sent >= sample.start);
      assert(Math.abs(sample.at - sample.late - offset - base) < 0.004);
      const match = images.find((f) => f.green > index);
      if (match) {
        positive(sample.captured);
        assert(Math.abs(match.at - sample.at - sample.captured) < 0.002);
        assert(sample.captured >= sample.sent);
      } else assert.equal(sample.captured, null);
      index++;
    }
  }
}

export function checkSeries(header, rows, controlsManifest) {
  const { suite, cycle, smoke } = header;
  const includeOffscreen = controlsManifest.includeOffscreen === true;
  assert(suites.includes(suite));
  assert.equal(header.includeOffscreen, includeOffscreen ? true : undefined);
  assert(!includeOffscreen || (controlsManifest.candidate && session(suite)));
  assert.equal(header.seed, seeds[cycle]);
  assert(typeof header.browser === "string" && header.browser.length > 0);
  const controls = comparisonArms(controlsManifest);
  const design = schedule(header.seed, controls);
  assert.equal(rows.length, controls.length * (smoke ? 1 : controls.length));
  let t = Date.parse(header.started);
  let task;
  for (const [i, row] of rows.entries()) {
    const index = Math.floor(i / controls.length);
    const block = cycle * controls.length + index;
    assert.equal(row.arm, design[index][i % controls.length]);
    assert.equal(row.block, block);
    const start = Date.parse(row.start);
    assert(start >= t);
    t = start;
    view(row.view, profileFor(row.arm));
    if (suite === "echo") verifyEcho(row, smoke);
    else if (session(suite)) {
      if (i % controls.length === 0) {
        const ask = suite !== "capture";
        task = work(plan(block, smoke, ask), ask, controlsManifest.inputs);
      }
      path(row, task, suite);
    } else {
      direct(row, smoke);
      if (suite === "alternate") {
        assert.equal(row.primaryDepth, 0);
        for (const sample of row.samples) assert.equal(sample.history, 0);
      } else assert.equal(row.primaryDepth, undefined);
    }
  }
}

// Read complete recordings directly from bytes. JSONL.parse can return a
// valid prefix after malformed input. A partial recording must never pass.
export function parseRecords(bytes) {
  if (typeof Bun === "undefined") return bytes.toString("utf8").trim().split("\n").map(JSON.parse);
  const { values, done, error } = Bun.JSONL.parseChunk(bytes);
  if (error) throw error;
  if (!done) throw new SyntaxError("Incomplete benchmark recording");
  return values;
}

// Single-member gzip files give the output size modulo 2^32 in the last
// four bytes (RFC 1952, section 2.3.1). Leave one byte free at the end so
// zlib needn't allocate again to discover that the output fits. Use this
// solely as a bounded allocation hint: zlib still verifies the whole input.
function recordingBytes(path) {
  if (existsSync(path)) {
    assert(!existsSync(path + ".gz"), "Ambiguous benchmark recording");
    return readFileSync(path);
  }
  const data = readFileSync(path + ".gz");
  const size = data.length < 18 ? 0 : data.readUInt32LE(data.length - 4);
  const limit = Math.min(64 * 1024 * 1024, 32 * data.length);
  const options = size >= 16 * 1024 && size < limit ? { chunkSize: size + 1 } : undefined;
  return gunzipSync(data, options);
}

// Tests and the main sessions need random access to the observations.
export function readRecords(path) {
  return parseRecords(recordingBytes(path));
}

// A diagnostic can have hundreds of pages of pixel and packet traces.
// Parse one complete line at a time, retaining just its checked metrics.
// A fixed byte split could bisect a UTF-8 character or a valid number.
export function* recordingRows(path) {
  const bytes = recordingBytes(path);
  for (let start = 0; start < bytes.length;) {
    const lf = bytes.indexOf(10, start);
    const end = lf < 0 ? bytes.length : lf + 1;
    yield* parseRecords(bytes.subarray(start, end));
    start = end;
  }
}

export function cyclePath(dir, suite, cycle) {
  return join(dir, suite + "-" + (cycle + 1) + ".jsonl");
}

function readCycle(dir, suite, cycle, info, versions) {
  const [header, ...data] = readRecords(cyclePath(dir, suite, cycle));
  assert.equal(header.suite, suite);
  assert.equal(header.cycle, cycle);
  assert.equal(header.smoke, info.smoke);
  const name = engineFor(suite);
  versions[name] ??= header.browser;
  assert.equal(versions[name], header.browser);
  checkSeries(header, data, info.controls);
  return data;
}

// Validate each existing cycle before launching any browser. A partial or corrupt
// file needs inspection. Never append to it or silently replace it with new data.
export function planCycles(dir, selected, info) {
  const reused = [],
    pending = [],
    versions = {};
  for (const suite of selected) {
    for (let cycle = 0; cycle < (info.smoke ? 1 : seeds.length); cycle++) {
      const file = cyclePath(dir, suite, cycle);
      if (existsSync(file) || existsSync(file + ".gz")) {
        readCycle(dir, suite, cycle, info, versions);
        reused.push({ suite, cycle });
      } else pending.push({ suite, cycle });
    }
  }
  return { reused, pending, versions };
}

export function readStudy(dir, { smoke = false, only, candidate, includeOffscreen, peer } = {}) {
  const info = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const recordedOffscreen = info.controls.includeOffscreen === true;
  if (includeOffscreen !== undefined)
    assert.equal(recordedOffscreen, includeOffscreen, "Unexpected offscreen study mode");
  const selected = only ?? (recordedOffscreen ? sessionSuites : suites);
  assert(!recordedOffscreen || selected.every(session), "Offscreen studies only record PTY sessions");
  assert.equal(info.smoke, smoke);
  const wtermVersion = info.controls.packages.wterm.version;
  assert.deepEqual(info.controls, manifest(candidate, { includeOffscreen: recordedOffscreen, wtermVersion, peer }));
  checkBuilds(info.assets, candidate, wtermRelease(wtermVersion));
  assert.equal(info.environment.bun, "1.5.0");
  if (info.latest) assert(Number.isFinite(Date.parse(info.latest)));
  const records = {};
  const versions = {};
  for (const suite of selected) {
    records[suite] = [];
    for (let cycle = 0; cycle < (smoke ? 1 : seeds.length); cycle++) {
      records[suite].push(...readCycle(dir, suite, cycle, info, versions));
    }
  }
  return { info, records, versions };
}
