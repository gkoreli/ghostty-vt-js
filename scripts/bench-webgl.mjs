// bun scripts/bench-webgl.mjs <new-directory>
// Reproduce the 1.18.0 follow-up with pinned npm releases. Only the timer
// passes use WebGL2 query objects. Only the pixel passes force readback.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cpus, platform, arch, tmpdir } from "node:os";
import { chromium } from "playwright";
import { orders, identity, published } from "./benchmark-packages.mjs";
import { hash as sha } from "./benchmark-canvas.mjs";
import { observeModules } from "./canvas-instrumentation.mjs";
import { burstCases, logBatch, burstTail } from "./canvas-workloads.mjs";
import { measureXtermWebgl } from "./bench-bundles.mjs";

const rounds = 6;
const warmups = 4;
const phases = Array.from({ length: 8 }, (_, i) => i / 8);
const profiles = ["v117", "v118", "xterm"];
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

async function browserFiles(packs) {
  const files = new Map(),
    meta = {};
  function add(path, type, bytes) {
    files.set(path, { contentType: type, body: bytes });
    return sha(bytes);
  }
  for (const [id, path] of Object.entries(packs)) {
    const m = json(join(path, "package.json"));
    const name = m.name,
      version = m.version;
    if (id === "xterm" || id === "addon") {
      assert.equal(name, id === "xterm" ? "@xterm/xterm" : "@xterm/addon-webgl");
      assert.equal(version, id === "xterm" ? "6.0.0" : "0.19.0");
      meta[id] = { name, version, js: add("/" + id + ".js", "text/javascript", readFileSync(join(path, m.module))) };
      if (m.style) meta[id].css = add("/term.css", "text/css", readFileSync(join(path, m.style)));
    } else {
      assert.equal(version, id === "v117" ? "1.17.0" : "1.18.0");
      assert.deepEqual(identity(path), json("docs/benchmarks/" + version + "/artifact.json").artifact);
      const build = await Bun.build({
        entrypoints: [join(path, m.exports["."].import)],
        target: "browser",
        minify: true,
      });
      assert(build.success);
      assert.equal(build.outputs.length, 1);
      const js = add("/" + id + ".js", "text/javascript", Buffer.from(await build.outputs[0].arrayBuffer()));
      meta[id] = {
        name,
        version,
        js,
        wasm: add("/" + id + ".wasm", "application/wasm", readFileSync(join(path, m.exports["./wasm"]))),
      };
    }
  }
  assert.equal(meta.v117.wasm, meta.v118.wasm);
  add("/fixtures.js", "text/javascript", readFileSync("scripts/canvas-workloads.mjs"));
  return { meta, files };
}

const source = readFileSync("docs/benchmarks/1.18.0/canvas/draw.jsonl", "utf8")
  .split("\n", 2)
  .map((x) => x && JSON.parse(x));
const cases = burstCases(Array.from({ length: 32 }, (_, i) => logBatch(i + 1).chunk));
const inputs = Object.fromEntries(
  Object.entries(cases).map(([label, blocks]) => [
    label,
    { bytes: Buffer.concat(blocks).byteLength, hash: sha(Buffer.concat(blocks)) },
  ]),
);
assert.deepEqual(inputs, source[0].inputs);
const tails = Array.from({ length: 6 }, (_, i) => sha(burstTail(i).tail));
assert.deepEqual(tails, source[0].tails);
async function trial({ variant, ids, mode, round, intervals, warmups, wasm }) {
  const { burstCases, logBatch, burstTail, visibleCells } = await import("/fixtures.js");
  const { Terminal: XTerminal } = await import("/xterm.js");
  const { WebglAddon } = await import("/addon.js");
  const assert = (ok, msg) => {
    if (!ok) throw Error(msg);
  };
  assert(
    window.crossOriginIsolated && document.visibilityState === "visible" && window.devicePixelRatio === 1,
    "invalid test page",
  );
  const frame = () => new Promise((ok) => requestAnimationFrame(ok));
  const delay = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const channel = new MessageChannel();
  const after = () =>
    new Promise((ok) => {
      channel.port1.onmessage = () => ok();
      channel.port2.postMessage(null);
    });
  const tick = async () => {
    await frame();
    await after();
  };
  const ms = (n) => +n.toFixed(3);
  const cases = burstCases(Array.from({ length: 32 }, (_, i) => logBatch(i + 1).chunk));
  const screens = {},
    renders = {},
    rows = [],
    terms = [];
  let lost = false;
  async function mount(id) {
    const host = document.querySelector("#" + id);
    const opts = {
      cols: 80,
      rows: 20,
      fontFamily: "monospace",
      fontSize: 14,
      scrollback: variant === "nohistory" ? 0 : 100,
      cursorBlink: false,
    };
    const xt = id === "xterm";
    let term, addon, renderer, gl;
    if (xt) {
      term = new XTerminal({ ...opts, ...(variant === "equal" ? { letterSpacing: 1 } : {}), allowProposedApi: true });
      term.open(host);
      addon = new WebglAddon();
      addon.onContextLoss(() => {
        lost = true;
      });
      term.loadAddon(addon);
      renderer = addon._renderer;
      gl = renderer._gl;
    } else {
      const { init, Terminal, setGhosttyWasmUrl } = await import("/" + id + ".js");
      setGhosttyWasmUrl(location.origin + "/" + id + ".wasm");
      const old = window.modules.digests.length;
      await init();
      // Intentionally omit renderer: measure the stock package root.
      term = new Terminal(opts);
      term.open(host);
      assert(window.modules.digests.length === old + 1 && window.modules.digests[old] === wasm, id + " different wasm");
      renderer = term.renderer;
      assert(term.options.renderer === "auto" && renderer.backend === "webgl2", id + " silent fallback");
      gl = host.querySelector("canvas").getContext("webgl2");
    }
    terms.push(term);
    assert(gl instanceof window.WebGL2RenderingContext && !gl.isContextLost(), id + " missing WebGL2");
    const canvas = gl.canvas;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    if (mode === "timers") assert(timer, "WebGL2 timer queries are unavailable on this browser or device");
    const gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const glRect = canvas.getBoundingClientRect();
    assert(
      glRect.bottom <= window.innerHeight &&
        glRect.top >= 0 &&
        glRect.right <= window.innerWidth &&
        glRect.width > 300 &&
        glRect.height > 200,
      id + " canvas clipped " + JSON.stringify(glRect),
    );
    const box = term.geometryAuthority?.canvasBox();
    const x = Math.floor(box ? box.gridOriginX + box.gridCssWidth * 0.8 : canvas.width * 0.8);
    const y = canvas.height - 1 - Math.floor(box ? box.gridOriginY + box.gridCssHeight * 0.975 : canvas.height * 0.975);
    renders[id] = {
      gpu,
      backend: xt ? "WebglAddon" : renderer.backend,
      preference: xt ? "WebglAddon" : term.options.renderer,
      size: [canvas.width, canvas.height],
      cell: box ? [box.gridCssWidth / 80, box.gridCssHeight / 20] : [canvas.width / 80, canvas.height / 20],
      grid: [term.cols, term.rows],
      attributes: gl.getContextAttributes(),
      timer: !!timer,
      marker: [x, y],
    };
    assert(term.cols === 80 && term.rows === 20, id + " grid");
    let active;
    if (mode !== "public") {
      const method = xt ? "renderRows" : "render";
      const render = renderer[method].bind(renderer);
      renderer[method] = (...args) => {
        const s = active;
        if (!s || s.done !== undefined) return render(...args);
        let q;
        if (mode === "timers" && timer) {
          q = gl.createQuery();
          gl.beginQuery(timer.TIME_ELAPSED_EXT, q);
          s.queries.push(q);
        }
        const start = performance.now();
        const result = render(...args);
        const end = performance.now();
        if (q) gl.endQuery(timer.TIME_ELAPSED_EXT);
        s.draw += end - start;
        s.count++;
        if (s.reply !== undefined) {
          const [a, b] = xt ? [args[0], args[1]] : [result?.start, result?.end];
          if (a <= 19 && b === 19) s.returnedDraw = end;
        }
        return result;
      };
    }
    const pix = new Uint8Array(4);
    term.onData((bytes) => {
      const s = active;
      assert(s && s.reply === undefined, id + " duplicate or unsolicited report " + JSON.stringify(bytes));
      s.reply = performance.now();
      s.answer = bytes;
    });
    term.onRender((e) => {
      const s = active;
      if (!s || s.done !== undefined || s.reply === undefined || e.start > 19 || e.end !== 19) return;
      s.done = performance.now();
      if (mode === "pixel") {
        // A separate pass reads the WebGL2 buffer inside the render event.
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pix);
        s.pixelAt = performance.now();
        s.pixel = Array.from(pix);
      }
    });
    await new Promise((ok) => term.write("\x1b[?25l", ok));
    await tick();
    await tick();
    return async function measure(chunks, tail, offset, workload, screenKey) {
      const packet = [...chunks, tail.tail];
      const r = await frame();
      await delay(Math.max(0, r + offset - performance.now()));
      const s = (active = { draw: 0, count: 0, queries: [] });
      let f = frame();
      const start = performance.now();
      for (const chunk of packet) term.write(chunk);
      const returned = performance.now();
      assert(s.reply === undefined, id + " synchronous response");
      let frames = 0;
      do {
        await f;
        await after();
        frames++;
        assert(performance.now() - start < 7500, id + " timeout " + workload + " " + JSON.stringify(s));
        if (s.done === undefined) f = frame();
      } while (s.done === undefined);
      active = undefined;
      assert(
        s.answer === "\x1b[20;" + (tail.label.length + 1) + "R",
        id + " wrong cursor: " + JSON.stringify(s.answer),
      );
      assert(
        !lost && !gl.isContextLost() && (xt ? addon._renderer === renderer : term.renderer === renderer),
        id + " lost backend",
      );
      if (mode !== "public")
        assert(
          s.returnedDraw <= s.done && s.returnedDraw >= s.reply && s.count >= 1,
          id + " missing actual render for marker",
        );
      if (s.pixel)
        assert(
          s.pixel[0] === tail.red && s.pixel[1] === 32 && s.pixel[2] === 48 && s.pixel[3] === 255,
          id +
            " " +
            workload +
            " wrong pixel: " +
            s.pixel +
            " expected " +
            tail.red +
            " at " +
            x +
            "," +
            y +
            " of " +
            canvas.width +
            "x" +
            canvas.height,
        );
      const visible = JSON.stringify(visibleCells(term, tail.label));
      screens[screenKey] ??= visible;
      if (visible !== screens[screenKey]) {
        let i = 0;
        while (visible[i] === screens[screenKey][i] && i < visible.length) i++;
        throw Error(
          id +
            " " +
            workload +
            " visible cells disagree at " +
            i +
            " got " +
            visible.slice(i, i + 65) +
            " expected " +
            screens[screenKey].slice(i, i + 65),
        );
      }
      const buf = term.buffer.active;
      assert(
        variant === "nohistory" ? buf.length === 20 : buf.length - 20 >= 100,
        id + " insufficient retained history " + (buf.length - 20),
      );
      if (workload === "styled")
        assert(
          buf
            .getLine(buf.length - 2)
            .getCell(0)
            .isBold(),
          id + " missing bold style",
        );
      const out = {
        id,
        arrival: ms(start - r),
        returned: ms(returned - start),
        reply: ms(s.reply - start),
        submitted: ms(s.done - start),
        frames,
        history: buf.length - 20,
      };
      if (mode !== "public") {
        out.draw = ms(s.draw);
        out.count = s.count;
      }
      if (s.pixel) {
        out.pixel = ms(s.pixelAt - start);
        out.color = s.pixel;
      }
      if (mode === "timers") assert(s.queries.length === s.count, "No GPU measurement for a draw");
      if (s.queries.length) {
        gl.flush();
        for (const q of s.queries) {
          while (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
            assert(performance.now() - start < 10000, id + " GPU timer timeout");
            await tick();
          }
        }
        const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);
        assert(!disjoint, "GPU clock disjoint during the measured burst");
        out.gpuMs = s.queries.reduce((sum, q) => sum + Number(gl.getQueryParameter(q, gl.QUERY_RESULT)) / 1e6, 0);
        assert(Number.isFinite(out.gpuMs) && out.gpuMs > 0, "Invalid elapsed GPU time");
        for (const q of s.queries) gl.deleteQuery(q);
      }
      return out;
    };
  }
  try {
    const measures = [];
    for (const id of ids) measures.push(await mount(id));
    const stamps = [];
    for (let n = 0; n < 9; n++) stamps.push(await frame());
    const interval = stamps
      .slice(1)
      .map((v, i) => v - stamps[i])
      .sort((a, b) => a - b)[4];
    let batch = 0;
    for (const [name, chunks] of Object.entries(cases)) {
      const varied =
        variant === "changing"
          ? chunks.map((chunk) => {
              const d = new window.TextDecoder().decode(chunk);
              // Preserve UTF-8 length, attributes, counts, escapes, cell widths, and cursor position.
              const alt = d
                .replaceAll(
                  "status transfer complete for queued terminal output",
                  "STATUS TRANSFER COMPLETE FOR QUEUED TERMINAL OUTPUT",
                )
                .replaceAll("BATCH_", "batch_")
                .replaceAll("pass", "PASS")
                .replaceAll("WARN", "warn")
                .replaceAll("漢字テキスト 你好世界 日本語の端末", "字漢ストテキ 世界你好 語日本の末端")
                .replaceAll("frame ", "FRAME ")
                .replaceAll(" row ", " ROW ");
              const bytes = new TextEncoder().encode(alt);
              assert(alt !== d && bytes.length === chunk.length, "invalid changed fixture " + name);
              return bytes;
            })
          : null;
      for (let i = -warmups; i < intervals.length; i++) {
        const phase = intervals[(intervals.length + i + round) % intervals.length];
        const triplet = [];
        const tail = burstTail(batch++ % 6);
        const change = varied && (i + round) % 2 !== 0;
        for (const measure of measures)
          triplet.push(
            await measure(change ? varied : chunks, tail, phase * interval, name, change ? name + "-changed" : name),
          );
        if (i >= 0) rows.push({ name, phase, triplet });
      }
    }
    return { screens, rows, renders, interval: ms(interval), digests: window.modules.digests };
  } finally {
    for (const t of terms) t.dispose();
    channel.port1.close();
    channel.port2.close();
  }
}

async function measure({ files, meta }, mode, variant) {
  const records = [];
  const emit = (data) => records.push(JSON.stringify(data));
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    emit({
      mode,
      rounds,
      warmups,
      phases,
      meta,
      ...(variant === "original" ? {} : { variant }),
      inputs,
      tails,
      chromium: browser.version(),
      cpu: cpus()[0].model,
      platform: platform(),
      arch: arch(),
      bun: Bun.version,
    });
    const order = orders(profiles, rounds);
    for (const [round, ids] of order.entries()) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 1300 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text().slice(0, 170));
      });
      await page.route("**/*", (route) => {
        const u = new URL(route.request().url());
        if (u.origin !== "https://bench.test") return route.abort();
        if (u.pathname === "/")
          return route.fulfill({
            contentType: "text/html",
            headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" },
            body:
              '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/term.css"><style>body{margin:0}section{width:' +
              (variant === "equal" ? 720 : 680) +
              "px;height:320px; margin-bottom:22px;position:relative}</style>" +
              ids.map((id) => '<section id="' + id + '"></section>').join(""),
          });
        return files.has(u.pathname) ? route.fulfill(files.get(u.pathname)) : route.abort();
      });
      try {
        await page.goto("https://bench.test/");
        await page.evaluate(observeModules, false);
        const result = await page.evaluate(trial, {
          variant,
          ids,
          mode,
          round,
          warmups,
          intervals: phases,
          wasm: meta.v118.wasm,
        });
        assert.deepEqual(errors, []);
        for (const [k, v] of Object.entries(source[1].screens)) {
          assert.equal(sha(result.screens[k]), v, "published screen hash");
          if (variant === "changing") {
            const orig = JSON.parse(result.screens[k]),
              alt = JSON.parse(result.screens[k + "-changed"]);
            assert(
              orig.every((line, i) => line.join("") !== alt[i].join("")),
              "each content row changes for " + k,
            );
          }
        }
        if (variant === "equal") for (const d of Object.values(result.renders)) assert.deepEqual(d.size, [720, 320]);
        for (const [k, s] of Object.entries(result.screens)) result.screens[k] = sha(s);
        assert.deepEqual(result.digests, [meta.v117.wasm, meta.v118.wasm]);
        emit({ round, ids, ...result });
      } catch (error) {
        console.error("page diagnostics", errors);
        throw error;
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }

  return records.join("\n") + "\n";
}

async function run(dir, tmp) {
  mkdirSync(dir);
  const packs = {
    v117: await published(tmp, "vt117"),
    v118: await published(tmp, "vt118"),
    xterm: await published(tmp, "xterm"),
    addon: await published(tmp, "webgl"),
  };
  const modules = await browserFiles(packs);
  const bundle = await measureXtermWebgl(packs.xterm, packs.addon);
  writeFileSync(join(dir, "bundle.json"), JSON.stringify(bundle, null, 2) + "\n");
  // Keep separate pages and browser processes for the session tests.
  mkdirSync(join(dir, "path"));
  for (let pair = 1; pair <= 6; pair++) {
    const reversed = pair % 2 === 0;
    for (const id of reversed ? ["v118", "v117"] : ["v117", "v118"]) {
      const name = "pair-" + pair + "-" + modules.meta[id].version + ".json";
      console.log(name);
      execFileSync(
        process.execPath,
        ["scripts/bench-path.mjs", "--package", packs[id], "--renderer", "gpu", "--json", join(dir, "path", name)],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
    }
  }
  // Six permutations on fresh pages. Change only one condition per control.
  for (const variant of ["original", "changing", "equal", "nohistory"]) {
    const modes =
      variant === "equal" ? ["timers"] : variant === "nohistory" ? ["public"] : ["public", "trace", "pixel", "timers"];
    const folder = variant === "original" ? dir : join(dir, variant);
    if (folder !== dir) mkdirSync(folder);
    for (const mode of modes) {
      console.log(variant, mode);
      writeFileSync(join(folder, mode + ".jsonl"), await measure(modules, mode, variant));
    }
  }
}

assert.equal(process.argv.length, 3, "Supply one new output directory");
assert.equal(Bun.version, "1.5.0", "Use the release toolchain");
const tmp = mkdtempSync(join(tmpdir(), "vt-webgl-"));
try {
  await run(resolve(process.argv[2]), tmp);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
