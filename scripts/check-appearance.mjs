// How a terminal looks can change while it runs: another theme, a background the page shows through, a web font that
// loads late. Reads the pixels in Chromium, with both renderers. Run from the root with bun scripts/check-appearance.mjs.
// Use --atlas chromium|firefox|webkit to exercise glyph storage, interrupted frames and recovery in one engine.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, firefox, webkit } from "playwright";

const { values } = parseArgs({ options: { atlas: { type: "string" } } });
const engine = values.atlas ?? "chromium";
const engines = { chromium, firefox, webkit };
assert(Object.hasOwn(engines, engine), "Choose chromium, firefox or webkit");

const pkg = resolve("packages/ghostty-vt-js");
const entry = join(pkg, "check-appearance.ts");
const built = await Bun.build({
  entrypoints: [entry],
  target: "browser",
  files: {
    [entry]: `export { init, Terminal } from "./src/browser-terminal/index.ts";
      export { WebGl2RendererCore } from "./src/browser-terminal/gpu/core/webgl2-renderer.ts";
      export { GpuFrame } from "./src/browser-terminal/gpu/core/frame.ts";
      export { AtlasTexture, AtlasStorageError } from "./src/browser-terminal/gpu/core/atlas-texture.ts";`,
  },
});
if (!built.success) throw new AggregateError(built.logs, "Browser build failed");
const script = await built.outputs[0].text();
/** A font of the machine, served as a web font. */
const font = [
  "/System/Library/Fonts/Supplemental/Courier New.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
].find(existsSync);
assert(font || values.atlas, "The appearance check needs a TrueType font of the system");

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  routes: {
    "/": () =>
      new Response(
        `<!doctype html><style>@font-face { font-family: Late; src: url(/late.ttf); size-adjust: 200%; } body { margin: 0; background: #ff0000; }</style><div id="terminal" style="width:400px;height:200px"></div>`,
        { headers: { "Content-Type": "text/html" } },
      ),
    "/terminal.js": () => new Response(script, { headers: { "Content-Type": "text/javascript" } }),
    "/ghostty-vt.wasm": () => new Response(Bun.file(join(pkg, "wasm/ghostty-vt.wasm"))),
    "/late.ttf": async () => {
      if (!font) return new Response(null, { status: 404 });
      await Bun.sleep(400);
      return new Response(Bun.file(font));
    },
    "/favicon.ico": () => new Response(null, { status: 204 }),
  },
});

const browser = await engines[engine].launch({
  executablePath: process.env["PLAYWRIGHT_" + engine.toUpperCase() + "_EXECUTABLE"],
});
async function open(renderer, options = {}) {
  const page = await browser.newPage();
  await page.goto(server.url.href);
  await page.evaluate(
    async ({ renderer, options }) => {
      const { init, Terminal } = await import("/terminal.js");
      await init();
      // A steady bar, so that the cursor covers no cell.
      const terminal = (window.terminal = new Terminal({ renderer, cursorStyle: "bar", ...options }));
      terminal.open(document.getElementById("terminal"));
      terminal.applyGeometry(terminal.proposal);
      await new Promise((written) =>
        terminal.write("\x1b[?25l\x1b[41m  \x1b[44m  \x1b[48;2;0;200;0m  \x1b[0m  \r\n", written),
      );
    },
    { renderer, options },
  );
  const read = async () => {
    await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
    const png = (await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 200 } })).toString("base64");
    /** The middle of cells 1, 3, 5 and 7, whose backgrounds are red, blue, one of the program's own and the default, and the rim. */
    return page.evaluate(async (png) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context.drawImage(image, 0, 0);
      const at = (x, y) => [...context.getImageData(Math.round(x), Math.round(y), 1, 1).data.subarray(0, 3)].join(",");
      const cell = (column) => {
        const { left, top, height } = window.terminal.cellClientRect(column, 0);
        return at(left, top + height / 2);
      };
      return [cell(1), cell(3), cell(5), cell(7), at(1, 1), at(398, 198)].join(" ");
    }, png);
  };
  return {
    page,
    read,
    set: (options) =>
      page.evaluate((options) => {
        Object.assign(window.terminal.options, options);
      }, options),
    backend: () => page.evaluate(() => window.terminal.rendererBackend ?? window.terminal.renderer?.backend),
  };
}
const PLAIN = { background: "#102030", red: "#800000", blue: "#000080" };
const pixels = (red, blue, background) => `${red} ${blue} 0,200,0 ${background} ${background} ${background}`;

const checks = {
  async "hidden cursors keep the input ready for focus, composition and the local menu"(renderer) {
    const { page } = await open(renderer, { cursorBlink: false });
    try {
      const positions = await page.evaluate(async () => {
        const t = window.terminal;
        const input = t.textarea;
        const results = [];
        const at = (x, y) => {
          const rect = input.getBoundingClientRect();
          const cell = t.cellClientRect(x, y);
          if (Math.abs(rect.left - cell.left) > 0.1 || Math.abs(rect.top - cell.top) > 0.1)
            throw Error("Input did not follow the cursor");
          results.push(x + "," + y);
        };
        const move = async (n) => {
          await new Promise((done) => t.write("\x1b[2;" + n + "H", done));
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        };
        t.blur();
        let moves = 0;
        const changes = new window.MutationObserver((records) => (moves += records.length));
        changes.observe(input, { attributes: true, attributeFilter: ["style"] });
        await move(7);
        await move(11);
        if (moves) throw Error("Idle input moved in the background");
        changes.disconnect();
        input.focus();
        at(10, 1);
        await move(9);
        at(8, 1);
        for (const type of ["compositionstart", "compositionupdate"])
          input.dispatchEvent(new window.CompositionEvent(type, { data: "あ", bubbles: true }));
        await move(6);
        at(5, 1);
        input.dispatchEvent(new window.CompositionEvent("compositionend", { data: "", bubbles: true }));
        input.blur();
        await move(12);
        const menu = new MouseEvent("contextmenu", { clientX: 70, clientY: 80, bubbles: true, cancelable: true });
        t.element.querySelector("canvas").dispatchEvent(menu);
        await move(14);
        if (input.style.left !== "70px" || input.style.top !== "80px") throw Error("Output moved the menu");
        document.dispatchEvent(new MouseEvent("click"));
        at(13, 1);
        const menuAtCursor = () => t.element.querySelector("canvas").dispatchEvent(menu);
        await new Promise((done) => t.write("\x1b[2;1Hcopy", done));
        t.select(0, 1, 4);
        menuAtCursor();
        const data = new window.DataTransfer();
        input.dispatchEvent(
          new window.ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }),
        );
        if (data.getData("text/plain") !== "copy") throw Error("Menu lost the selection");
        await move(8);
        at(7, 1);
        menuAtCursor();
        const pasted = [];
        const listener = t.onData((s) => pasted.push(s));
        data.setData("text/plain", "pasted");
        input.dispatchEvent(
          new window.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
        );
        await move(7);
        at(6, 1);
        listener.dispose();
        if (pasted.join("") !== "pasted") throw Error("Menu changed the paste");
        // A menu can interrupt an existing composition. The next event need not be compositionstart.
        input.dispatchEvent(new window.CompositionEvent("compositionstart", { data: "あ", bubbles: true }));
        menuAtCursor();
        await move(9);
        input.dispatchEvent(new window.CompositionEvent("compositionupdate", { data: "い", bubbles: true }));
        document.dispatchEvent(new MouseEvent("click"));
        at(8, 1);
        menuAtCursor();
        await move(10);
        t.element.dispatchEvent(new window.CompositionEvent("compositionend", { data: "", bubbles: true }));
        document.dispatchEvent(new MouseEvent("click"));
        at(9, 1);
        input.blur();
        await move(16);
        t.focus();
        at(15, 1);
        return results.join(" ");
      });
      return [positions, "10,1 8,1 5,1 13,1 7,1 6,1 8,1 9,1 15,1"];
    } finally {
      await page.close();
    }
  },
  async "a steady cursor moves, hides and returns without any cell writes"(renderer) {
    const matched = [];
    for (const cursorStyle of ["block", "bar", "underline"]) {
      const { page } = await open(renderer, { cursorStyle, cursorBlink: false, theme: PLAIN });
      try {
        const picture = async (command) => {
          await page.evaluate(async (command) => {
            await new Promise((done) => window.terminal.write(command, done));
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          }, command);
          return page.screenshot({ clip: { x: 0, y: 0, width: 180, height: 90 } });
        };
        const hidden = await picture("\x1b[2;4H");
        const left = await picture("\x1b[?25h");
        const right = await picture("\x1b[2;9H");
        const moved = !hidden.equals(left) && !left.equals(right) && !right.equals(hidden);
        const erased = hidden.equals(await picture("\x1b[?25l"));
        const restored = left.equals(await picture("\x1b[2;4H\x1b[?25h"));
        if (moved && erased && restored) matched.push(cursorStyle);
      } finally {
        await page.close();
      }
    }
    return [matched.join(" "), "block bar underline"];
  },
  async "another theme recolors what is on the screen, and not the program's own colors"(renderer) {
    const { read, set } = await open(renderer, { theme: PLAIN });
    const before = await read();
    await set({ theme: { background: "#e0e0e0", red: "#ff8080", blue: "#8080ff" } });
    return [
      `${before} | ${await read()}`,
      `${pixels("128,0,0", "0,0,128", "16,32,48")} | ${pixels("255,128,128", "128,128,255", "224,224,224")}`,
    ];
  },
  async "the page shows through a transparent background, and through nothing else"(renderer) {
    const { read } = await open(renderer, { theme: { ...PLAIN, background: "rgba(0, 0, 255, 0.2)" } });
    return [await read(), pixels("128,0,0", "0,0,128", "204,0,51")];
  },
  async "the program's background stays solid even when its RGB matches the translucent theme"(renderer) {
    const { read } = await open(renderer, { theme: { ...PLAIN, background: "rgba(0, 200, 0, 0.2)", blue: "#00c800" } });
    return [await read(), pixels("128,0,0", "0,200,0", "204,40,0")];
  },
  async "a background becomes transparent and solid again"(renderer) {
    const { read, set, backend } = await open(renderer, { theme: PLAIN });
    const before = await backend();
    await set({ theme: { ...PLAIN, background: "#00000000" } });
    const through = await read();
    await set({ theme: PLAIN });
    return [
      `${through} | ${await read()} ${await backend()}`,
      `${pixels("128,0,0", "0,0,128", "255,0,0")} | ${pixels("128,0,0", "0,0,128", "16,32,48")} ${before}`,
    ];
  },
  async "a web font that loads late is measured and drawn"(renderer) {
    const { page, read } = await open(renderer, { theme: PLAIN, fontFamily: "Late, monospace" });
    const width = () => page.evaluate(() => window.terminal.cellClientRect(0, 0).width);
    const before = await width();
    await page.evaluate(
      () =>
        new Promise((proposed) =>
          window.terminal.onProposal((grid) => {
            window.terminal.applyGeometry(grid);
            proposed();
          }),
        ),
    );
    const after = await width();
    return [`${after > before * 1.5} ${await read()}`, `true ${pixels("128,0,0", "0,0,128", "16,32,48")}`];
  },
};

// Inject allocation failures on a live context. The terminal must retry on an idle page,
// keep acknowledging PTY queries, and emit render events only for completed images.
async function checkStorageFailure() {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(server.url.href);
    const run = (renderer, failures) =>
      page.evaluate(
        async ({ renderer, failures }) => {
          const { init, Terminal } = await import("/terminal.js");
          await init();
          const proto = window.WebGL2RenderingContext.prototype;
          const allocate = proto.texStorage3D;
          const getError = proto.getError;
          const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          const settle = async () => {
            for (let i = 0; i < 6; i++) await frame();
          };
          const t = new Terminal({ renderer, cols: 20, rows: 4, cursorBlink: false });
          const replies = [],
            reports = [],
            paints = [];
          const write = (data) => new Promise((done) => t.write(data, done));
          let allocations = 0;
          let blocked = null;
          try {
            t.open(document.getElementById("terminal"));
            await settle();
            if (t.renderer.backend !== "webgl2") throw Error("No WebGL2 context");
            t.onData((s) => replies.push(s));
            t.onRender(() => paints.push(t.renderer.backend));
            t.onRendererFailure((e) => reports.push(e.reason));
            proto.texStorage3D = function (...args) {
              if (++allocations <= failures) blocked = this;
              else allocate.apply(this, args);
            };
            proto.getError = function () {
              if (blocked !== this) return getError.call(this);
              blocked = null;
              return this.OUT_OF_MEMORY;
            };
            await write("\x1b[?25l\x1b[Htest\x1b[6n");
            await settle();
            const first = { backend: t.renderer.backend, allocations, reports: [...reports], paints: [...paints] };
            await write("!\x1b[6n");
            await settle();
            return {
              first,
              allocations,
              reports,
              paints,
              replies,
              text: t.buffer.active.getLine(0).translateToString(true),
            };
          } finally {
            proto.getError = getError;
            proto.texStorage3D = allocate;
            t.dispose();
          }
        },
        { renderer, failures },
      );
    for (const [renderer, failures] of [
      ["auto", 1],
      ["auto", 2],
      ["gpu", 2],
    ]) {
      const result = await run(renderer, failures);
      const exhausted = failures === 2;
      const explicit = renderer === "gpu";
      const backend = exhausted && !explicit ? "canvas" : "webgl2";
      const reports = explicit ? ["glyph-storage"] : [];
      const paints = explicit ? [] : [backend];
      assert.deepEqual(result, {
        first: { backend, allocations: 2, reports, paints },
        allocations: explicit ? 3 : 2,
        reports,
        paints: [...paints, backend],
        replies: ["\x1b[1;5R", "\x1b[1;6R"],
        text: "test!",
      });
    }
    assert.deepEqual(errors, []);
    console.log("ok   gpu: retry and report failed glyph allocations without losing terminal state");
  } finally {
    await page.close();
  }
}

// Exercise the real WebGL copy with known RGBA values, including colored glyphs with partial coverage.
// This runs outside timing. A framebuffer readback can stall the pipeline.
async function checkAtlasGrowth() {
  const page = await browser.newPage();
  try {
    await page.goto(server.url.href);
    const pixels = await page.evaluate(async () => {
      const { AtlasTexture } = await import("/terminal.js");
      const gl = document.createElement("canvas").getContext("webgl2");
      const texture = new AtlasTexture(gl, 2, 4);
      const write = (page, x, y, pixels) => {
        if (!texture.upload([{ kind: "write", page, x, y, width: 1, height: 1, pixels: Uint8Array.from(pixels) }]))
          throw Error("Could not copy the first page");
        return gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY);
      };
      const first = write(0, 1, 0, [17, 230, 65, 91]);
      write(0, 0, 1, [55, 95, 35, 0]);
      const grown = write(1, 0, 1, [220, 120, 40, 255]);
      if (first === grown || gl.isTexture(first) || gl.getParameter(gl.READ_FRAMEBUFFER_BINDING))
        throw Error("Atlas growth retained a resource");
      if (write(3, 0, 0, [66, 90, 210, 3]) !== grown) throw Error("Unexpected second allocation");
      const read = gl.createFramebuffer();
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
      const rows = [];
      for (let layer = 0; layer < 4; layer++) {
        gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, grown, 0, layer);
        const bytes = new Uint8Array(16);
        gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        rows.push([...bytes]);
      }
      gl.deleteFramebuffer(read);
      texture.dispose();
      if (gl.getError() !== gl.NO_ERROR) throw Error("WebGL error during atlas growth");
      return rows;
    });
    const expected = Array.from({ length: 4 }, () => Array(16).fill(0));
    expected[0].splice(4, 4, 17, 230, 65, 91);
    expected[0].splice(8, 4, 55, 95, 35, 0);
    expected[1].splice(8, 4, 220, 120, 40, 255);
    expected[3].splice(0, 4, 66, 90, 210, 3);
    assert.deepEqual(pixels, expected);
    console.log("ok   gpu: growing the glyph texture preserves every page and its transparent padding");
  } finally {
    await page.close();
  }
}

// A readback before the browser composites the canvas can compare every byte of two real GPU images.
async function checkAtlasPressure(translucent) {
  const page = await browser.newPage();
  try {
    await page.goto(server.url.href);
    await page.evaluate(async (translucent) => {
      const { WebGl2RendererCore, GpuFrame, AtlasStorageError } = await import("/terminal.js");
      const width = 240,
        height = 90;
      const geometry = {
        deviceWidth: width,
        deviceHeight: height,
        cssWidth: width,
        cssHeight: height,
        devicePixelRatio: 1,
        gridCssWidth: width,
        gridCssHeight: height,
        gridOriginX: 0,
        gridOriginY: 0,
        cellWidth: 12,
        cellHeight: 18,
        baseline: 14,
      };
      const frame = new GpuFrame();
      frame.ensureSize(20, 5);
      frame.backgroundOpacity = translucent ? 0.37 : 1;
      frame.defaultBackground = 0xff003366;
      frame.foregrounds.fill(0xff44aaff);
      frame.backgrounds.fill(frame.defaultBackground);
      for (let i = 0; i < 94; i++) frame.codepoints[i] = 33 + i;
      frame.selection = { start: { x: 6, y: 1 }, end: { x: 10, y: 2 }, rectangle: false };
      frame.cursor = { x: 10, y: 3, visible: true };
      const view = {
        viewportY: 0,
        scrollbackLength: 0,
        scrollbarOpacity: 0,
        cursorVisible: true,
        cursorStyle: "bar",
        hoveredHyperlinkId: 0,
        hoveredLinkRange: { startX: 4, startY: 0, endX: 6, endY: 0 },
      };
      const build = (atlasPageSize) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const gl = canvas.getContext("webgl2", { antialias: false, alpha: translucent });
        const core = new WebGl2RendererCore(canvas, gl, {
          geometry,
          fontFamily: "monospace",
          fontSize: 14,
          atlasPages: 2,
          atlasPageSize,
        });
        const read = () => {
          const rgba = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
          if (gl.getError() !== gl.NO_ERROR || !rgba.some((v) => v !== 0 && v !== 255)) throw Error("Empty GPU image");
          return rgba;
        };
        const draw = () => {
          if (!core.render(frame, view)) throw Error("Missing pressure frame");
          if (core.splitGlyphs !== (atlasPageSize === 32)) throw Error("Unexpected atlas capacity");
          return read();
        };
        return { gl, core, read, draw };
      };
      const small = build(32),
        roomy = build(512);
      for (const row of [0, 2, 4]) {
        frame.dirtyRows[row] = 1;
        frame.codepoints[20 * row + 16] = 70 + row;
        const actual = small.draw(),
          expected = roomy.draw();
        const difference = expected.findIndex((byte, i) => byte !== actual[i]);
        if (difference !== -1) throw Error("Atlas pressure changed byte " + difference);
        frame.beginWrite(false, false);
      }
      // Interrupt a genuine split after one batch has reached WebGL. Stay in the same
      // JavaScript task so the default drawing buffer has not been discarded by composition.
      const { core, gl } = small;
      const before = small.read();
      const submit = gl.drawArraysInstanced.bind(gl);
      const readError = gl.getError.bind(gl);
      let glyphBatches = 0,
        pending = false;
      gl.drawArraysInstanced = (...args) => {
        submit(...args);
        if (gl.getParameter(gl.CURRENT_PROGRAM) === core.glyphProgram) {
          glyphBatches++;
          // Exercise a concurrent driver error on one of the two surfaces.
          if (translucent) pending = true;
        }
      };
      gl.getError = () => {
        if (!pending) return readError();
        pending = false;
        return gl.OUT_OF_MEMORY;
      };
      const scratch = core.atlas.rasterizer.context;
      scratch.isContextLost = () => glyphBatches > 0;
      frame.foregrounds.fill(0xffaa33cc);
      frame.dirtyRows.fill(1);
      let failed = false;
      try {
        core.render(frame, view);
      } catch (e) {
        if (!(e instanceof AtlasStorageError)) throw e;
        failed = true;
      } finally {
        delete scratch.isContextLost;
        gl.drawArraysInstanced = submit;
        delete gl.getError;
      }
      if (!failed || glyphBatches !== 1) throw Error("The test did not interrupt the second glyph batch");
      if (pending) throw Error("An interrupted batch passed its driver error to the retry");
      if (gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) || gl.getParameter(gl.READ_FRAMEBUFFER_BINDING))
        throw Error("Interrupted render retained a framebuffer");
      const interrupted = small.read();
      if (before.some((v, i) => v !== interrupted[i])) throw Error("A failed batch replaced the last complete image");
      const expected = roomy.draw();
      frame.beginWrite(false, false);
      const recovered = small.draw();
      if (expected.some((v, i) => v !== recovered[i])) throw Error("Recovery lost the pending image");
      core.dispose();
      roomy.core.dispose();
    }, translucent);
    console.log("ok   gpu: a frame larger than the atlas retains every pixel through edits, failure and retry", {
      translucent,
    });
  } finally {
    await page.close();
  }
}

async function checkAppearance() {
  const failed = [];
  await Promise.all(
    ["gpu", "canvas"].flatMap((renderer) =>
      Object.entries(checks).map(async ([name, check]) => {
        const [actual, expected] = await check(renderer);
        const ok = actual === expected;
        if (!ok) failed.push(name);
        console.log(`${ok ? "ok  " : "FAIL"} ${renderer}: ${name}${ok ? "" : `: ${actual}, not ${expected}`}`);
      }),
    ),
  );
  assert.deepEqual(failed, []);
}

try {
  await checkAtlasGrowth();
  await checkAtlasPressure(false);
  await checkAtlasPressure(true);
  await checkStorageFailure();
  if (!values.atlas) await checkAppearance();
} finally {
  await browser.close();
  server.stop(true);
}
