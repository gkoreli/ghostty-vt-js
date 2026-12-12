// Exercise the real WebGL2 adapter with Chromium. Run from the root with bun scripts/check-scrollback.mjs.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const pkg = "packages/ghostty-vt-js";
const bundle = await Bun.build({ entrypoints: [pkg + "/src/browser-terminal/index.ts"], target: "browser" });
if (!bundle.success) throw new AggregateError(bundle.logs, "Browser build failed");
const js = await bundle.outputs[0].text();
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://terminal.test/**", route => {
    switch (new URL(route.request().url()).pathname) {
      case "/": return route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="host" style="width:900px;height:480px"></div>' });
      case "/term.js": return route.fulfill({ contentType: "text/javascript", body: js });
      case "/term.wasm": return route.fulfill({ path: pkg + "/wasm/ghostty-vt.wasm" });
      default: return route.abort();
    }
  });
  await page.goto("https://terminal.test/");
  const result = await page.evaluate(async () => {
    const { init, setGhosttyWasmUrl, Terminal } = await import("/term.js");
    setGhosttyWasmUrl(new URL("/term.wasm", location.href));
    await init();
    const term = new Terminal({ renderer: "gpu", cols: 80, rows: 24, cursorBlink: false, scrollback: 10000 });
    term.open(document.querySelector("#host"));
    const gl = document.querySelector("canvas").getContext("webgl2");
    if (!gl) throw Error("WebGL2 unavailable");
    let draws = 0;
    const draw = gl.drawArraysInstanced.bind(gl);
    gl.drawArraysInstanced = (...args) => { draws++; draw(...args); };
    const write = data => new Promise(resolve => term.write(data, resolve));
    const frames = async n => {
      for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
    };
    await write(Array.from({ length: 1000 }, (_, i) => `\x1b[32mtest ${i}\x1b[0m   pass\r\n`).join(""));
    await frames(3);
    draws = 0;
    term.scrollLines(-100);
    // Allow the transient scrollbar to fade before measuring an unchanged viewport.
    await new Promise(resolve => setTimeout(resolve, 2400));
    await frames(2);
    const scroll = draws;
    draws = 0;
    await frames(60);
    const idle = draws;
    draws = 0;
    // Context restoration invalidates the image even on an otherwise unchanged viewport.
    const extension = gl.getExtension("WEBGL_lose_context");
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
      draws = 0;
      await frames(5);
      if (draws) throw Error("Restored view did not settle");
    }
    term.select(0, term.getScrollbackLength() - 100, 4);
    await frames(3);
    const selection = draws;
    const text = term.getSelection();
    term.clearSelection();
    await frames(3);
    // Update a visible live row without moving the viewport or growing history.
    term.scrollLines(99);
    await new Promise(resolve => setTimeout(resolve, 2400));
    await frames(2);
    draws = 0;
    await write("\x1b[Hupdated");
    await frames(3);
    const output = draws;
    const live = term.buffer.active.getLine(term.getScrollbackLength()).translateToString(true);
    const offset = term.viewportY;
    draws = 0;
    term.scrollToBottom();
    await frames(3);
    const back = draws;
    term.dispose();
    return { scroll, idle, selection, text, output, live, offset, back };
  });
  console.log("Chromium", browser.version(), result);
  assert.deepEqual(errors, []);
  assert.ok(result.scroll > 0);
  assert.equal(result.idle, 0);
  assert.equal(result.text, "test");
  assert.ok(result.selection > 0);
  assert.equal(result.offset, 1);
  assert.ok(result.output > 0);
  assert.match(result.live, /^updated/);
  assert.ok(result.back > 0);
} finally {
  await browser.close();
}
