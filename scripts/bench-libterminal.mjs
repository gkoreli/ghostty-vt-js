// From the repository root after bun install + playwright install chromium:
// bun scripts/bench-libterminal.mjs
// Comparison only. No runtime imports, dependency pin changes or WASM modifications.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";

const ref = "03c94cca45b201deb84e05f5238d2c16c2e3b889";
const root = mkdtempSync(join(tmpdir(), "libterminal-browser-"));
const lib = join(root, "libterminal");
const pkg = join(root,"node_modules","@gkoreli","ghostty-vt-js");
const version = "1.15.0";
const report = (o) => console.log("LT41 " + JSON.stringify(o));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw Error(url + ": " + res.status);
  return new Uint8Array(await res.arrayBuffer());
}
async function bundle(path, target = "browser", minify = false) {
  const out = await Bun.build({ entrypoints: [path], target, minify, external: ["ghostty-web", "node-pty"] });
  if (!out.success) throw new AggregateError(out.logs);
  assert.equal(out.outputs.length, 1);
  return Buffer.from(await out.outputs[0].arrayBuffer());
}

async function fixtures() {
  mkdirSync(lib);
  const tar = (bytes, dir) =>
    execFileSync("tar", ["-xzf", "-", "--strip-components=1", "-C", dir], { input: bytes });
  tar(await download("https://codeload.github.com/openclaw/libterminal/tar.gz/" + ref), lib);
  const npm = await download("https://registry.npmjs.org/ghostty-web/-/ghostty-web-0.4.0.tgz");
  const sri = "sha512-" + createHash("sha512").update(npm).digest("base64");
  assert(
    readFileSync(join(lib, "pnpm-lock.yaml"), "utf8").includes(
      "ghostty-web@0.4.0:\n    resolution: {integrity: " + sri + "}",
    ),
  );
  const upstream = join(root, "upstream");
  mkdirSync(upstream);
  tar(npm, upstream);
  const metadata = await (await fetch("https://registry.npmjs.org/@gkoreli%2fghostty-vt-js/" + version)).json();
  assert.equal(metadata.version, version);
  assert.equal(metadata.name, "@gkoreli/ghostty-vt-js");
  const target = "https://registry.npmjs.org/@gkoreli/ghostty-vt-js/-/ghostty-vt-js-" + version + ".tgz";
  assert.equal(metadata.dist.tarball, target);
  const archive = await download(target);
  const integrity = "sha512-" + createHash("sha512").update(archive).digest("base64");
  assert.equal(integrity, metadata.dist.integrity);
  mkdirSync(pkg, {recursive:true});
  tar(archive, pkg);
  const manifest = JSON.parse(readFileSync(join(pkg, "package.json"),"utf8"));
  assert.equal(manifest.version, version);
  assert.equal(manifest.name, metadata.name);
  const wasmFile = join(pkg, manifest.exports["./wasm"]);
  const wasm = hash(readFileSync(wasmFile));
  assert.equal(wasm, "88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b");
  report({name:manifest.name, version, integrity, tarball:target, wasm, baselineIntegrity:sri});
  const bridge = join(root, "bridge.ts");
  writeFileSync(
    bridge,
    `
    import {Terminal, init, setGhosttyWasmUrl} from "@gkoreli/ghostty-vt-js/canvas";
    import {TerminalGeometry,readHostContentBox} from "@gkoreli/ghostty-vt-js/geometry";
    export {Terminal};
    export const Ghostty = {async load(url) {setGhosttyWasmUrl(url); await init()}};
    export class FitAddon {
      activate(t){this.t=t}
      fit(){
        const t=this.t;
        // libterminal expects a synchronous fit, even before ResizeObserver has delivered the change.
        const measured = new TerminalGeometry({readHostBox:readHostContentBox(t.element),
          measureCell:()=>t.geometryAuthority.metrics,padding:t.options.padding});
        t.applyGeometry(measured.proposal);
      }
      observeResize(){this.sub=this.t.onProposal(p=>this.t.applyGeometry(p))}
      dispose(){this.sub?.dispose()}
    }
  `,
  );
  const sets = {};
  for (const id of ["coder", "vt"]) {
    const base = join(root, id);
    const dist = join(base, "node_modules/ghostty-web/dist");
    mkdirSync(dist, { recursive: true });
    // Same three paths for both builds. The candidate does not import the Vite shim.
    cpSync(
      join(upstream, "dist", "__vite-browser-external-2447137e.js"),
      join(dist, "__vite-browser-external-2447137e.js"),
    );
    writeFileSync(
      join(dist, "ghostty-web.js"),
      id === "coder"
        ? readFileSync(join(upstream, "dist", "ghostty-web.js"))
        : await bundle(bridge, "browser", true),
    );
    cpSync(
      id === "coder" ? join(upstream, "ghostty-vt.wasm") : wasmFile,
      join(dist, "ghostty-vt.wasm"),
    );
    writeFileSync(
      join(dist, "..", "package.json"),
      JSON.stringify({
        name: "ghostty-web",
        type: "module",
        exports: { ".": "./dist/ghostty-web.js", "./ghostty-vt.wasm": "./dist/ghostty-vt.wasm" },
      }),
    );
    cpSync(join(lib, "src"), join(base, "src"), { recursive: true });
    mkdirSync(join(base, "scripts"));
    const gen = join(base, "scripts", "generate-worker-ghostty-assets.mjs");
    cpSync(join(lib, "scripts", "generate-worker-ghostty-assets.mjs"), gen);
    execFileSync("node", [gen], { cwd: base });
    for (const name of ["node", "worker-assets", "browser"])
      writeFileSync(
        join(base, name + ".mjs"),
        await bundle(join(base, "src", name + ".ts"), name === "node" ? "node" : "browser"),
      );
    const { GHOSTTY_ASSET_PATHS: paths, readGhosttyAsset } = await import(join(base, "node.mjs"));
    const { readGhosttyWorkerAsset } = await import(join(base, "worker-assets.mjs"));
    const bytes = readFileSync(join(base, "worker-assets.mjs"));
    const assets = {};
    for (const path of Object.values(paths)) {
      const a = await readGhosttyAsset(path),
        b = readGhosttyWorkerAsset(path);
      assert.equal(a.contentType, b.contentType);
      assert(Buffer.from(a.body).equals(b.body));
      assets[path] = [a.body.byteLength, hash(a.body)];
    }
    report({ id, ref, assets, worker: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length });
    sets[id] = {
      paths,
      readGhosttyAsset,
      readGhosttyWorkerAsset,
      controller: readFileSync(join(base, "browser.mjs")),
    };
  }
  return sets;
}

function serve(sets) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const [, id, source, ...rest] = new URL(req.url).pathname.split("/");
      const set = sets[id];
      if (!set || !["node", "worker"].includes(source)) return new Response(null, { status: 404 });
      const path = "/" + rest.join("/");
      const send = (body, type) =>
        new Response(body, { headers: { "content-type": type, "cache-control": "no-store" } });
      if (path === "/")
        return send(
          '<!doctype html><meta charset="utf-8"><style>body,#terminal{width:800px;height:320px;margin:0;background:#111}</style><div id="terminal"></div>',
          "text/html",
        );
      if (path === "/browser.js") return send(set.controller, "text/javascript");
      const a = source === "node" ? await set.readGhosttyAsset(path) : set.readGhosttyWorkerAsset(path);
      return a ? send(a.body, a.contentType) : new Response(null, { status: 404 });
    },
  });
}
async function init(paths) {
  const start = performance.now();
  const api = await import("./browser.js");
  const module = await import("." + paths.module);
  const runtime = await api.loadGhosttyRuntime({ module, wasmUrl: "." + paths.wasm });
  const loaded = performance.now() - start;
  const inputs = [],
    sizes = [];
  const c = await api.createGhosttyTerminal({
    runtime,
    parent: document.querySelector("#terminal"),
    size: { columns: 80, rows: 20 },
    autoFit: false,
    terminalOptions: { scrollback: 100, cursorBlink: false },
    onData: (b) => inputs.push(new TextDecoder().decode(b)),
    onResize: (s) => sizes.push(s),
  });
  const startup = performance.now() - start;
  window.lab = { api, runtime, c, t: c.terminal, inputs, sizes };
  c.write(new TextEncoder().encode("\x1b[32mLIBTERMINAL_SMOKE_OK\x1b[0m"));
  return { loaded, startup };
}

// Workloads follow openclaw/libterminal test/browser/ghostty.spec.ts at ref above.
// Copyright (c) 2026 openclaw. MIT, see scripts/libterminal-LICENSE.
async function measure(kind) {
  const { c, t, inputs } = window.lab;
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const encoder = new TextEncoder(),
    blocks = [],
    depths = [],
    paint = [];
  const canvas = document.querySelector("#terminal canvas"),
    ctx = canvas.getContext("2d");
  const box = t.geometryAuthority?.canvasBox();
  // An empty cell in the marker's background, inside the grid even on an inset canvas.
  const x = Math.floor(box ? box.gridOriginX + 0.8 * box.gridCssWidth : canvas.width * 0.8);
  const y = Math.floor(box ? box.gridOriginY + 0.975 * box.gridCssHeight : canvas.height * 0.975);
  const wait = async (red, start) => {
    for (;;) {
      await frame();
      const pixel = ctx.getImageData(x, y, 1, 1).data;
      if (pixel[0] === red && pixel[1] === 32 && pixel[2] === 48) return performance.now() - start;
      if (performance.now() - start > 5000) throw Error("canvas timeout " + [kind, red, x, y, pixel]);
    }
  };
  c.write(encoder.encode("\x1b[?25l"));
  const lines = {
    plain: "The quick brown fox jumps over the lazy dog 0123456789",
    unicode: "Unicode: café Ελληνικά 日本語 中文 한글 🦀",
    escapes: "\x1b[31mred\x1b[0m \x1b[1;4mstyled\x1b[0m\x1b[10Gcolumn\x1b[K",
  };
  const visible = {
    plain: "The quick brown fox",
    unicode: "café 日本語 中文 한글 🦀",
    escapes: "styled red",
  };
  const expectedLine = {
    plain: lines.plain,
    unicode: lines.unicode,
    escapes: "red stylecolumn",
  };
  const expectedLines = ["LIBTERMINAL_SMOKE_OK"];

  // The first batch warms up parsing, fonts, and rendering; the next 32 are measured.
  for (let batch = 0; batch <= 32; batch++) {
    const red = batch % 2 === 0 ? 32 : 96;
    const marker = `BATCH_${batch}_${visible[kind]}`;
    const batchLines = Array.from({ length: 512 }, (_, line) => {
      const suffix = ` #${batch}:${line}`;
      expectedLines.push(expectedLine[kind] + suffix);
      return lines[kind] + suffix + "\r\n";
    });
    expectedLines.push(marker);
    if (expectedLines.length > 4_096) {
      expectedLines.splice(0, expectedLines.length - 4_096);
    }
    const bytes = encoder.encode(
      "\r\n" + batchLines.join("") + `\x1b[48;2;${red};32;48m${marker}\x1b[K\x1b[0m`,
    );
    if (batch) blocks.push(bytes);
    const start = performance.now();
    c.write(bytes);
    const elapsed = await wait(red, start);
    if (batch) paint.push(+elapsed.toFixed(3));
    const buf = t.buffer.active,
      n = buf.length;
    depths.push(n);
    if (n < 120 || n >= 4096) throw Error("invalid retained depth " + [kind, batch, n]);
    for (let i = 0; i < n; i++) {
      if (buf.getLine(i)?.translateToString(true) !== expectedLines[expectedLines.length - n + i])
        throw Error("retained text mismatch " + [kind, batch, i, n]);
    }
  }
  c.setReadOnly(false);
  const probe = encoder.encode("\x1b[6n");
  const bytes = blocks.reduce((s, b) => s + b.length, 0);
  const drain = [],
    burstPaint = [];
  for (let i = 0; i < 5; i++) {
    let ack;
    const done = new Promise((r) => (ack = r));
    const sub = t.onData((d) => {
      if (/^\x1b\[\d+;\d+R$/.test(d)) ack(performance.now());
    });
    const red = i % 2 ? 32 : 96;
    const last = encoder.encode("\r\n\x1b[48;2;" + red + ";32;48mDONE" + i + "\x1b[K\x1b[0m");
    const start = performance.now();
    for (const block of blocks) c.write(block);
    c.write(last);
    c.write(probe);
    const end = await Promise.race([
      done,
      new Promise((_, reject) => setTimeout(() => reject(Error("no reply")), 5000)),
    ]);
    sub.dispose();
    const elapsed = await wait(red, start);
    const b = t.buffer.active;
    if (b.getLine(b.length - 1)?.translateToString(true) !== "DONE" + i) throw Error("burst marker lost");
    if (i) {
      drain.push(+(end - start).toFixed(3));
      burstPaint.push(+elapsed.toFixed(3));
    }
  }
  return { paint, depths, bytes, drain, burstPaint };
}

async function correctness() {
  const { c, t, api, inputs, sizes, runtime } = window.lab;
  if (inputs.join("") !== "input-ok\r") throw Error("read-only or keyboard gate " + JSON.stringify(inputs));
  c.resize({ columns: 60, rows: 12 });
  if (t.cols !== 60 || t.rows !== 12 || sizes.at(-1)?.columns !== 60) throw Error("resize");
  const parent = document.querySelector("#terminal");
  parent.style.width = "400px";
  parent.style.height = "160px";
  c.fit();
  const fit = [t.cols, t.rows];
  if (!(t.cols > 0 && t.cols < 60 && t.rows > 0 && t.rows < 12)) throw Error("fit " + fit);
  c.dispose();
  c.dispose();
  if (parent.querySelector("canvas")) throw Error("canvas survived dispose");
  const abort = new AbortController();
  const statuses = [];
  try {
    const unexpected = await api.createGhosttyTerminal({
      parent,
      runtime,
      size: { columns: 40, rows: 10 },
      signal: abort.signal,
      onResize: () => abort.abort("cancelled"),
      onStatus: ({ state }) => statuses.push(state),
    });
    unexpected.dispose();
    throw Error("startup did not abort");
  } catch (error) {
    if (error !== "cancelled") throw error;
  }
  if (statuses.join() !== "loading" || parent.querySelector("canvas")) throw Error("startup cleanup");
  const theme = { foreground: "#123456", background: "#234567", cursor: "#abcdef" };
  const out = [];
  const ctrl = await api.createGhosttyTerminal({
    runtime,
    parent,
    readOnly: false,
    autoFit: false,
    size: { columns: 40, rows: 8 },
    terminalOptions: { theme, cursorBlink: false },
    onData: (b) => out.push(new TextDecoder().decode(b)),
  });
  const write = (bytes) => new Promise((resolve) => ctrl.terminal.write(bytes, resolve));
  const encode = (s) => new TextEncoder().encode(s);
  let osc = 0;
  for (const slot of [10, 11, 12])
    for (const end of ["\x07", "\x1b\\"])
      for (const split of [false, true]) {
        const q = "\x1b]" + slot + ";?" + end,
          expected = [];
        api
          .createTerminalDefaultColorQueryResponder({ getColors: () => theme, reply: (r) => expected.push(r) })
          .observe(q);
        out.length = 0;
        for (const part of split ? [...q] : [q]) ctrl.write(encode(part));
        await write(" ");
        if (expected.length === 1 && out.length === 1 && out[0] === expected[0]) osc++;
      }
  const texts = ["A👩🏽‍💻B", "A👨‍👩‍👧‍👦B", "A🇬🇪B", "Ae\u0301B", "A🧑‍🚀B", "A⌨️B", "A👍🏾B", "A中文B"];
  const readback = [];
  for (const split of [false, true])
    for (const text of texts) {
      const bytes = encode("\x1b[H\x1b[2K" + text);
      if (split) for (const b of bytes) ctrl.write(Uint8Array.of(b));
      else ctrl.write(bytes);
      await write("\x1b[0m");
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      readback.push(ctrl.terminal.buffer.active.getLine(0).translateToString(true));
    }
  ctrl.dispose();
  return {
    fit,
    osc,
    aborted: true,
    unicode: readback.filter((v, i) => v === texts[i % texts.length]).length,
    readback,
  };
}

async function main() {
  const sets = await fixtures();
  const server = serve(sets);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    report({ chromium: browser.version(), bun: Bun.version, arch: process.arch, os: process.platform });
    const failures = [];
    async function sample(id, source, kind, round) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        await page.goto(new URL("/" + id + "/" + source + "/", server.url).href);
        const start = await page.evaluate(init, sets[id].paths);
        let result;
        if (kind === "checks") {
          await page.evaluate(() => window.lab.t.focus());
          await page.keyboard.type("ignored");
          await page.evaluate(() => window.lab.c.setReadOnly(false));
          await page.keyboard.type("input-ok");
          await page.keyboard.press("Enter");
          await page.evaluate(() => window.lab.c.setReadOnly(true));
          await page.keyboard.type("ignored-again");
          result = await page.evaluate(correctness);
        } else {
          result = await page.evaluate(measure, kind);
          await page.evaluate(() => window.lab.c.dispose());
        }
        assert.deepEqual(errors, []);
        report({ id, source, kind, round, ...start, ...result });
      } catch (error) {
        report({ id, source, kind, round, error: String(error) });
        failures.push(error);
      } finally {
        await page.close();
      }
    }
    for (const source of ["node", "worker"])
      for (const id of ["coder", "vt"]) await sample(id, source, "checks", 0);
    for (let round = 0; round < 3; round++)
      for (const source of ["node", "worker"])
        for (const kind of ["plain", "unicode", "escapes"])
          for (const id of (round + (source === "node" ? 0 : 1)) % 2 ? ["vt", "coder"] : ["coder", "vt"])
            await sample(id, source, kind, round);
    if (failures.length) throw new AggregateError(failures, "libterminal browser checks failed");
  } finally {
    await browser.close();
    server.stop(true);
  }
}

// Linux-only, separate from timing. Track the browser and all descendants, including
// renderer, GPU and utility processes. PSS apportions shared pages, RSS double-counts them.
function footprint(pid) {
  const tree = [pid];
  const children = new Map();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync("/proc/" + name + "/stat", "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(Number(name));
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ESRCH") throw e;
    }
  }
  let rss = 0, pss = 0;
  for (const id of tree) {
    tree.push(...(children.get(id) ?? []));
    try {
      const rollup = readFileSync("/proc/" + id + "/smaps_rollup", "utf8");
      rss += Number(/^Rss:\s+(\d+)/m.exec(rollup)[1]);
      pss += Number(/^Pss:\s+(\d+)/m.exec(rollup)[1]);
    } catch (e) {
      if (e.code === "ENOENT" || e.code === "ESRCH") return null;
      if (e.code !== "EACCES" && e.code !== "EPERM") throw e;
      pss = NaN;
      const status = readFileSync("/proc/" + id + "/status", "utf8");
      rss += Number(/^VmRSS:\s+(\d+)/m.exec(status)[1]);
    }
  }
  return [tree.length, rss, pss];
}
async function memory() {
  const sets = await fixtures();
  const server = serve(sets);
  async function sample(id, source, kind, round) {
    const b = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
    let timer;
    try {
      const page = await b.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
      const cdp = await b.newBrowserCDPSession();
      const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
      const pid = processInfo.find((p) => p.type === "browser").id;
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(new URL("/" + id + "/" + source + "/", server.url).href);
      let peakRss = 0, peakPss = 0, samples = 0, lost = 0, peakProcesses = 0, maxGap = 0;
      let previous = performance.now();
      function read() {
        const fp = footprint(pid);
        if (!fp) { lost++; return; }
        const now = performance.now();
        maxGap = Math.max(maxGap, now - previous);
        previous = now;
        samples++;
        peakProcesses = Math.max(peakProcesses, fp[0]);
        peakRss = Math.max(peakRss, fp[1]);
        peakPss = Math.max(peakPss, fp[2]);
      }
      read();
      timer = setInterval(read, 15);
      await page.evaluate(init, sets[id].paths);
      const { depths } = await page.evaluate(measure, kind);
      clearInterval(timer);
      read();
      assert.deepEqual(errors, []);
      assert(samples > 5 && peakRss > 0 && peakProcesses > 1);
      report({ id, source, kind, round, chromium: b.version(), samples, lost, peakProcesses,
        maxGap: +maxGap.toFixed(1), peakRss, peakPss, min: Math.min(...depths), max: Math.max(...depths) });
    } finally {
      clearInterval(timer);
      await b.close();
    }
  }
  try {
    for (let round = 0; round < 3; round++)
      for (const source of ["node", "worker"])
        for (const kind of ["plain", "unicode", "escapes"])
          for (const id of (round + (source === "node" ? 0 : 1)) % 2 ? ["vt", "coder"] : ["coder", "vt"])
            await sample(id, source, kind, round);
  } finally {
    server.stop(true);
  }
}
try {
  if (process.env.LT41_MEMORY === "1") await memory();
  else await main();
} finally {
  rmSync(root, { recursive: true, force: true });
}
