// Exercise both renderers with Chromium. Run from the root with bun scripts/check-scrollback.mjs.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const pkg = "packages/ghostty-vt-js";
async function bundle(entry) {
  const result = await Bun.build({ entrypoints: [pkg + "/src/" + entry + "/index.ts"], target: "browser" });
  if (!result.success) throw new AggregateError(result.logs, "Browser build failed");
  return result.outputs[0].text();
}
const js = await bundle("browser-terminal");
const compat = await bundle("xterm");
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://terminal.test/**", route => {
    switch (new URL(route.request().url()).pathname) {
      case "/": return route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="host" style="width:900px;height:480px"></div>' });
      case "/term.js": return route.fulfill({ contentType: "text/javascript", body: js });
      case "/xterm.js": return route.fulfill({ contentType: "text/javascript", body: compat });
      case "/term.wasm": return route.fulfill({ path: pkg + "/wasm/ghostty-vt.wasm" });
      default: return route.abort();
    }
  });
  await page.goto("https://terminal.test/");
  await page.evaluate(async () => {
    const { init, setGhosttyWasmUrl } = await import("/term.js");
    setGhosttyWasmUrl(new URL("/term.wasm", location.href));
    await init();
  });
  const exercise = renderer => page.evaluate(async renderer => {
    const { Terminal } = await import("/term.js");
    // Count the terminal's frame requests separately from the test clock. Even a
    // callback that skips rendering and issues no GPU draws costs an idle wakeup.
    const raf = window.requestAnimationFrame;
    const tick = raf.bind(window);
    let requests = 0;
    let renders = 0;
    let draws = 0;
    window.requestAnimationFrame = callback => { requests++; return tick(callback); };
    const term = new Terminal({
      renderer, cols: 80, rows: 24, cursorBlink: false, scrollback: 10000,
      rendererTiming: { onFrame() { renders++; } },
    });
    term.open(document.querySelector("#host"));
    const gl = renderer === "gpu" ? document.querySelector("canvas").getContext("webgl2") : null;
    if (renderer === "gpu" && !gl) throw Error("WebGL2 unavailable");
    if (gl) {
      const draw = gl.drawArraysInstanced.bind(gl);
      gl.drawArraysInstanced = (...args) => { draws++; draw(...args); };
    }
    const sample = () => {
      const counts = gl ? { requests, renders, draws } : { requests, renders };
      requests = renders = draws = 0;
      return counts;
    };
    const write = data => new Promise(resolve => term.write(data, resolve));
    const frames = async n => {
      for (let i = 0; i < n; i++) await new Promise(tick);
    };
    await write(Array.from({ length: 1000 }, (_, i) => `\x1b[32mtest ${i}\x1b[0m   pass\r\n`).join(""));
    await frames(3);
    sample();
    await frames(60);
    const idleLive = sample();
    term.scrollLines(-100);
    // Allow the transient scrollbar to fade before measuring an unchanged viewport.
    await new Promise(resolve => setTimeout(resolve, 2400));
    await frames(2);
    const scroll = sample();
    await frames(60);
    const idleHistory = sample();
    // Context restoration invalidates the image even on an otherwise unchanged viewport.
    const extension = gl?.getExtension("WEBGL_lose_context");
    if (extension) {
      const once = type => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("Timed out waiting for " + type)), 5000);
        gl.canvas.addEventListener(type, () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      const lost = once("webglcontextlost");
      extension.loseContext();
      await lost;
      await frames(2);
      const restored = once("webglcontextrestored");
      extension.restoreContext();
      await restored;
      await frames(3);
      if (!draws || gl.getError() !== gl.NO_ERROR) throw Error("Failed to redraw history after context restoration");
      sample();
      await frames(5);
      if (requests || renders || draws) throw Error("Restored view did not settle");
    }
    term.select(0, term.getScrollbackLength() - 100, 4);
    await frames(3);
    const selection = sample();
    const text = term.getSelection();
    term.clearSelection();
    await frames(3);
    // Update a visible live row without moving the viewport or growing history.
    term.scrollLines(99);
    await new Promise(resolve => setTimeout(resolve, 2400));
    await frames(2);
    sample();
    await write("\x1b[Hupdated");
    await frames(3);
    const output = sample();
    const live = term.buffer.active.getLine(term.getScrollbackLength()).translateToString(true);
    const offset = term.viewportY;
    term.scrollToBottom();
    await frames(3);
    const back = sample();
    term.dispose();
    window.requestAnimationFrame = raf;
    return { idleLive, scroll, idleHistory, selection, text, output, live, offset, back };
  }, renderer);
  for (const renderer of ["canvas", "gpu"]) {
    const result = await exercise(renderer);
    console.log("Chromium", browser.version(), renderer, result);
    assert.deepEqual(errors, []);
    for (const metric of Object.keys(result.idleLive)) {
      assert.equal(result.idleLive[metric], 0, `${renderer} idle live screen ${metric}`);
      assert.equal(result.idleHistory[metric], 0, `${renderer} idle scrollback ${metric}`);
      for (const action of ["scroll", "selection", "output", "back"]) {
        assert.ok(result[action][metric] > 0, `${renderer} ${action} should trigger ${metric}`);
      }
    }
    assert.equal(result.text, "test");
    assert.equal(result.offset, 1);
    assert.match(result.live, /^updated/);
  }

  // A standalone log viewer, then an interactive terminal. Use only the migration entry point.
  const log = await page.evaluate(async () => {
    const { Terminal, FitAddon, setGhosttyWasmUrl } = await import("/xterm.js");
    setGhosttyWasmUrl(new URL("/term.wasm", location.href));
    const host = document.querySelector("#host");
    const t = new Terminal({ disableStdin: true, convertEol: true });
    const fit = new FitAddon();
    const data = [], binary = [];
    t.loadAddon(fit);
    t.onData(value => data.push(value));
    t.onBinary(value => binary.push(value));
    try {
      await t.open(host);
      fit.fit();
      const painted = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("Missing parsed or painted notification")), 3000);
        t.onWriteParsed(() => t.onRender(({ start, end }) => {
          if (start <= 1 && end >= 1) { clearTimeout(timer); resolve(); }
        }));
      });
      t.write(new TextEncoder().encode("first\nsecond\x1b[6n"));
      await painted;
      const line = t.buffer.active.getLine(1).translateToString(true);
      t.select(0, 1, 6);
      const selection = t.getSelection();
      t.clearSelection();
      t.options.disableStdin = false;
      await new Promise(resolve => t.write("\x1b[?1000h", resolve));
      const canvas = host.querySelector("canvas");
      const rect = canvas.getBoundingClientRect();
      for (const type of ["mousedown", "mouseup"]) {
        canvas.dispatchEvent(new MouseEvent(type, {
          bubbles: true, button: 0, clientX: rect.left + 42, clientY: rect.top + 42,
        }));
      }
      return { line, selection, data, bytes: binary.map(s => s.length),
        fits: t.cols === fit.proposeDimensions().cols && t.rows === fit.proposeDimensions().rows };
    } finally { t.dispose(); }
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(log, { line: "second", selection: "second", data: [], bytes: [6, 6], fits: true });
} finally {
  await browser.close();
}
