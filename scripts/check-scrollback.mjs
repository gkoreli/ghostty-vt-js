// Exercise both renderers with Chromium. Run from the root with bun scripts/check-scrollback.mjs.
import { checkSearch } from "./check-search.mjs";
import { checkLinks } from "./check-links.mjs";
import { checkPointer } from "./check-pointer.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { wasmAsset } from "../packages/ghostty-vt-js/demo/wasm-response.ts";

const pkg = "packages/ghostty-vt-js";
async function bundle(entry) {
  const result = await Bun.build({
    entrypoints: [pkg + "/src/" + entry + "/index.ts"],
    target: "browser",
    metafile: true,
  });
  if (!result.success) throw new AggregateError(result.logs, "Browser build failed");
  const sources = Object.keys(result.metafile.inputs);
  assert.equal(
    sources.some((path) => path.includes("/browser-terminal/gpu/")),
    entry !== "canvas",
  );
  assert.equal(
    sources.some((path) => path.includes("/xterm/")),
    entry === "xterm",
  );
  return result.outputs[0].text();
}
const js = await bundle("browser-terminal");
const compat = await bundle("xterm");
const canvasOnly = await bundle("canvas");
// Exercise the demo response over a real connection. Playwright request interception would bypass HTTP decoding.
async function checkDelivery(browser) {
  const wasm = await Bun.file(pkg + "/wasm/ghostty-vt.wasm").bytes();
  const { path, respond } = wasmAsset(wasm);
  const responses = [];
  const send = (request) => {
    const response = respond(request);
    responses.push({
      status: response.status,
      encoding: response.headers.get("content-encoding"),
      sent: Number(response.headers.get("content-length")),
    });
    return response;
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }),
      "/term.js": () => new Response(js, { headers: { "Content-Type": "text/javascript" } }),
      "/ghostty-vt.wasm": send,
      [path]: send,
    },
  });
  const page = await browser.newPage();
  // Navigate to a different page for each app revision. Only the HTTP cache survives.
  async function visit(asset, revision) {
    await page.goto(server.url.href + "?app=" + revision);
    const result = await page.evaluate(
      async ({ asset, revision }) => {
        const { init, getGhostty, setGhosttyWasmUrl } = await import("/term.js?app=" + revision);
        if (asset) setGhosttyWasmUrl(asset);
        let compiles = 0;
        const compile = WebAssembly.compileStreaming;
        WebAssembly.compileStreaming = (...args) => {
          compiles++;
          return compile(...args);
        };
        try {
          await Promise.all([init(), init()]);
          const url = new URL(asset || "/ghostty-vt.wasm", location.href).href;
          const [timing] = performance.getEntriesByName(url, "resource");
          return {
            compiles,
            version: getGhostty().version,
            encoded: timing.encodedBodySize,
            decoded: timing.decodedBodySize,
          };
        } finally {
          WebAssembly.compileStreaming = compile;
        }
      },
      { asset, revision },
    );
    assert.equal(result.compiles, 1);
    assert.equal(result.decoded, wasm.length);
    assert.ok(result.encoded < result.decoded);
    return result;
  }
  try {
    const first = await visit(null, 1);
    assert.deepEqual(responses, [{ status: 200, encoding: "br", sent: first.encoded }]);
    assert.deepEqual(await visit(null, 2), first);
    assert.equal(responses[1]?.status, 304);
    assert.equal(responses[1]?.sent, 0);
    assert.deepEqual(await visit(path, 3), first);
    assert.deepEqual(await visit(path, 4), first);
    assert.deepEqual(
      responses.map((r) => r.status),
      [200, 304, 200],
    );
    console.log("Chromium WASM delivery", { ...first, responses });
  } finally {
    await page.close();
    server.stop(true);
  }
}

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  await checkDelivery(browser);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("https://terminal.test/**", (route) => {
    switch (new URL(route.request().url()).pathname) {
      case "/":
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><div id="host" style="width:900px;height:480px"></div>',
        });
      case "/term.js":
        return route.fulfill({ contentType: "text/javascript", body: js });
      case "/canvas.js":
        return route.fulfill({ contentType: "text/javascript", body: canvasOnly });
      case "/xterm.js":
        return route.fulfill({ contentType: "text/javascript", body: compat });
      case "/term.wasm":
        return route.fulfill({ path: pkg + "/wasm/ghostty-vt.wasm" });
      default:
        return route.abort();
    }
  });
  await page.goto("https://terminal.test/");
  await page.evaluate(async () => {
    const { init, setGhosttyWasmUrl } = await import("/term.js");
    setGhosttyWasmUrl(new URL("/term.wasm", location.href));
    await init();
  });
  await checkPointer(page);
  const exercise = (renderer) =>
    page.evaluate(async (renderer) => {
      const { Terminal } = await import("/term.js");
      // Count the terminal's frame requests separately from the test clock. Even a
      // callback that skips rendering and issues no GPU draws costs an idle wakeup.
      const raf = window.requestAnimationFrame;
      const tick = raf.bind(window);
      let requests = 0;
      let renders = 0;
      let draws = 0;
      window.requestAnimationFrame = (callback) => {
        requests++;
        return tick(callback);
      };
      const term = new Terminal({
        renderer,
        cols: 80,
        rows: 24,
        cursorBlink: false,
        scrollback: 10000,
        rendererTiming: {
          onFrame() {
            renders++;
          },
        },
      });
      term.open(document.querySelector("#host"));
      const gl = renderer === "gpu" ? document.querySelector("canvas").getContext("webgl2") : null;
      if (renderer === "gpu" && !gl) throw Error("WebGL2 unavailable");
      if (gl) {
        const draw = gl.drawArraysInstanced.bind(gl);
        gl.drawArraysInstanced = (...args) => {
          draws++;
          draw(...args);
        };
      }
      const sample = () => {
        const counts = gl ? { requests, renders, draws } : { requests, renders };
        requests = renders = draws = 0;
        return counts;
      };
      const write = (data) => new Promise((resolve) => term.write(data, resolve));
      const frames = async (n) => {
        for (let i = 0; i < n; i++) await new Promise(tick);
      };
      await write(Array.from({ length: 1000 }, (_, i) => `\x1b[32mtest ${i}\x1b[0m   pass\r\n`).join(""));
      const usage = term.memoryUsage();
      if (!usage.primary.pages || usage.totalBytes !== usage.primary.residentBytes)
        throw Error("Unexpected native page counters");
      // Opening sizes the surface synchronously. The observer has time to report that same box,
      // schedule layout and request another paint. Only the first write should need one.
      await frames(4);
      const initial = sample();
      await frames(60);
      const idleLive = sample();
      term.scrollLines(-100);
      // Allow the transient scrollbar to fade before measuring an unchanged viewport.
      await new Promise((resolve) => setTimeout(resolve, 2400));
      await frames(2);
      const scroll = sample();
      await frames(60);
      const idleHistory = sample();
      // Context restoration invalidates the image even on an otherwise unchanged viewport.
      const extension = gl?.getExtension("WEBGL_lose_context");
      if (extension) {
        const once = (type) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error("Timed out waiting for " + type)), 5000);
            gl.canvas.addEventListener(
              type,
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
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
      await new Promise((resolve) => setTimeout(resolve, 2400));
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

      // A transport can deliver the end of one synchronized update and the beginning
      // of the next together. Check the text submitted by each backend, not just parse callbacks.
      const hold = "\x1b[?2026h",
        release = "\x1b[?2026l";
      const completed = [];
      const listener = term.onRender(() => {
        completed.push(term.buffer.active.getLine(0).translateToString(true));
      });
      // The very first hold can have a visible prefix in the same chunk.
      await write("\x1b[?1049h\x1b[2J\x1b[Hprefix!" + hold + "\rpending");
      await frames(2);
      for (let i = 0; i < 20; i++) {
        await write("\rframe" + String(i).padStart(2, "0") + release + hold + "\rpending");
        await frames(2);
      }
      await write(release);
      await frames(2);
      listener.dispose();
      term.dispose();
      window.requestAnimationFrame = raf;
      return { initial, idleLive, scroll, idleHistory, selection, text, output, live, offset, back, completed };
    }, renderer);
  for (const renderer of ["canvas", "gpu"]) {
    await checkLinks(page, renderer);
    await checkSearch(page, renderer);
    const result = await exercise(renderer);
    console.log("Chromium", browser.version(), renderer, result);
    assert.deepEqual(errors, []);
    assert.equal(result.initial.renders, 1, renderer + " duplicate layout after open");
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
    assert.deepEqual(result.completed, [
      "prefix!",
      ...Array.from({ length: 20 }, (_, i) => "frame" + String(i).padStart(2, "0")),
      "pending",
    ]);
  }

  // An inactive pane still parses output and answers the PTY without a paint surface.
  const exercisePane = (renderer) =>
    page.evaluate(async (renderer) => {
      const fixed = renderer === "canvas-only";
      const { Terminal, init, setGhosttyWasmUrl } = await import(fixed ? "/canvas.js" : "/term.js");
      if (fixed) {
        setGhosttyWasmUrl("/term.wasm");
        await init();
      }
      const host = document.querySelector("#host");
      const { display, height } = host.style;
      const restoreHost = () => Object.assign(host.style, { display, height });
      // Keep Chromium's frame clock running so a hidden document cannot mask stray work.
      const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
      const setPageHidden = (value) => {
        Object.defineProperty(document, "hidden", { configurable: true, value });
        document.dispatchEvent(new Event("visibilitychange"));
      };
      const term = new Terminal({ renderer: fixed ? undefined : renderer, cols: 80, rows: 24, cursorBlink: false });
      const write = (data) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error("Hidden write did not drain")), 3000);
          term.write(data, () => {
            clearTimeout(timer);
            resolve();
          });
        });
      const raf = window.requestAnimationFrame;
      const tick = raf.bind(window);
      const settle = async () => {
        // Layout, ResizeObserver delivery, deferred resize and paint.
        for (let i = 0; i < 4; i++) await new Promise(tick);
      };
      let requests = 0,
        renders = 0,
        parsed = 0;
      const replies = [],
        proposals = [],
        failures = [];
      term.onPtyData((event) => replies.push(event));
      term.onProposal((grid) => proposals.push(grid));
      term.onRendererFailure((error) => failures.push(error));
      term.onRender(() => renders++); // Includes synchronous forced paints.
      term.onWriteParsed(() => parsed++);
      const hiddenWrite = async (data) => {
        await settle();
        requests = parsed = 0;
        await write(data);
        await write("\x1b[6n");
        await settle();
        const canvas = host.querySelector("canvas");
        return {
          requests,
          renders,
          parsed,
          pixels: canvas.width * canvas.height,
          suspended: term.renderer === undefined,
          replies: replies.splice(0),
        };
      };
      const hide = async (collapse, data) => {
        const canvas = host.querySelector("canvas");
        const gl = renderer === "gpu" ? canvas.getContext("webgl2") : null;
        const loss = gl?.getExtension("WEBGL_lose_context");
        if (!canvas.width || !canvas.height || (renderer === "gpu" && (!gl || gl.isContextLost()))) {
          throw Error("Missing live paint surface before hiding");
        }
        const vt = term.wasmTerm;
        const historyRow = vt.getScrollbackLine(0);
        const liveRow = vt.renderState.getRow(0);
        renders = 0;
        collapse();
        await settle();
        // Check before a write can independently invalidate history.
        if (vt.getScrollbackLine(0) === historyRow || vt.renderState.getRow(0) === liveRow) {
          throw Error("Suspension retained decoded rows");
        }
        const sample = await hiddenWrite(data);
        if (canvas.width || canvas.height) throw Error("Hidden canvas retained its backing store");
        if (loss && !gl.isContextLost()) throw Error("Hidden pane retained its WebGL context");
        return sample;
      };
      const reveal = async (show = restoreHost) => {
        renders = 0;
        show();
        await settle();
        const buffer = term.buffer.active;
        const canvas = host.querySelector("canvas");
        return {
          renders,
          pixels: canvas.width * canvas.height,
          backend: term.renderer?.backend,
          canvases: host.querySelectorAll("canvas").length,
          line: buffer.getLine(buffer.length - 1)?.translateToString(true),
        };
      };
      let result;
      window.requestAnimationFrame = (callback) => {
        requests++;
        return tick(callback);
      };
      try {
        host.style.display = "none";
        term.open(host);
        const initialGrid = term.proposal;
        const opened = await hiddenWrite("kept\r\n".repeat(30) + "first");
        const visible = await reveal();
        const grid = term.geometryAuthority.proposal;
        term.select(0, 0, 4);
        await settle();
        const background = await hide(() => setPageHidden(true), "\rsecond");
        const foreground = await reveal(() => setPageHidden(false));
        const hidden = await hide(() => {
          host.style.height = "0px";
        }, "\rlatest");
        // Returning to a tab must leave its collapsed panes asleep.
        setPageHidden(true);
        await settle();
        setPageHidden(false);
        const overlap = await hiddenWrite("\roverlap");
        const collapsedGrid = term.geometryAuthority.proposal;
        const resumed = await reveal();
        result = {
          initialGrid,
          opened,
          visible,
          background,
          foreground,
          hidden,
          overlap,
          resumed,
          grid,
          collapsedGrid,
          proposals,
          failures,
          selection: term.getSelection(),
          history: term.getScrollbackLength(),
        };
      } finally {
        window.requestAnimationFrame = raf;
        if (originalHidden) Object.defineProperty(document, "hidden", originalHidden);
        else delete document.hidden;
        restoreHost();
        term.dispose();
      }
      return { ...result, disposed: !term.renderer && !host.querySelector("canvas") };
    }, renderer);
  for (const renderer of ["canvas", "gpu", "canvas-only"]) {
    const pane = await exercisePane(renderer);
    console.log("Chromium pane", renderer, pane);
    assert.deepEqual(errors, []);
    assert.deepEqual(pane.failures, []);
    assert.deepEqual(pane.initialGrid, { cols: 80, rows: 24 });
    assert.ok([pane.grid, ...pane.proposals].every(({ cols, rows }) => cols > 1 && rows > 1));
    assert.deepEqual(pane.collapsedGrid, pane.grid);
    for (const [phase, col] of [
      ["opened", 6],
      ["background", 7],
      ["hidden", 7],
      ["overlap", 8],
    ]) {
      assert.deepEqual(pane[phase], {
        requests: 0,
        renders: 0,
        parsed: 2,
        pixels: 0,
        suspended: true,
        replies: [{ source: "reply", data: "\x1b[24;" + col + "R" }],
      });
    }
    for (const [phase, text] of [
      ["visible", "first"],
      ["foreground", "second"],
      ["resumed", "overlap"],
    ]) {
      assert.equal(pane[phase].backend, renderer === "gpu" ? "webgl2" : "canvas");
      assert.equal(pane[phase].canvases, 1);
      assert.ok(pane[phase].pixels > 0);
      assert.equal(pane[phase].renders, 1);
      assert.equal(pane[phase].line, text);
    }
    assert.equal(pane.selection, "kept");
    assert.equal(pane.history, 7);
    assert.ok(pane.disposed);
  }

  // Use real browser focus traversal. Synthetic keydown events alone cannot detect an extra tab stop.
  await page.evaluate(async () => {
    const { Terminal } = await import("/term.js");
    const host = document.querySelector("#host");
    host.insertAdjacentHTML("beforebegin", '<button id="before">Before</button>');
    host.insertAdjacentHTML("afterend", '<button id="after">After</button>');
    host.setAttribute("aria-label", "Build output");
    const t = (window.viewer = new Terminal({ rows: 8, cols: 80, disableStdin: true }));
    t.open(host);
    await new Promise((done) => t.write("log\r\n".repeat(40), done));
    document.querySelector("#before").focus();
  });
  const focus = () => page.evaluate(() => document.activeElement.id);
  await page.keyboard.press("Tab");
  assert.equal(await focus(), "host");
  assert.equal(await page.getByRole("textbox", { name: "Build output" }).getAttribute("aria-readonly"), "true");
  await page.keyboard.press("Shift+PageUp");
  assert.equal(await page.evaluate(() => window.viewer.viewportY), 7);
  await page.keyboard.press("PageDown");
  assert.equal(await page.evaluate(() => window.viewer.viewportY), 0);
  await page.keyboard.press("Tab");
  assert.equal(await focus(), "after");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focus(), "host");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focus(), "before");
  const viewer = await page.evaluate(() => {
    const t = window.viewer;
    const host = t.element;
    t.options.disableStdin = false;
    const writable = !t.textarea.readOnly && host.isContentEditable;
    t.textarea.focus();
    t.options.disableStdin = true;
    const locked = t.textarea.readOnly && !host.isContentEditable && document.activeElement === host;
    t.dispose();
    delete window.viewer;
    document.querySelector("#before").remove();
    document.querySelector("#after").remove();
    return {
      writable,
      locked,
      label: host.getAttribute("aria-label"),
      tab: host.getAttribute("tabindex"),
      readOnly: host.getAttribute("aria-readonly"),
    };
  });
  assert.deepEqual(viewer, { writable: true, locked: true, label: "Build output", tab: null, readOnly: null });

  // A standalone log viewer, then an interactive terminal. Use only the migration entry point.
  const log = await page.evaluate(async () => {
    const { Terminal, FitAddon, setGhosttyWasmUrl } = await import("/xterm.js");
    setGhosttyWasmUrl(new URL("/term.wasm", location.href));
    const host = document.querySelector("#host");
    const t = new Terminal({ disableStdin: true, convertEol: true });
    const fit = new FitAddon();
    const data = [],
      binary = [];
    t.loadAddon(fit);
    t.onData((value) => data.push(value));
    t.onBinary((value) => binary.push(value));
    try {
      await t.open(host);
      fit.fit();
      const painted = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("Missing parsed or painted notification")), 3000);
        t.onWriteParsed(() =>
          t.onRender(({ start, end }) => {
            if (start <= 1 && end >= 1) {
              clearTimeout(timer);
              resolve();
            }
          }),
        );
      });
      t.write(new TextEncoder().encode("first\nsecond\x1b[6n"));
      await painted;
      const line = t.buffer.active.getLine(1).translateToString(true);
      t.select(0, 1, 6);
      const selection = t.getSelection();
      t.clearSelection();
      t.options.disableStdin = false;
      await new Promise((resolve) => t.write("\x1b[?1000h", resolve));
      const canvas = host.querySelector("canvas");
      const rect = canvas.getBoundingClientRect();
      for (const type of ["mousedown", "mouseup"]) {
        canvas.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            button: 0,
            clientX: rect.left + 42,
            clientY: rect.top + 42,
          }),
        );
      }
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaMode: 1,
          deltaY: 3,
          clientX: rect.left + 42,
          clientY: rect.top + 42,
        }),
      );
      return {
        line,
        selection,
        data,
        bytes: binary.map((s) => s.length),
        fits: t.cols === fit.proposeDimensions().cols && t.rows === fit.proposeDimensions().rows,
      };
    } finally {
      t.dispose();
    }
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(log, { line: "second", selection: "second", data: [], bytes: [6, 6, 18], fits: true });
} finally {
  await browser.close();
}
