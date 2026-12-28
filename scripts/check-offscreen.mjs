// Run from the repository root with bun scripts/check-offscreen.mjs [chromium|firefox|webkit].
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, firefox, webkit } from "playwright";
import { checkOffscreenStreams } from "./check-offscreen-streams.mjs";

const engines = { chromium, firefox, webkit };
const [engine = "chromium", extra] = process.argv.slice(2);
assert(extra === undefined && Object.hasOwn(engines, engine), "Choose chromium, firefox or webkit");

const pkg = "packages/ghostty-vt-js";
const entry = resolve(pkg, "check-offscreen.ts");
const built = await Bun.build({
  entrypoints: [entry],
  target: "browser",
  files: {
    [entry]: `export { init, Terminal } from "./src/browser-terminal/index.ts";
      export { WEBGL2_CONTEXT_LOSS_TIMEOUT_MS } from "./src/browser-terminal/gpu/core/webgl2-renderer.ts";`,
  },
});
if (!built.success) throw new AggregateError(built.logs, "Browser build failed");
const module = await built.outputs[0].text();
const html = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; background: #2d3540; }
  .pane { position: absolute; top: 0; width: 320px; height: 160px; }
  #plain { left: 0; } #offscreen { left: 400px; }
</style><div id="plain" class="pane"></div><div id="offscreen" class="pane"></div>`;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  routes: {
    "/": () => new Response(html, { headers: { "Content-Type": "text/html" } }),
    "/terminal.js": () => new Response(module, { headers: { "Content-Type": "text/javascript" } }),
    "/ghostty-vt.wasm": () => new Response(Bun.file(pkg + "/wasm/ghostty-vt.wasm")),
    "/favicon.ico": () => new Response(null, { status: 204 }),
  },
});

async function initialize() {
  const { init, Terminal, WEBGL2_CONTEXT_LOSS_TIMEOUT_MS: lossTimeout } = await import("/terminal.js");
  await init();
  const verify = (ok, description) => {
    if (!ok) throw Error(description);
  };
  const tick = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const settle = async () => {
    for (let i = 0; i < 3; i++) await tick();
  };
  const until = async (condition, description) => {
    const end = performance.now() + 5000;
    while (!condition() && performance.now() < end) await tick();
    verify(condition(), description);
  };
  const mount = (id, options = {}) => {
    const host = document.getElementById(id);
    const terminal = new Terminal({
      cols: 24,
      rows: 8,
      fontFamily: "monospace",
      fontSize: 14,
      cursorBlink: false,
      cursorStyle: "bar",
      theme: { background: "#172633", foreground: "#f9e7b5", cursor: "#fff060", selectionBackground: "#534bd0" },
      ...options,
    });
    const pane = { host, terminal, renders: 0, parsed: 0, failures: [], replies: [] };
    terminal.onRender(() => pane.renders++);
    terminal.onWriteParsed(() => pane.parsed++);
    terminal.onRendererFailure((failure) => pane.failures.push(failure));
    terminal.onData((data) => pane.replies.push(data));
    terminal.open(host);
    return pane;
  };
  const write = (pane, text) => new Promise((resolve) => pane.terminal.write(text, resolve));
  const context = ({ terminal }) => {
    const { renderer } = terminal;
    return (renderer.offscreenCanvas ?? renderer.getCanvas()).getContext("webgl2");
  };
  const lose = ({ terminal }) => {
    const gl = context({ terminal });
    const loss = gl.getExtension("WEBGL_lose_context");
    verify(loss, "Need WEBGL_lose_context to exercise actual context loss");
    const event = new Promise((resolve) => gl.canvas.addEventListener("webglcontextlost", resolve, { once: true }));
    loss.loseContext();
    return { gl, loss, event };
  };
  window.check = { verify, mount, write, context, lose, settle, until, lossTimeout };
}

async function capture(page, expected, { compare = true, idle = false } = {}) {
  // A submitted surface can take another rendering opportunity to reach a screenshot.
  // Require the exact image without forcing a draw or sending more terminal output.
  const renders = () => page.evaluate(() => [window.check.plain.renders, window.check.offscreen.renders]);
  let before;
  let failure;
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.evaluate(() => window.check.settle());
    if (idle && before === undefined) before = await renders();
    const png = (await page.screenshot({ timeout: 3000 })).toString("base64");
    failure = await page.evaluate(
      async ({ png, expected, compare }) => {
        const { plain, offscreen } = window.check;
        const image = new window.Image();
        image.src = "data:image/png;base64," + png;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        const scale = image.width / window.innerWidth;
        const pixel = (value) => Math.round(value * scale);
        const region = ({ host }) => {
          const box = host.getBoundingClientRect();
          return ctx.getImageData(pixel(box.x), pixel(box.y), pixel(box.width), pixel(box.height)).data;
        };
        const cell = offscreen.terminal.cellClientRect(0, 0);
        const mark = ctx.getImageData(pixel(cell.left + cell.width / 2), pixel(cell.top + cell.height / 2), 1, 1).data;
        if (!expected.every((value, i) => Math.abs(value - mark[i]) <= 2)) return `Wrong presented marker ${[...mark]}`;
        if (!compare) return null;
        const a = region(plain);
        const b = region(offscreen);
        if (a.length !== b.length) return "The presented canvas dimensions differ";
        const first = a.findIndex((value, i) => value !== b[i]);
        if (first === -1) return null;
        const at = first - (first % 4);
        return `The presented canvases differ at pixel ${at / 4}: ${[...a.slice(at, at + 4)]} vs ${[...b.slice(at, at + 4)]}`;
      },
      { png, expected, compare },
    );
    if (!failure) {
      if (idle) assert.deepEqual(await renders(), before, "A pane drew another frame while waiting for presentation");
      return attempt + 1;
    }
  }
  throw Error(failure);
}

const paint = (rgb) => `\x1b[H\x1b[48;2;${rgb.join(";")}m    \x1b[0m\x1b[2;1Hselect a→b 字\x1b[3;7H`;
const red = [208, 32, 80];
const green = [32, 184, 96];
const blue = [48, 88, 216];

async function checkPixelsAndLifecycle(page, dpr, resizeOnly = false) {
  const support = await page.evaluate(
    async ({ text, dpr }) => {
      const { mount, write, verify, until } = window.check;
      const plain = (window.check.plain = mount("plain"));
      verify(plain.terminal.renderer.backend === "webgl2", "This run requires a WebGL2-capable browser");
      verify(window.devicePixelRatio === dpr, "The browser did not use the requested DPR");
      const probe = document.createElement("canvas");
      let gl;
      try {
        gl = probe.transferControlToOffscreen?.().getContext("webgl2");
      } catch {
        // Some engines offer transfers without WebGL2 on the transferred surface.
      }
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      const offscreen = (window.check.offscreen = mount("offscreen", { offscreenCanvas: true }));
      const renderer = offscreen.terminal.renderer;
      verify(Boolean(renderer.offscreenCanvas) === Boolean(gl), "The selected surface does not match browser support");
      if (gl) {
        const surface = renderer.offscreenCanvas;
        verify(
          surface instanceof window.OffscreenCanvas && surface.getContext("webgl2"),
          "Missing real OffscreenCanvas WebGL2",
        );
        verify(renderer.getCanvas() === offscreen.host.querySelector("canvas"), "Wrong DOM placeholder");
      }
      const panes = [plain, offscreen];
      const painted = panes.map((pane) => pane.renders);
      await Promise.all(panes.map((pane) => write(pane, text)));
      await until(() => panes.every((pane, i) => pane.renders > painted[i]), "The first write did not submit a frame");
      return Boolean(gl);
    },
    { text: paint(red), dpr },
  );
  await capture(page, red, { compare: support });
  if (!support) return { support };

  await page.evaluate(async (dpr) => {
    const { plain, offscreen, until } = window.check;
    const panes = [plain, offscreen];
    for (const { terminal, host } of panes) {
      host.style.width = "360px";
      host.style.height = "192px";
      terminal.resize(26, 9);
    }
    await until(
      () =>
        panes.every(({ terminal }) => {
          const r = terminal.renderer;
          const backing = r.offscreenCanvas ?? r.getCanvas();
          return backing.width === 360 * dpr && backing.height === 192 * dpr;
        }),
      "The resized backing did not reach the geometry owner's dimensions",
    );
  }, dpr);
  const resizeCaptures = await capture(page, red, { idle: true });
  await page.evaluate(async () => {
    const { offscreen, verify } = window.check;
    const { renders, parsed } = offscreen;
    const raf = window.requestAnimationFrame;
    let requests = 0;
    window.requestAnimationFrame = (callback) => {
      requests++;
      return raf.call(window, callback);
    };
    try {
      // Inspect idle frames using the original window API and send no more terminal output.
      for (let i = 0; i < 6; i++) await new Promise((resolve) => raf.call(window, resolve));
      verify(
        requests === 0 && offscreen.renders === renders && offscreen.parsed === parsed,
        "The resize follow-up kept requesting paints",
      );
    } finally {
      window.requestAnimationFrame = raf;
    }
  });
  if (resizeOnly) return { support, resizeCaptures };

  await page.evaluate(() => {
    const { plain, offscreen, verify } = window.check;
    for (const { terminal } of [plain, offscreen]) {
      terminal.select(0, 1, 6);
      verify(terminal.getSelection() === "select", "Selection lost after resize");
    }
  });
  await capture(page, red);

  await page.evaluate(async (text) => {
    const { plain, offscreen, write, until } = window.check;
    const panes = [plain, offscreen];
    const parsed = panes.map((pane) => pane.parsed);
    // Keep the safety timeout out of a pixel comparison that crosses the Playwright connection.
    // Animation callbacks still run, so the completed prefix can be drawn during the hold.
    const raf = window.requestAnimationFrame;
    const stamp = performance.now();
    window.check.restoreAnimationTime = () => {
      window.requestAnimationFrame = raf;
    };
    window.requestAnimationFrame = (callback) => raf.call(window, () => callback(stamp));
    await Promise.all(panes.map((pane) => write(pane, "\x1b[?2026h" + text)));
    await until(() => panes.every((pane, i) => pane.parsed > parsed[i]), "Held output did not parse");
  }, paint(green));
  try {
    await capture(page, red);
  } finally {
    await page.evaluate(() => window.check.restoreAnimationTime());
  }
  await page.evaluate(async () => {
    const { plain, offscreen, write, until, verify } = window.check;
    const panes = [plain, offscreen];
    const painted = panes.map((pane) => pane.renders);
    await Promise.all(panes.map((pane) => write(pane, "\x1b[?2026l\x1b[6n")));
    await until(() => panes.every((pane, i) => pane.renders > painted[i]), "Released output did not paint");
    verify(
      panes.every((pane) => pane.replies.at(-1) === "\x1b[3;7R"),
      "A cursor reply changed",
    );
    const { terminal } = offscreen;
    const backing = terminal.renderer.offscreenCanvas;
    verify(backing.width === 450 && backing.height === 240, "Wrong backing size at fractional DPR");
  });
  await capture(page, green);

  await page.evaluate(async () => {
    const { plain, offscreen, settle, verify } = window.check;
    plain.terminal.clearSelection();
    const { terminal } = offscreen;
    terminal.clearSelection();
    terminal.focus();
    const input = offscreen.host.querySelector("textarea");
    input.dispatchEvent(new window.CompositionEvent("compositionstart", { data: "あ", bubbles: true }));
    await settle();
    const caret = terminal.cellClientRect(6, 2);
    const box = input.getBoundingClientRect();
    verify(
      Math.abs(box.left - caret.left) < 0.2 && Math.abs(box.top - caret.top) < 0.2,
      "IME lost the cursor position",
    );
    input.dispatchEvent(new window.CompositionEvent("compositionend", { data: "", bubbles: true }));
    terminal.blur();
  });

  await page.evaluate(async (text) => {
    const { plain, offscreen, write, context, until, verify } = window.check;
    const t = offscreen.terminal;
    const old = t.renderer.getCanvas();
    const backing = t.renderer.offscreenCanvas;
    const gl = context(offscreen);
    const canLose = gl.getExtension("WEBGL_lose_context");
    offscreen.host.style.display = "none";
    await until(() => !offscreen.terminal.renderer, "Hidden pane retained its renderer");
    verify(!old.isConnected && backing.width === 0 && backing.height === 0, "Hidden pane retained its surface");
    if (canLose) verify(gl.isContextLost(), "Hidden pane retained its context");
    await Promise.all([write(plain, text), write(offscreen, text)]);
    const before = offscreen.renders;
    offscreen.host.style.display = "";
    await until(
      () => t.renderer?.offscreenCanvas && offscreen.renders > before,
      "The remounted OffscreenCanvas did not submit a frame",
    );
    verify(t.renderer.getCanvas() !== old && t.renderer.offscreenCanvas !== backing, "Reveal reused a retired canvas");
  }, paint(blue));
  await capture(page, blue);

  await page.evaluate(async (text) => {
    const { offscreen, lose, write, until, verify } = window.check;
    const t = offscreen.terminal;
    const placeholder = t.renderer.getCanvas();
    const { event } = lose(offscreen);
    await event;
    await until(() => t.renderer?.backend === "canvas", "Auto did not switch to Canvas after actual context loss");
    verify(t.renderer.getCanvas() !== placeholder && !placeholder.isConnected, "Auto reused a transferred placeholder");
    await write(offscreen, text);
  }, paint(red));
  await capture(page, red, { compare: false });
  return { support, resizeCaptures };
}

// Defer the window callbacks so the normal asynchronous writer always gets
// to finish first. A host overlay must be able to read that completed output.
async function checkOverlayOrder(page) {
  await page.evaluate(async () => {
    const { mount, settle, write, verify } = window.check;
    for (const change of ["search", "composition", "replacement"]) {
      const { terminal, host } = mount("offscreen", { offscreenCanvas: true });
      await settle();
      const old = terminal.renderer.offscreenCanvas;
      verify(old, "Missing transferred surface");
      const request = window.requestAnimationFrame;
      const cancel = window.cancelAnimationFrame;
      const batch = new Map();
      let next = 0;
      try {
        window.requestAnimationFrame = (fn) => {
          batch.set(++next, fn);
          return next;
        };
        window.cancelAnimationFrame = (id) => batch.delete(id);
        const done = write({ terminal }, "needle");
        let seen;
        window.requestAnimationFrame(() => {
          seen = terminal.buffer.active.getLine(0).translateToString(true);
        });
        if (change === "search") terminal.search("needle");
        else if (change === "composition") {
          terminal.focus();
          host
            .querySelector("textarea")
            .dispatchEvent(new window.CompositionEvent("compositionstart", { data: "あ", bubbles: true }));
        } else {
          terminal.options.theme = { background: "rgba(17,24,42,0.5)" };
          verify(
            terminal.renderer.offscreenCanvas && terminal.renderer.offscreenCanvas !== old,
            "The transparent theme must replace the opaque surface",
          );
        }
        await done;
        const stamp = performance.now();
        for (const [key, fn] of [...batch]) if (batch.delete(key)) fn(stamp);
        verify(seen === "needle", "Stale host overlay after " + change);
      } finally {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        terminal.dispose();
      }
    }
  });
}

async function checkAcquisitionFailures(page, support) {
  await page.evaluate(
    async ({ support, text }) => {
      const { mount, verify, write, until } = window.check;
      const html = window.HTMLCanvasElement.prototype;
      const original = Object.getOwnPropertyDescriptor(html, "transferControlToOffscreen");
      const offscreen = window.OffscreenCanvas?.prototype;
      const getContext = offscreen?.getContext;
      for (const failure of support ? ["missing", "transfer", "acquire", "acquire-throws"] : ["missing"]) {
        let attempted = false;
        let acquired = false;
        let placeholder;
        let backing;
        let pane;
        try {
          Object.defineProperty(html, "transferControlToOffscreen", {
            configurable: true,
            value:
              failure === "missing"
                ? undefined
                : function () {
                    attempted = true;
                    if (failure === "transfer") throw Error("Injected transfer failure");
                    placeholder = this;
                    backing = original.value.call(this);
                    return backing;
                  },
          });
          if (offscreen)
            offscreen.getContext = function (type, options) {
              if (this !== backing || type !== "webgl2") return getContext.call(this, type, options);
              acquired = true;
              if (failure === "acquire-throws") throw Error("Injected acquisition failure");
              return null;
            };
          pane = mount("offscreen", { offscreenCanvas: true });
          const { renderer } = pane.terminal;
          verify(failure === "missing" || attempted, "The forced transfer branch did not run");
          verify(!failure.startsWith("acquire") || acquired, "The forced acquisition branch did not run");
          verify(
            !renderer.offscreenCanvas && ["webgl2", "canvas"].includes(renderer.backend),
            "No ordinary fallback surface",
          );
          verify(
            !placeholder || (renderer.getCanvas() !== placeholder && !placeholder.isConnected),
            "Fallback reused the placeholder",
          );
          verify(pane.host.querySelectorAll("canvas").length === 1, "Fallback leaked an element");
          const before = pane.renders;
          await write(pane, text);
          await until(() => pane.renders > before, "The fallback surface did not paint a write");
        } finally {
          if (original) Object.defineProperty(html, "transferControlToOffscreen", original);
          else Reflect.deleteProperty(html, "transferControlToOffscreen");
          if (offscreen) offscreen.getContext = getContext;
          pane?.terminal.dispose();
        }
        verify(!pane.host.querySelector("canvas"), "Disposed terminal left a canvas");
      }
    },
    { support, text: paint(red) },
  );
}

async function checkExplicitRecovery(page) {
  await page.evaluate(
    async ({ before, after }) => {
      const { mount, write, lose, until, settle, verify } = window.check;
      const plain = (window.check.plain = mount("plain"));
      const offscreen = (window.check.offscreen = mount("offscreen", { renderer: "gpu", offscreenCanvas: true }));
      const t = offscreen.terminal;
      const surface = t.renderer.offscreenCanvas;
      verify(surface, "Explicit GPU did not select OffscreenCanvas");
      await Promise.all([write(plain, before), write(offscreen, before)]);
      await settle();
      const old = t.renderer.getCanvas();
      const count = offscreen.renders;
      const { gl, loss, event } = lose(offscreen);
      await event;
      verify(gl.isContextLost() && t.renderer.getCanvas() === old, "Explicit GPU discarded its lost surface");
      await Promise.all([write(plain, after), write(offscreen, after)]);
      plain.terminal.options.fontSize = t.options.fontSize = 15;
      verify(count === offscreen.renders, "A lost context acknowledged a paint");
      loss.restoreContext();
      await until(
        () => !gl.isContextLost() && offscreen.renders > count,
        "Restored surface did not repaint pending output",
      );
      verify(t.renderer.getCanvas() === old && t.renderer.offscreenCanvas === surface, "Recovery replaced the surface");
      verify(offscreen.failures.length === 0, "Recoverable context loss reported a failure");
    },
    { before: paint(red), after: paint(green) },
  );
  await capture(page, green);

  await page.evaluate(async () => {
    const { offscreen, lose, until, verify, lossTimeout } = window.check;
    const timeout = window.setTimeout;
    let spedUp = 0;
    const placeholder = offscreen.terminal.renderer.getCanvas();
    const backing = offscreen.terminal.renderer.offscreenCanvas;
    try {
      // Exercise the real watchdog and loss event without waiting ten seconds per browser.
      window.setTimeout = (action, delay, ...args) => {
        if (delay !== lossTimeout) return timeout(action, delay, ...args);
        spedUp++;
        return timeout(action, 10, ...args);
      };
      const { event } = lose(offscreen);
      await event;
      await until(() => offscreen.failures.length !== 0, "Explicit GPU did not report the loss timeout");
      verify(spedUp === 1 && offscreen.failures[0].reason === "context-loss-timeout", "Wrong watchdog result");
      verify(offscreen.terminal.renderer.getCanvas() === placeholder, "Explicit GPU fell back after timeout");
    } finally {
      window.setTimeout = timeout;
      offscreen.terminal.dispose();
    }
    verify(
      !placeholder.isConnected && backing.width === 0 && backing.height === 0,
      "Disposal retained the GPU surface",
    );
  });
}

let browser;
try {
  browser = await engines[engine].launch({
    executablePath: process.env[`PLAYWRIGHT_${engine.toUpperCase()}_EXECUTABLE`],
  });
  const withPage = async (check, deviceScaleFactor = 1.25) => {
    const page = await browser.newPage({ viewport: { width: 800, height: 240 }, deviceScaleFactor });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.goto(server.url.href);
      await page.evaluate(initialize);
      const result = await check(page);
      assert.deepEqual(errors, []);
      return result;
    } finally {
      await page.close();
    }
  };
  const fractional = await withPage((page) => checkPixelsAndLifecycle(page, 1.25));
  await withPage((page) => checkAcquisitionFailures(page, fractional.support));
  if (fractional.support) {
    const whole = await withPage((page) => checkPixelsAndLifecycle(page, 1, true), 1);
    assert(whole.support, "Transferred WebGL2 disappeared at DPR 1");
    await withPage(checkExplicitRecovery);
    await withPage(checkOverlayOrder);
    await withPage(checkOffscreenStreams);
    console.log(`${engine} matched all seven final panes and 672 cursor replies per surface mode`);
    console.log(`${engine} ${browser.version()} passed OffscreenCanvas pixels, resize, holds, fallback and recovery`);
    console.log(`  Resize captures at DPR 1 and 1.25: ${whole.resizeCaptures}, ${fractional.resizeCaptures}`);
  } else {
    console.log(`${engine} ${browser.version()} passed fallback because transferred WebGL2 is unavailable`);
  }
} finally {
  await browser?.close();
  server.stop(true);
}
