// Reconstruct the timed work from source. Samples include losses and launch
// lateness. Rankings and elapsed time are never pass conditions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expectedVisibleHashes } from "../check-canvas-cells.mjs";
import { expectedRows, checkpoints } from "./proof.mjs";
import { packages as headless } from "../peers-node-fixtures.mjs";
import { banner, code, label, marker, number, packetSize, expectedReply, question, update } from "./fixtures.mjs";
import { engineFor, manifest, session, suites, viewport } from "./manifest.mjs";
import { plan } from "./pty.mjs";
import { controls, grid, profiles, profileFor, schedule, seeds, visible, workloadNames } from "./profiles.mjs";

const hashes = expectedVisibleHashes(false);
const positive = (n) => assert(Number.isFinite(n) && n > 0);
const finite = (n) => assert(Number.isFinite(n) && n >= 0);
const count = (n) => assert(Number.isSafeInteger(n) && n >= 0);
const digest = (s) => assert.match(s, /^[a-f0-9]{64}$/);
const checkBuilds = (assets) => {
  assert.deepEqual(Object.keys(assets), visible);
  for (const [id, { assets: files, engine }] of Object.entries(assets)) {
    const pkg = profiles[id].pkg;
    assert.equal(engine, headless[pkg === "wterm" ? "wcore" : pkg === "xterm" ? "headless" : pkg].wasmSha256);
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
function view(v, id, small = false) {
  assert.equal(v.backend, profiles[id].backend);
  assert.equal(v.cols, small ? 50 : grid.cols);
  assert.equal(v.rows, small ? 10 : grid.rows);
  assert(v.pixels[0] > 100 && v.pixels[0] <= viewport.width && v.pixels[1] > 40 && v.pixels[1] <= viewport.height);
  if (!small && ["vt", "addon"].includes(id)) assert(typeof v.gpu === "string" && v.gpu.length > 0);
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

export function verifyMarker(rgb, id) {
  assert.equal(markerWord(rgb), code(id), "Captured a different terminal update");
}

export function checkRendering(proof, study) {
  assert.deepEqual(proof.assets, study.info.assets);
  assert.deepEqual(Object.keys(proof.browsers).sort(), ["chromium", "firefox", "webkit"]);
  const expected = expectedRows();
  const outcomes = {};
  for (const [name, { version, results }] of Object.entries(proof.browsers)) {
    assert.equal(version, study.versions[name]);
    assert.deepEqual(
      results.map((r) => r.id),
      visible,
    );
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

function work(block, ask, smoke, inputs) {
  const groups = plan(block, smoke, ask);
  let bytes = 0,
    packets = 0,
    keys = 0;
  const background = [];
  const endings = {};
  for (const { name, entries } of groups) {
    for (const { key, id } of entries) {
      const body = inputs[name]
        ? inputs[name].bytes + 2
        : Buffer.byteLength(key === "!" ? banner : key === "m" ? update(id) : "\x1b[19;1H$ a " + number(id) + "\x1b[K");
      const n = body + marker(id).length + (ask ? question(id).length : 0);
      bytes += n;
      packets += Math.ceil(n / packetSize);
      if (key !== "m" && key !== "!") keys++;
    }
    if (name === "busy" || name === "neighbors") {
      for (let i = 0; (i * 1000) / 60 < entries.at(-1).offset + 310; i++) {
        const n = name === "busy" ? Buffer.byteLength(update(i) + "\x1b[20;75H") : Buffer.byteLength(update(i, 10)) + 1;
        background.push([name, i, n]);
        endings[name] = number(i);
        packets++;
      }
    }
  }
  return { groups, bytes, packets, keys, background, endings };
}

function path(row, task, ask) {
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
  for (const pane of panes) {
    view(pane, profileFor(row.arm), true);
    assert.equal(pane.first, endings.neighbors);
  }
  if (ask) {
    assert(!capture);
    positive(cost.elapsed);
    positive(cost.tasks);
    positive(cost.usedSize);
    count(cost.backingStorageSize);
    assert.equal(cost.messages, 156);
    assert.deepEqual(cost.panes, Array(6).fill("0155"));
    assert(cost.gaps.length > 0);
    cost.gaps.forEach(finite);
  } else {
    assert(!cost);
    positive(capture.frames);
    count(capture.invalid);
    const { left, right, y, w, h } = capture.region;
    assert(w > 0 && h > 0 && left >= 0 && right > left && right < w && y >= 0 && y < h);
    assert(samples[0].captured !== null);
    assert(capture.frames >= samples.filter((s) => s.captured !== null).length);
  }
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
        assert(packets[0][col] < from && packets.at(-1)[col] > to, "Load did not span the keys");
        assert(
          packets.some((row) => row[col] > from && row[col] < to),
          "No concurrent output",
        );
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
        positive(s.captured);
        assert(s.captured >= s.sent, "Captured marker predates output");
        verifyMarker(s.rgb, id);
      }
    }
  }
}

export function checkSeries(header, rows, controlsManifest) {
  const { suite, cycle, smoke } = header;
  assert(suites.includes(suite));
  assert.equal(header.seed, seeds[cycle]);
  assert(typeof header.browser === "string" && header.browser.length > 0);
  const design = schedule(header.seed);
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
    if (session(suite)) {
      if (i % controls.length === 0) task = work(block, suite === "program", smoke, controlsManifest.inputs);
      path(row, task, suite === "program");
    } else {
      direct(row, smoke);
      if (suite === "alternate") {
        assert.equal(row.primaryDepth, 0);
        for (const sample of row.samples) assert.equal(sample.history, 0);
      } else assert.equal(row.primaryDepth, undefined);
    }
  }
}

export function readStudy(dir, { smoke = false, only = suites } = {}) {
  const info = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  assert.equal(info.smoke, smoke);
  assert.deepEqual(info.controls, manifest());
  checkBuilds(info.assets);
  assert.equal(info.environment.bun, "1.5.0");
  if (info.latest) assert(Number.isFinite(Date.parse(info.latest)));
  const records = {};
  const versions = {};
  for (const suite of only) {
    records[suite] = [];
    const name = engineFor(suite);
    for (let cycle = 0; cycle < (smoke ? 1 : seeds.length); cycle++) {
      const lines = readFileSync(join(dir, suite + "-" + (cycle + 1) + ".jsonl"), "utf8")
        .trim()
        .split("\n");
      const [header, ...data] = lines.map(JSON.parse);
      assert.equal(header.suite, suite);
      assert.equal(header.cycle, cycle);
      assert.equal(header.smoke, smoke);
      versions[name] ??= header.browser;
      assert.equal(versions[name], header.browser);
      checkSeries(header, data, info.controls);
      records[suite].push(...data);
    }
  }
  return { info, records, versions };
}
