// bun scripts/bench-canvas-paired.mjs <path to the unpacked candidate> > paired.jsonl
// CANVAS_MODE=draw (default), pixel or trace. CANVAS_MATCH=1 gives the peer
// the same native line limit. The normal comparison requests 100 rows from both.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { artifact, canvasPage, hash } from "./benchmark-canvas.mjs";
import { orders, published } from "./benchmark-packages.mjs";
import { observeModules } from "./canvas-instrumentation.mjs";
import { logBatch, burstCases, burstTail } from "./canvas-workloads.mjs";

async function compare({ sets, mode, round, matched, phases, warmups }) {
  const { openCanvas, burstCases, burstTail, visibleCells, logBatch } = await import("./fixtures.js");
  if (!window.crossOriginIsolated || document.hidden || window.devicePixelRatio !== 1)
    throw Error("Expected an isolated, visible page at DPR 1");
  const channel = new MessageChannel();
  const task = () =>
    new Promise((resolve) => {
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(null);
    });
  const raf = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const ms = (value) => +value.toFixed(3);
  const cases = burstCases(Array.from({ length: 32 }, (_, i) => logBatch(i + 1).chunk));
  const terminals = [];
  const results = [];
  const screens = {};
  async function mount(set, index) {
    const scrollback = matched && set.coder ? 773 : 100;
    const { term, seen } = await openCanvas({ ...set, scrollback });
    if (window.modules.digests.length !== index + 1 || window.modules.digests[index] !== set.wasm)
      throw Error("Unexpected compiled engine for " + set.id);
    terminals.push(term);
    const rect = document.getElementById(set.id).getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > window.innerHeight) throw Error("Clipped terminal");
    let active;
    if (mode === "trace") {
      const ctx = document.getElementById(set.id).querySelector("canvas").getContext("2d");
      for (const method of ["fillRect", "fillText"]) {
        const paint = ctx[method].bind(ctx);
        ctx[method] = (...args) => {
          if (active?.paint) active.paint[method]++;
          return paint(...args);
        };
      }
    }
    const render = term.renderer.render.bind(term.renderer);
    term.renderer.render = (...args) => {
      if (!active || active.drawEnd !== undefined) return render(...args);
      const afterReply = active.reply !== undefined;
      if (afterReply && mode === "trace") {
        active.paint = { fillRect: 0, fillText: 0 };
        window.modules.start(index);
      }
      const start = performance.now();
      const result = render(...args);
      const end = performance.now();
      if (afterReply && mode === "trace") {
        const { selections = 0, cellReads = 0 } = window.modules.stop();
        active.counters.paint = { ...active.paint, selections, cellReads };
        active.paint = undefined;
      }
      active.drawTime += end - start;
      active.draws++;
      if (afterReply) {
        // Both pinned renderers report the inclusive range of rows painted.
        // A no-op render after a reply cannot count as painting its marker.
        if (!result || result.end !== 19 || !Number.isInteger(result.start) || result.start < 0 || result.start > 19)
          throw Error("No marker row in the first paint after the reply for " + set.id);
        active.painted = [result.start, result.end];
        active.drawEnd = end;
      }
      return result;
    };
    term.onData((data) => {
      if (!active || active.reply !== undefined) throw Error("Unexpected reply " + JSON.stringify(data));
      active.reply = performance.now();
      active.answer = data;
      active.counters = window.modules.stop();
    });
    await new Promise((resolve) => term.write("\x1b[?25l", resolve));
    return async function sample(input, offset) {
      const { chunks, tail, red, label, callback, workload } = input;
      const all = [...chunks, tail];
      let completed = 0;
      const callbacks = callback
        ? all.map((_, i) => () => {
            if (completed++ !== i) throw Error("Callback order");
          })
        : [];
      const reference = await raf();
      // An independent timer task drives both producers at the same target
      // phase. Timer delivery can slip. Keep actual arrival in every sample.
      await delay(Math.max(0, reference + offset - performance.now()));
      const state = (active = { draws: 0, drawTime: 0 });
      // Subscribe before either implementation can register a renderer.
      // The observer reads no pixels in this animation frame callback.
      let frame = raf();
      window.modules.start(index);
      const start = performance.now();
      if (callback) {
        for (let i = 0; i < all.length; i++) term.write(all[i], callbacks[i]);
      } else {
        for (const chunk of all) term.write(chunk);
      }
      const returned = performance.now();
      if ((state.reply !== undefined) !== (set.coder && !callback))
        throw Error("Unexpected synchronous write behavior");
      let frames = 0,
        pixel;
      while (true) {
        await frame;
        frames++;
        await task();
        if (state.drawEnd !== undefined) {
          if (mode !== "pixel") break;
          if (seen(red)) {
            pixel = performance.now();
            break;
          }
        }
        if (performance.now() - start > 5000) throw Error("No completed Canvas frame for " + set.id);
        frame = raf();
      }
      active = undefined;
      if (state.answer !== "\x1b[20;" + (label.length + 1) + "R") throw Error("Wrong cursor " + state.answer);
      if (completed !== callbacks.length) throw Error("Lost completion");
      // Outside the clock, compare every cell, including wide spacers.
      const cells = JSON.stringify(visibleCells(term, label));
      screens[workload] ??= cells;
      if (screens[workload] !== cells) throw Error(set.id + " changed " + workload + " content");
      const { active: buffer } = term.buffer;
      const history = buffer.length - 20;
      if (
        workload === "styled" &&
        !buffer
          .getLine(buffer.length - 2)
          .getCell(0)
          .isBold()
      )
        throw Error("Lost bold SGR");
      if (!Number.isInteger(history) || history < 0 || ((matched || !set.coder) && history < 100))
        throw Error("Insufficient history");
      const trace = state.counters;
      if (trace) {
        if (trace.input !== all.reduce((n, b) => n + b.length, 0)) throw Error("Native byte count changed");
        trace.native = ms(trace.native);
        trace.first = ms(trace.first - start);
      }
      return {
        id: set.id,
        arrival: ms(start - reference),
        returned: ms(returned - start),
        reply: ms(state.reply - start),
        submit: ms(state.drawEnd - start),
        draw: ms(state.drawTime),
        draws: state.draws,
        painted: state.painted,
        frames,
        history,
        pixel: pixel === undefined ? undefined : ms(pixel - start),
        trace,
      };
    };
  }
  try {
    const samples = [];
    for (const [i, set] of sets.entries()) samples.push(await mount(set, i));
    const timestamps = [];
    for (let i = 0; i < 10; i++) timestamps.push(await raf());
    const interval = timestamps
      .slice(1)
      .map((t, i) => t - timestamps[i])
      .sort((a, b) => a - b)[4];
    if (!(interval > 0)) throw Error("Invalid frame interval");
    let batch = 0;
    const conditions = round % 2 ? [true, false] : [false, true];
    for (const callback of conditions) {
      for (const [workload, chunks] of Object.entries(cases)) {
        for (let i = -warmups; i < phases.length; i++) {
          const phase = phases[(phases.length + i + round) % phases.length];
          const input = { ...burstTail(batch++ % 6), chunks, callback, workload };
          const triplet = [];
          for (const sample of samples) triplet.push(await sample(input, phase * interval));
          if (matched && new Set(triplet.map((v) => v.history)).size !== 1) throw Error("Unequal retained rows");
          if (i >= 0) results.push({ workload, callback, phase, triplet });
        }
      }
    }
    return { results, screens, interval: ms(interval), digests: window.modules.digests };
  } finally {
    for (const term of terminals) term.dispose();
    channel.port1.close();
    channel.port2.close();
  }
}

const scratch = mkdtempSync(join(tmpdir(), "vt-paired-"));
const print = (record) => console.log(JSON.stringify(record));
try {
  const rounds = Number(process.env.CANVAS_ROUNDS ?? 6);
  const mode = process.env.CANVAS_MODE ?? "draw";
  const matched = process.env.CANVAS_MATCH === "1";
  // Eight evenly spaced target phases. Move the first target between rounds.
  const phases = Array.from({ length: 8 }, (_, i) => i / 8);
  const warmups = 4;
  assert(process.argv.length === 3, "Provide the unpacked candidate");
  assert(Number.isSafeInteger(rounds) && rounds > 0);
  assert(["draw", "pixel", "trace"].includes(mode));
  const peer = await published(scratch, "next"),
    release = await published(scratch, "vt117");
  const sets = [
    await artifact("coder", peer, "ghostty-web", "0.4.0-next.66.gf027daf"),
    await artifact("release", release, "@gkoreli/ghostty-vt-js", "1.17.0"),
    await artifact("candidate", resolve(process.argv[2]), "@gkoreli/ghostty-vt-js"),
  ];
  for (const set of sets) assert.equal(set.metadata.wasm, sets[0].metadata.wasm);
  const inputs = Object.fromEntries(
    Object.entries(burstCases(Array.from({ length: 32 }, (_, i) => logBatch(i + 1).chunk))).map(([key, chunks]) => {
      const bytes = Buffer.concat(chunks);
      return [key, { bytes: bytes.length, hash: hash(bytes) }];
    }),
  );
  const tails = Array.from({ length: 6 }, (_, i) => hash(burstTail(i).tail));
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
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
      cpu: cpus()[0].model,
      gpu,
      cols: 80,
      rows: 20,
      dpr: 1,
      font: "14px monospace",
      scrollback: { coder: matched ? 773 : 100, release: 100, candidate: 100 },
      os: process.platform,
      arch: process.arch,
      bun: Bun.version,
      mode,
      matched,
      rounds,
      phases,
      warmups,
      artifacts: sets.map((x) => x.metadata),
      inputs,
      tails,
    });
    for (const [round, order] of orders(sets, rounds).entries()) {
      const { page, errors } = await canvasPage(browser, order, true);
      try {
        await page.evaluate(observeModules, mode === "trace");
        const sets = order.map(({ id, coder, metadata }) => ({ id, coder, wasm: metadata.wasm }));
        const result = await page.evaluate(compare, { sets, mode, round, matched, phases, warmups });
        assert.deepEqual(errors, []);
        for (const [name, screen] of Object.entries(result.screens)) {
          const digest = hash(screen);
          if (expected.has(name)) assert.equal(digest, expected.get(name), name + " across pages");
          expected.set(name, digest);
          result.screens[name] = digest;
        }
        print({ round, order: order.map((x) => x.id), ...result });
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  rmSync(scratch, { force: true, recursive: true });
}
