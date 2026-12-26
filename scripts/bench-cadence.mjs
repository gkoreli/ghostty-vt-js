// Run from the repository root after bun install and playwright install chromium.
// bun scripts/bench-cadence.mjs [path-to-built-ghostty-vt-js-package ...]
// Build a checkout package first with bun --filter './packages/ghostty-vt-js' build.
// CADENCE_ROUNDS defaults to 3. CADENCE_TRACE=1 runs an instrumented diagnostic.
// The retained and paced workloads differ only by between-batch scrollback readback.
// The phase workload schedules writes in timer tasks and reports their actual arrival offsets.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const hash = (bytes, algorithm = "sha256", encoding = "hex") =>
  createHash(algorithm).update(bytes).digest(encoding);
const scratch = mkdtempSync(join(tmpdir(), "vt-cadence-"));
const rounds = Number(process.env.CADENCE_ROUNDS ?? 3);
const trace = process.env.CADENCE_TRACE === "1";
const print = data => console.log(JSON.stringify(data));

async function published(name, version, integrity) {
  const basename = name.split("/").at(-1);
  const url = "https://registry.npmjs.org/" + name + "/-/" + basename + "-" + version + ".tgz";
  const response = await fetch(url);
  assert(response.ok, `${url}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal("sha512-" + hash(bytes, "sha512", "base64"), integrity);
  const dest = join(scratch, basename);
  mkdirSync(dest);
  execFileSync("tar", ["-xzf", "-", "--strip-components=1", "-C", dest], { input: bytes });
  return dest;
}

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
  const term = new Terminal({ ghostty, cols: 80, rows: 20, cursorBlink: false, scrollback: 100 });
  term.open(document.querySelector("#terminal"));
  const canvas = document.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const box = term.geometryAuthority?.canvasBox();
  const x = Math.floor(box ? box.gridOriginX + box.gridCssWidth * 0.8 : canvas.width * 0.8);
  const y = Math.floor(box ? box.gridOriginY + box.gridCssHeight * 0.975 : canvas.height * 0.975);
  const requestFrame = window.requestAnimationFrame.bind(window);
  const raf = () => new Promise(resolve => requestFrame(resolve));
  const channel = new MessageChannel();
  let after;
  channel.port1.onmessage = () => after();
  function afterFrame() {
    return new Promise(resolve => {
      after = resolve;
      channel.port2.postMessage(null);
    });
  }
  const encoder = new TextEncoder();
  const retained = [""];
  const blocks = [];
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
      try { drain(); } finally { record("drainEnd"); }
    };
  }
  if (trace) {
    window.requestAnimationFrame = callback => {
      record("frameRequested");
      return requestFrame(timestamp => {
        record("renderRaf", timestamp);
        callback(timestamp);
      });
    };
    const draw = term.renderer.render.bind(term.renderer);
    term.renderer.render = (...args) => {
      record("drawStart");
      try { return draw(...args); } finally { record("drawEnd"); }
    };
  }
  const write = (input, callback) => term.write(encoder.encode(input), callback);
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const marker = (red, label) => `\x1b[48;2;${red};32;48m${label}\x1b[K\x1b[0m`;
  function seen(red) {
    const pixel = ctx.getImageData(x, y, 1, 1).data;
    return pixel[0] === red && pixel[1] === 32 && pixel[2] === 48;
  }
  async function sample(chunks, red, phase) {
    const reference = phase === undefined ? null : await raf();
    if (phase !== undefined) await delay(phase);
    events = trace ? [] : undefined;
    let reply;
    const subscription = term.onData(data => {
      if (/^\x1b\[\d+;\d+R$/.test(data)) {
        if (reply !== undefined) throw Error("Duplicate cursor reply");
        reply = performance.now();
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
      if (performance.now() - start > 5000)
        throw Error("Canvas marker timeout");
    }
    subscription.dispose();
    if (reply === undefined) throw Error("Missing cursor reply");
    return {
      phase, arrivalMs: reference === null ? undefined : elapsed(start, reference),
      replyMs: elapsed(reply, start), rafPixelMs: elapsed(rafPixel, start),
      afterRafPixelMs: elapsed(afterRafPixel, start), rafFrame, afterRafFrame,
      events: events?.map(([name, time, frameTime]) => frameTime === undefined
        ? [name, elapsed(time, start)] : [name, elapsed(time, start), elapsed(frameTime, start)]),
    };
  }
  try {
    await new Promise(resolve => write("\x1b[?25l", resolve));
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
      const result = await sample([chunk, query], red, phase);
      if (batch) samples.push(result);
      if (workload === "retained") {
        const buf = term.buffer.active;
        if (buf.length < 120 || buf.length > 4096) throw Error("Unexpected retained depth: " + buf.length);
        for (let row = 0; row < buf.length; row++) {
          if (buf.getLine(row)?.translateToString(true) !== retained.at(row - buf.length))
            throw Error(`Retained row mismatch at batch ${batch}, row ${row}, depth ${buf.length}`);
        }
      }
    }
    const burst = [];
    for (let batch = 0; batch <= 5; batch++) {
      const red = batch % 2 ? 32 : 96;
      const label = "BURST_" + batch;
      const tail = encoder.encode("\r\n" + marker(red, label) + "\x1b[6n");
      const result = await sample([...blocks, tail], red);
      const { active } = term.buffer;
      if (active.getLine(active.length - 1)?.translateToString(true) !== label)
        throw Error("Burst marker missing");
      if (batch) burst.push(result);
    }
    return { samples, burst, bytesPerBurst: blocks.reduce((total, chunk) => total + chunk.length, 0) };
  } finally {
    term.dispose();
    if (trace) window.requestAnimationFrame = requestFrame;
    channel.port1.close();
    channel.port2.close();
  }
}

async function main() {
  assert(Number.isSafeInteger(rounds) && rounds > 0);
  const coder = await published("ghostty-web", "0.4.0",
    "sha512-0puDBik2qapbD/QQBW9o5ZHfXnZBqZWx/ctBiVtKZ6ZLds4NYb+wZuw1cRLXZk9zYovIQ908z3rvFhexAvc5Hg==");
  const vt = await published("@gkoreli/ghostty-vt-js", "1.16.0",
    "sha512-Wy0Vm7TwsJelx5ftUS71Pu+xjhimKnXLL2URZgzCSOdxwKT96KEvC3ElZ3uJyYfjQXNolrYrkIiynQMUwnX+PA==");
  const sets = [
    await artifact("coder", coder, "ghostty-web", "0.4.0"),
    await artifact("vt", vt, "@gkoreli/ghostty-vt-js", "1.16.0"),
  ];
  for (const [i, dir] of process.argv.slice(2).entries())
    sets.push(await artifact("local" + (i + 1), resolve(dir), "@gkoreli/ghostty-vt-js"));
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  print({ chromium: browser.version(), os: process.platform, arch: process.arch, bun: Bun.version, trace });
  try {
    for (let round = 0; round < rounds; round++) {
      const order = [...sets.slice(round % sets.length), ...sets.slice(0, round % sets.length)];
      for (const workload of ["retained", "paced", "phase"]) {
        for (const set of order) {
          const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
          try {
            const errors = [];
            page.on("pageerror", error => errors.push(error.message));
            await page.route("https://cadence.test/*", route => {
              switch (new URL(route.request().url()).pathname) {
                case "/": return route.fulfill({ contentType: "text/html",
                  body: '<!doctype html><style>body,#terminal{width:800px;height:320px;margin:0}</style><div id="terminal"></div>' });
                case "/term.js": return route.fulfill({ contentType: "text/javascript", body: set.js });
                case "/__vite-browser-external-2447137e.js":
                  return route.fulfill({ contentType: "text/javascript", body: set.shim });
                case "/term.wasm": return route.fulfill({ contentType: "application/wasm", body: set.wasm });
                default: return route.abort();
              }
            });
            await page.goto("https://cadence.test/");
            const result = await page.evaluate(measure, { coder: set.coder, workload, trace });
            assert.deepEqual(errors, []);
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
