// Run from the repository root after bun install and playwright install chromium.
// bun scripts/bench-cadence.mjs [path-to-built-ghostty-vt-js-package ...]
// Build a checkout package first with bun --filter './packages/ghostty-vt-js' build.
// CADENCE_ROUNDS defaults to 6. CADENCE_TRACE=1 runs an instrumented diagnostic.
// CADENCE_NEXT=1 swaps the published stable peer for its same-WASM prerelease.
// CADENCE_BASE=1.17.0 selects the published control used for 1.18.0.
// CADENCE_PROBE_FIRST=1 registers the first in-frame poll before either writer.
// CADENCE_NATIVE=1 records queue and ABI stages separately on an isolated page.
// CADENCE_FAST_WASM=<file> selects the verified speed build for every participant.
// CADENCE_DELIVERY=callback or parsed requests a completion signal on bursts.
// The retained and paced workloads differ only by between-batch scrollback readback.
// The phase workload schedules writes in timer tasks and reports their actual arrival offsets.
import assert from "node:assert/strict";
import { orders, published } from "./benchmark-packages.mjs";
import { artifact, canvasPage, hash, speedHash } from "./benchmark-canvas.mjs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { observeModules } from "./canvas-instrumentation.mjs";

const scratch = mkdtempSync(join(tmpdir(), "vt-cadence-"));
const rounds = Number(process.env.CADENCE_ROUNDS ?? 6);
const native = process.env.CADENCE_NATIVE === "1";
const trace = native || process.env.CADENCE_TRACE === "1";
const speedBuild = process.env.CADENCE_FAST_WASM;
const probeFirst = process.env.CADENCE_PROBE_FIRST === "1";
const delivery = process.env.CADENCE_DELIVERY || "default";
assert(["default", "callback", "parsed"].includes(delivery));
if (delivery !== "default") assert(process.env.CADENCE_NEXT === "1" && !speedBuild && !trace && !probeFirst);
const print = (data) => console.log(JSON.stringify(data));

// Canvas backing-store reads can see a draw before the compositor presents it.
// Keep the polling order visible by comparing a read in rAF to a task posted from it.
async function measure({ id, coder, workload, trace, probeFirst, native, wasm, delivery }) {
  const { openCanvas, logBatch, burstCases, burstTail, visibleCells } = await import("./fixtures.js");
  const { term, seen } = await openCanvas({ id, coder });
  if (wasm && (window.modules.digests.length !== 1 || window.modules.digests[0] !== wasm))
    throw Error("Unexpected instantiated module");
  if (native && !window.crossOriginIsolated) throw Error("Native tracing needs an isolated page");
  const requestFrame = window.requestAnimationFrame.bind(window);
  const raf = () => new Promise((resolve) => requestFrame(resolve));
  const channel = new MessageChannel();
  let after;
  channel.port1.onmessage = () => after();
  function afterFrame() {
    return new Promise((resolve) => {
      after = resolve;
      channel.port2.postMessage(null);
    });
  }
  const encoder = new TextEncoder();
  const retained = [""];
  const blocks = [];
  const retainedDepths = [];
  const phases = [0, 4, 8, 12, 14, 15, 16, 17];
  const samples = [];
  let events;
  const record = (label, frameTime) => events?.push([label, performance.now(), frameTime]);
  const elapsed = (time, start) => +(time - start).toFixed(3);
  if (trace && !coder) {
    const drain = term.writeBuffer.drain.bind(term.writeBuffer);
    term.writeBuffer.drain = () => {
      record("drainStart");
      try {
        drain();
      } finally {
        record("drainEnd");
      }
    };
  }
  if (trace) {
    window.requestAnimationFrame = (callback) => {
      record("frameRequested");
      return requestFrame((timestamp) => {
        record("renderRaf", timestamp);
        callback(timestamp);
      });
    };
    const draw = term.renderer.render.bind(term.renderer);
    term.renderer.render = (...args) => {
      record("drawStart");
      try {
        return draw(...args);
      } finally {
        record("drawEnd");
      }
    };
  }
  const write = (input, callback) => term.write(encoder.encode(input), callback);
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function sample(chunks, red, label, phase) {
    const reference = phase === undefined ? null : await raf();
    if (phase !== undefined) await delay(phase);
    const profile = native && chunks.length > 2;
    events = (native ? profile : trace) ? [] : undefined;
    let reply, cursor, calls;
    const subscription = term.onData((data) => {
      if (data.startsWith("\x1b[") && /^\d+;\d+R$/.test(data.slice(2))) {
        if (reply !== undefined) throw Error("Duplicate cursor reply");
        reply = performance.now();
        cursor = data;
        record("reply");
        if (profile) calls = window.modules.stop();
      }
    });
    // Preserve the preceding stream and the original observer order. Register
    // the same completion signal for all builds, outside the timed interval.
    const signal = chunks.length > 2 ? delivery : "default";
    let notices = 0;
    let ordered = true;
    const parsed = signal === "parsed" ? term.onWriteParsed(() => notices++) : undefined;
    const callbacks =
      signal === "callback"
        ? chunks.map((_, i) => () => {
            if (notices++ !== i) ordered = false;
          })
        : undefined;
    // A synchronous writer can register its own frame ahead of the poll.
    const pending = probeFirst ? raf() : undefined;
    if (profile) window.modules.start(0);
    const start = performance.now();
    record("enqueue");
    if (callbacks) {
      for (let i = 0; i < chunks.length; i++) term.write(chunks[i], callbacks[i]);
    } else {
      for (const chunk of chunks) term.write(chunk);
    }
    record("returned");
    if (signal !== "default" && reply !== undefined) throw Error("Unexpected synchronous burst reply");
    let rafPixel, afterRafPixel, rafFrame, afterRafFrame;
    for (let frame = 1; rafPixel === undefined || afterRafPixel === undefined; frame++) {
      const timestamp = await (frame === 1 && pending ? pending : raf());
      record("poll", timestamp);
      if (rafPixel === undefined && seen(red)) {
        rafPixel = performance.now();
        rafFrame = frame;
      }
      if (afterRafPixel === undefined) {
        await afterFrame();
        record("pollAfter");
        if (seen(red)) {
          afterRafPixel = performance.now();
          afterRafFrame = frame;
        }
      }
      if (performance.now() - start > 5000) throw Error("Canvas marker timeout");
    }
    subscription.dispose();
    parsed?.dispose();
    if (callbacks && (!ordered || notices !== chunks.length)) throw Error("Missing or out-of-order completion");
    if (parsed && !notices) throw Error("No parsed-output event");
    if (reply === undefined) throw Error("Missing cursor reply");
    if (profile) {
      if (calls.input !== chunks.reduce((n, b) => n + b.byteLength, 0)) throw Error("Wrong native input length");
      calls.first = elapsed(calls.first, start);
      calls.native = +calls.native.toFixed(3);
    }
    if (cursor !== `\x1b[20;${label.length + 1}R`) throw Error("Unexpected cursor reply " + JSON.stringify(cursor));
    return {
      phase,
      arrivalMs: reference === null ? undefined : elapsed(start, reference),
      replyMs: elapsed(reply, start),
      notices: signal === "default" ? undefined : notices,
      rafPixelMs: elapsed(rafPixel, start),
      afterRafPixelMs: elapsed(afterRafPixel, start),
      rafFrame,
      afterRafFrame,
      calls,
      events: events?.map(([name, time, frameTime]) =>
        frameTime === undefined
          ? [name, elapsed(time, start)]
          : [name, elapsed(time, start), elapsed(frameTime, start)],
      ),
    };
  }
  try {
    await new Promise((resolve) => write("\x1b[?25l", resolve));
    await raf();
    await raf();
    for (let batch = 0; batch <= 32; batch++) {
      const { lines, red, label, chunk } = logBatch(batch);
      retained.push(...lines, label);
      if (retained.length > 4096) retained.splice(0, retained.length - 4096);
      const query = encoder.encode("\x1b[6n");
      if (batch) blocks.push(chunk);
      const phase = workload === "phase" ? phases[batch % phases.length] : undefined;
      const result = await sample([chunk, query], red, label, phase);
      if (batch) samples.push(result);
      if (workload === "retained") {
        const buf = term.buffer.active;
        retainedDepths.push(buf.length);
        // The row target is approximate. Validate every returned row, report the
        // actual depth and count shortfalls separately from content mismatches.
        if (!Number.isInteger(buf.length) || buf.length < 20 || buf.length > retained.length)
          throw Error("Unexpected retained depth: " + buf.length);
        for (let row = 0; row < buf.length; row++) {
          if (buf.getLine(row)?.translateToString(true) !== retained.at(row - buf.length))
            throw Error(`Retained row mismatch at batch ${batch}, row ${row}, depth ${buf.length}`);
        }
      }
    }
    // Keep the original plain burst behind each phase experiment. Three more
    // workloads follow the paced stream, all with the same marker and cursor query.
    const cases = burstCases(blocks, workload === "paced");
    const bursts = {};
    for (const [name, chunks] of Object.entries(cases)) {
      const rows = [];
      let screen;
      for (let batch = 0; batch <= 5; batch++) {
        const { red, label, tail } = burstTail(batch);
        const result = await sample([...chunks, tail], red, label);
        const current = visibleCells(term, label);
        if (batch && JSON.stringify(current) !== JSON.stringify(screen))
          throw Error("Burst content changed across iterations");
        screen = current;
        if (batch) rows.push(result);
      }
      bursts[name] = { samples: rows, screen, bytes: chunks.reduce((total, chunk) => total + chunk.length, 0) };
    }
    return { samples, bursts, retainedDepths, module: wasm ? window.modules.digests[0] : undefined };
  } finally {
    term.dispose();
    if (trace) window.requestAnimationFrame = requestFrame;
    channel.port1.close();
    channel.port2.close();
  }
}

async function main() {
  assert(Number.isSafeInteger(rounds) && rounds > 0);
  const next = process.env.CADENCE_NEXT === "1";
  if (native || speedBuild) assert(next, "Use the same-engine peer for native diagnostics");
  const base = process.env.CADENCE_BASE ?? "1.16.0";
  assert(["1.16.0", "1.17.0"].includes(base));
  const coder = await published(scratch, next ? "next" : "coder");
  const vt = await published(scratch, base === "1.17.0" ? "vt117" : "vt");
  const sets = [
    await artifact("coder", coder, "ghostty-web", next ? "0.4.0-next.66.gf027daf" : "0.4.0"),
    await artifact("vt", vt, "@gkoreli/ghostty-vt-js", base),
  ];
  for (const [i, dir] of process.argv.slice(2).entries())
    sets.push(await artifact("local" + (i + 1), resolve(dir), "@gkoreli/ghostty-vt-js"));
  if (next)
    for (const set of sets.slice(1)) assert.equal(hash(set.wasm), hash(sets[0].wasm), "Expected the same engine");
  if (speedBuild) {
    // The same release as the bundled binary. Verify the signed SHA256SUMS
    // entry before using a local alternate file for either package.
    const wasm = readFileSync(speedBuild);
    const digest = hash(wasm);
    assert.equal(digest, speedHash);
    for (const set of sets) {
      set.wasm = wasm;
      set.metadata.wasm = digest;
    }
  }
  for (const set of sets) print(set.metadata);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const expected = new Map();
  const device = await browser.newPage();
  const gpu = await device.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const debug = gl?.getExtension("WEBGL_debug_renderer_info");
    return debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : "unknown";
  });
  await device.close();
  print({
    chromium: browser.version(),
    os: process.platform,
    arch: process.arch,
    cpu: cpus()[0].model,
    gpu,
    bun: Bun.version,
    trace,
    probeFirst,
    native,
    speedBuild: !!speedBuild,
    delivery: delivery === "default" ? undefined : delivery,
    cols: 80,
    rows: 20,
    scrollback: 100,
    dpr: 1,
    font: "14px monospace",
  });
  try {
    for (const [round, order] of orders(sets, rounds).entries()) {
      for (const workload of ["retained", "paced", "phase"]) {
        for (const set of order) {
          const { page, errors } = await canvasPage(browser, [set], native);
          try {
            if (next) await page.evaluate(observeModules, native);
            const result = await page.evaluate(measure, {
              id: set.id,
              coder: set.coder,
              workload,
              trace,
              probeFirst,
              native,
              delivery,
              wasm: next ? set.metadata.wasm : undefined,
            });
            assert.deepEqual(errors, []);
            for (const [name, burst] of Object.entries(result.bursts)) {
              assert(burst.screen.every((line) => line.length === 80 && line.join("").trim().length));
              const digest = hash(JSON.stringify(burst.screen));
              if (expected.has(name)) assert.equal(digest, expected.get(name), `${set.id}: ${name} visible rows`);
              expected.set(name, digest);
              burst.screen = digest;
            }
            print({ id: set.id, round, workload, ...result });
          } finally {
            await page.close();
          }
        }
      }
    }
  } finally {
    await browser.close();
  }
}

try {
  await main();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
