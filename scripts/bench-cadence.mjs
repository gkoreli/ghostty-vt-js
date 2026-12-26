// Run from the repository root after bun install and playwright install chromium.
// bun scripts/bench-cadence.mjs [path-to-built-ghostty-vt-js-package ...]
// Build a checkout package first with bun --filter './packages/ghostty-vt-js' build.
// CADENCE_ROUNDS defaults to 6. CADENCE_TRACE=1 runs an instrumented diagnostic.
// CADENCE_NEXT=1 swaps the published stable peer for its same-WASM prerelease.
// The retained and paced workloads differ only by between-batch scrollback readback.
// The phase workload schedules writes in timer tasks and reports their actual arrival offsets.
import assert from "node:assert/strict";
import { orders, published } from "./benchmark-packages.mjs";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const scratch = mkdtempSync(join(tmpdir(), "vt-cadence-"));
const rounds = Number(process.env.CADENCE_ROUNDS ?? 6);
const trace = process.env.CADENCE_TRACE === "1";
const print = (data) => console.log(JSON.stringify(data));

async function artifact(id, dir, expectedName, expectedVersion) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.equal(pkg.name, expectedName);
  if (expectedVersion) assert.equal(pkg.version, expectedVersion);
  const coder = pkg.name === "ghostty-web";
  const entry = pkg.exports[coder ? "." : "./canvas"].import;
  let js, shim;
  if (coder) {
    js = readFileSync(join(dir, entry));
    shim = readFileSync(join(dir, "dist/__vite-browser-external-2447137e.js"));
  } else {
    const build = await Bun.build({ entrypoints: [join(dir, entry)], target: "browser", minify: true });
    if (!build.success) throw new AggregateError(build.logs, "Browser build failed");
    assert.equal(build.outputs.length, 1);
    js = Buffer.from(await build.outputs[0].arrayBuffer());
  }
  const wasm = readFileSync(join(dir, pkg.exports[coder ? "./ghostty-vt.wasm" : "./wasm"]));
  print({ id, package: pkg.name, version: pkg.version, js: hash(js), wasm: hash(wasm) });
  return { id, coder, js, shim, wasm };
}

// Canvas backing-store reads can see a draw before the compositor presents it.
// Keep the polling order visible by comparing a read in rAF to a task posted from it.
async function measure({ coder, workload, trace }) {
  const { Terminal, Ghostty, init, setGhosttyWasmUrl } = await import("./term.js");
  const wasmUrl = new URL("./term.wasm", location.href).href;
  let ghostty;
  if (coder) ghostty = await Ghostty.load(wasmUrl);
  else {
    setGhosttyWasmUrl(wasmUrl);
    await init();
  }
  const term = new Terminal({
    ghostty,
    cols: 80,
    rows: 20,
    cursorBlink: false,
    scrollback: 100,
    fontFamily: "monospace",
    fontSize: 14,
  });
  term.open(document.querySelector("#terminal"));
  const canvas = document.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const box = term.geometryAuthority?.canvasBox();
  const x = Math.floor(box ? box.gridOriginX + box.gridCssWidth * 0.8 : canvas.width * 0.8);
  const y = Math.floor(box ? box.gridOriginY + box.gridCssHeight * 0.975 : canvas.height * 0.975);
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
  const rows = "status transfer complete for queued terminal output";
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
  const marker = (red, label) => `\x1b[48;2;${red};32;48m${label}\x1b[K\x1b[0m`;
  function seen(red) {
    const pixel = ctx.getImageData(x, y, 1, 1).data;
    return pixel[0] === red && pixel[1] === 32 && pixel[2] === 48;
  }
  async function sample(chunks, red, label, phase) {
    const reference = phase === undefined ? null : await raf();
    if (phase !== undefined) await delay(phase);
    events = trace ? [] : undefined;
    let reply, cursor;
    const subscription = term.onData((data) => {
      if (data.startsWith("\x1b[") && /^\d+;\d+R$/.test(data.slice(2))) {
        if (reply !== undefined) throw Error("Duplicate cursor reply");
        reply = performance.now();
        cursor = data;
        record("reply");
      }
    });
    const start = performance.now();
    record("enqueue");
    for (const chunk of chunks) term.write(chunk);
    record("returned");
    let rafPixel, afterRafPixel, rafFrame, afterRafFrame;
    for (let frame = 1; rafPixel === undefined || afterRafPixel === undefined; frame++) {
      const timestamp = await raf();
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
    if (reply === undefined) throw Error("Missing cursor reply");
    if (cursor !== `\x1b[20;${label.length + 1}R`) throw Error("Unexpected cursor reply " + JSON.stringify(cursor));
    return {
      phase,
      arrivalMs: reference === null ? undefined : elapsed(start, reference),
      replyMs: elapsed(reply, start),
      rafPixelMs: elapsed(rafPixel, start),
      afterRafPixelMs: elapsed(afterRafPixel, start),
      rafFrame,
      afterRafFrame,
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
      const red = batch % 2 ? 96 : 32;
      const label = "BATCH_" + batch;
      const lines = Array.from({ length: 512 }, (_, line) => `${rows} #${batch}:${line}`);
      retained.push(...lines, label);
      if (retained.length > 4096) retained.splice(0, retained.length - 4096);
      const chunk = encoder.encode("\r\n" + lines.join("\r\n") + "\r\n" + marker(red, label));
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
    const cases = { plain: blocks };
    if (workload === "paced") {
      const chunked = (line) =>
        Array.from({ length: 32 }, (_, block) =>
          encoder.encode(Array.from({ length: 512 }, (_, i) => "\r\n" + line(block * 512 + i)).join("")),
        );
      cases.styled = chunked((i) => `\x1b[1;3${i % 8}mWARN\x1b[0m ${i} ` + "\x1b[32mpass\x1b[0m ".repeat(5));
      cases.unicode = chunked((i) => `${i} 漢字テキスト 你好世界 日本語の端末`);
      cases.redraw = Array.from({ length: 32 }, (_, block) =>
        encoder.encode(
          Array.from(
            { length: 16 },
            (_, frame) =>
              "\x1b[?2026h" +
              Array.from(
                { length: 20 },
                (_, y) => `\x1b[${y + 1};1H\x1b[3${y % 8}mframe ${16 * block + frame} row ${y}\x1b[0m\x1b[K`,
              ).join("") +
              "\x1b[?2026l",
          ).join(""),
        ),
      );
    }
    const bursts = {};
    for (const [name, chunks] of Object.entries(cases)) {
      const rows = [];
      let screen;
      for (let batch = 0; batch <= 5; batch++) {
        const red = batch % 2 ? 32 : 96;
        const label = "BURST_" + batch;
        const tail = encoder.encode("\r\n" + marker(red, label) + "\x1b[6n");
        const result = await sample([...chunks, tail], red, label);
        const { active } = term.buffer;
        // A missing cell, a blank and a wide spacer must stay distinguishable.
        // Convenience string readers disagree on null cells and explicit trailing spaces.
        const current = Array.from({ length: 20 }, (_, i) => {
          const line = active.getLine(active.length - 20 + i);
          return Array.from({ length: 80 }, (_, x) => {
            const cell = line?.getCell(x);
            if (!cell) throw Error("Missing column " + x + " in row " + i);
            return cell.getWidth() === 0 ? null : cell.getChars() || " ";
          });
        });
        if (current[19].join("") !== label.padEnd(80)) throw Error("Burst marker missing");
        current.pop();
        if (batch && JSON.stringify(current) !== JSON.stringify(screen))
          throw Error("Burst content changed across iterations");
        screen = current;
        if (batch) rows.push(result);
      }
      bursts[name] = { samples: rows, screen, bytes: chunks.reduce((total, chunk) => total + chunk.length, 0) };
    }
    return { samples, bursts, retainedDepths };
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
  const coder = await published(scratch, next ? "next" : "coder");
  const vt = await published(scratch, "vt");
  const sets = [
    await artifact("coder", coder, "ghostty-web", next ? "0.4.0-next.66.gf027daf" : "0.4.0"),
    await artifact("vt", vt, "@gkoreli/ghostty-vt-js", "1.16.0"),
  ];
  for (const [i, dir] of process.argv.slice(2).entries())
    sets.push(await artifact("local" + (i + 1), resolve(dir), "@gkoreli/ghostty-vt-js"));
  if (next)
    for (const set of sets.slice(1)) assert.equal(hash(set.wasm), hash(sets[0].wasm), "Expected the same engine");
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
          const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
          try {
            const errors = [];
            page.on("pageerror", (error) => errors.push(error.message));
            await page.route("https://cadence.test/*", (route) => {
              switch (new URL(route.request().url()).pathname) {
                case "/":
                  return route.fulfill({
                    contentType: "text/html",
                    body: '<!doctype html><style>body,#terminal{width:800px;height:320px;margin:0}</style><div id="terminal"></div>',
                  });
                case "/term.js":
                  return route.fulfill({ contentType: "text/javascript", body: set.js });
                case "/__vite-browser-external-2447137e.js":
                  return route.fulfill({ contentType: "text/javascript", body: set.shim });
                case "/term.wasm":
                  return route.fulfill({ contentType: "application/wasm", body: set.wasm });
                default:
                  return route.abort();
              }
            });
            await page.goto("https://cadence.test/");
            const result = await page.evaluate(measure, { coder: set.coder, workload, trace });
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
