// Runs only in the benchmark tab. No library-specific drawing callbacks
// or polling of the terminal while input is in flight.
import { profiles, grid, workloadNames } from "./profiles.mjs";
import { corpora, label, marker, report } from "./fixtures.mjs";
import * as library from "../terminal.js";

const id = new URL(location.href).searchParams.get("profile");
const { pkg, backend } = profiles[id];
// Only the surface-placement control can select a different WebGL2 target
// for the six neighbors. Both options use the same unmodified root bundle.
const sideTarget = new URL(location.href).searchParams.get("sideTarget");
const paneSurfaces = id === "offscreen" || sideTarget === "offscreen" ? new WeakSet() : undefined;
const isWterm = pkg === "wterm";
const xt = pkg === "xterm";
const keys = [],
  incoming = [],
  errors = [];
const now = () => performance.now();
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let active;
let socket;
let lost = false;
const query = location.search.includes("query");
document.addEventListener("keydown", (e) => keys.push({ key: e.key, trusted: e.isTrusted, at: now() }), true);
const verify = (ok, msg) => {
  if (!ok) throw Error(msg);
};
function output(s) {
  if (active) {
    const at = now();
    if (s !== report || active.answer !== undefined)
      errors.push("Invalid or duplicate cursor response " + JSON.stringify(s));
    active.answer = at;
  } else if (query && s.startsWith("\x1b[")) {
    socket.send(s);
  } else if (/^[apsut]$/.test(s) || s === " ") {
    const key = keys.at(-1);
    if (!key?.trusted || key.key !== s || key.emitted !== undefined) errors.push("Unexpected keyboard input");
    else key.emitted = now();
    socket.send(s);
  } else errors.push("Unsolicited terminal response " + JSON.stringify(s));
}

async function open(host, cols, rows, small = false, index = 0) {
  const fontSize = small ? 9 : 14;
  const opts = { cols, rows, cursorBlink: false };
  // Only the mixed-pane diagnostic forces a renderer on the root import.
  const params = new URL(location.href).searchParams;
  const choice = params.get(small ? "neighbors" : "foreground");
  const offscreen = (small && sideTarget ? sideTarget : id) === "offscreen";
  const contexts = id === "vt" && params.has("contexts");
  const forceCanvas =
    id === "vt" && (choice === "canvas" || (contexts && small && choice !== "rgba" && index >= Number(choice)));
  if (forceCanvas) opts.renderer = "canvas";
  if (offscreen) opts.offscreenCanvas = true;
  // Use only public options. Opening on a translucent theme allocates an
  // alpha channel. All panes return to the same opaque theme before input.
  if (contexts) opts.theme = { background: choice === "rgba" ? "#00000080" : "#000000" };
  let term, addon;
  if (isWterm) {
    host.style.setProperty("--term-font-family", "monospace");
    host.style.setProperty("--term-font-size", fontSize + "px");
    term = new library.WTerm(host, {
      ...opts,
      autoResize: false,
      scrollbackLines: 1000,
      ...(id === "wgpu" ? { renderer: "webgl" } : {}),
      onData: output,
    });
    await term.init();
  } else {
    term = new library.Terminal({
      ...opts,
      scrollback: 1000,
      fontFamily: "monospace",
      fontSize,
      ...(xt ? { allowProposedApi: true } : {}),
    });
    term.open(host);
    if (contexts) term.options.theme = { background: "#000000" };
    if (id === "addon") {
      addon = new library.WebglAddon();
      addon.onContextLoss(() => {
        lost = true;
      });
      term.loadAddon(addon);
    }
    term.onData(output);
  }
  let surface;
  if (offscreen) {
    surface = term.renderer.offscreenCanvas;
    verify(
      typeof window.OffscreenCanvas === "function" && surface instanceof window.OffscreenCanvas,
      "OffscreenCanvas transfer or WebGL2 setup failed",
    );
    verify(!paneSurfaces.has(surface), "Panes share an OffscreenCanvas");
    paneSurfaces.add(surface);
    surface.addEventListener("webglcontextlost", () => errors.push("Lost OffscreenCanvas WebGL2 context"));
  }
  const status = () => {
    verify(term.cols === cols && term.rows === rows, "Wrong terminal geometry");
    const actual = isWterm
      ? term.renderer.gpuShown
        ? "webgl2"
        : "dom"
      : xt
        ? addon
          ? !lost && addon._renderer?._gl && !addon._renderer._gl.isContextLost()
            ? "webgl2"
            : "lost"
          : host.querySelector(".xterm-rows")
            ? "dom"
            : "unknown"
        : pkg === "coder"
          ? host.querySelector("canvas")?.getContext("2d")
            ? "canvas"
            : "unknown"
          : term.renderer.backend;
    const expected = forceCanvas ? "canvas" : backend;
    verify(actual === expected && !lost, "Expected " + expected + ", got " + actual);
    if (pkg === "vt118")
      verify(
        term.options.renderer === (id === "canvas" || forceCanvas ? "canvas" : "auto"),
        "Unexpected renderer preference",
      );
    if (!offscreen && pkg === "vt118") verify(!term.renderer.offscreenCanvas, "Expected direct WebGL2 or Canvas");
    const el = isWterm ? host : host.querySelector(actual === "dom" ? ".xterm-rows" : "canvas");
    const box = el?.getBoundingClientRect();
    verify(
      box?.width > 100 &&
        box.height > 40 &&
        box.left >= 0 &&
        box.top >= 0 &&
        box.right <= window.innerWidth + 1 &&
        box.bottom <= window.innerHeight + 1,
      "Clipped or missing terminal " + JSON.stringify(box),
    );
    let gl, gpu, offscreenView;
    if (offscreen) {
      verify(
        el instanceof window.HTMLCanvasElement && term.renderer.offscreenCanvas === surface,
        "Missing HTML canvas placeholder or original OffscreenCanvas",
      );
      gl = surface.getContext("webgl2");
      verify(
        gl instanceof window.WebGL2RenderingContext && gl.canvas === surface,
        "Missing OffscreenCanvas WebGL2 context",
      );
      const { width, height } = surface;
      const { drawingBufferWidth, drawingBufferHeight } = gl;
      const contextLost = gl.isContextLost();
      const dpr = window.devicePixelRatio;
      verify(!contextLost, "Lost OffscreenCanvas WebGL2 context");
      verify(
        width === Math.round(box.width * dpr) &&
          height === Math.round(box.height * dpr) &&
          drawingBufferWidth === width &&
          drawingBufferHeight === height,
        "OffscreenCanvas backing pixels disagree with its HTML placeholder",
      );
      offscreenView = { width, height, drawingBufferWidth, drawingBufferHeight, contextLost };
    }
    if (actual === "webgl2" && !small && !isWterm) {
      gl ??= addon ? addon._renderer._gl : el.getContext("webgl2");
      verify(gl && !gl.isContextLost(), "Lost WebGL2 context");
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      gpu = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    }
    const alpha = contexts && actual === "webgl2" ? el.getContext("webgl2").getContextAttributes().alpha : undefined;
    if (contexts) verify(term.options.theme.background === "#000000", "Incorrect final pane theme");
    return {
      backend: actual,
      cols,
      rows,
      pixels: [Math.round(box.width), Math.round(box.height)],
      gpu,
      alpha,
      ...(offscreenView ? { offscreen: offscreenView } : {}),
    };
  };
  return { term, status };
}

if (library.init) await library.init();
const side = new URL(location.href).searchParams.has("side");
const main = side ? null : await open(document.querySelector("#terminal"), grid.cols, grid.rows);
const term = main?.term;
term?.focus();
if (side) {
  document.querySelector("#terminal").remove();
  document.querySelector("#panes").style.top = "0";
}
const others = [];
const settle = async () => {
  await frame();
  await frame();
  await frame();
};
const utf = new TextEncoder();
async function sha(s) {
  const hash = await window.crypto.subtle.digest("SHA-256", utf.encode(JSON.stringify(s)));
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
}
function row(y, terminal = term) {
  const buf = isWterm ? null : terminal.buffer.active;
  const line = buf?.getLine(buf.length - terminal.rows + y);
  return Array.from({ length: terminal.cols }, (_, x) => {
    if (isWterm) {
      const c = terminal.bridge.getCell(y, x);
      if (c.width === 0) return null;
      return c.chars || String.fromCodePoint(c.char || 32);
    }
    const c = line?.getCell(x);
    verify(c, "Missing cell");
    return c.getWidth() === 0 ? null : c.getChars() || " ";
  });
}
async function check(last, content = false) {
  verify(!errors.length, errors.join(", "));
  const text = row(19).join("");
  verify(
    text === " ".repeat(65) + label(last) + " ".repeat(6),
    "Bad terminal marker " + JSON.stringify(text) + " expecting " + label(last),
  );
  const cur = isWterm ? term.bridge.getCursor() : { row: term.buffer.active.cursorY, col: term.buffer.active.cursorX };
  verify(cur.row === 19 && cur.col === 74, "Incorrect cursor " + JSON.stringify(cur));
  const history = isWterm ? term.bridge.getScrollbackCount() : term.buffer.active.length - grid.rows;
  const screen = content ? await sha(Array.from({ length: 19 }, (_, y) => row(y))) : undefined;
  return { history, screen };
}
const round = (x) => Math.round(x * 1000) / 1000;

// No screencast, no renderer instrumentation. Schedule the writes at each
// phase of a measured frame and wait for the application-visible cursor report.
async function direct({ block, small, alternate }) {
  const bodies = corpora();
  const inAlt = () => (isWterm ? term.bridge.usingAltScreen() : term.buffer.active.type === "alternate");
  if (alternate) {
    term.write("\x1b[?1049h");
    await settle();
    verify(inAlt(), "Failed to enter alternate screen");
  }
  const frames = [];
  for (let i = 0; i < 9; i++) frames.push(await frame());
  const interval = frames
    .slice(1)
    .map((at, i) => at - frames[i])
    .sort((a, b) => a - b)[4];
  const samples = [];
  const screens = {};
  for (let j = 0; j < 4; j++) {
    const name = workloadNames[(block + j) % 4];
    for (let k = -2; k < (small ? 2 : 8); k++) {
      const serial = 50 + j * 20 + k;
      const phase = (k + block + 8) % 8;
      const parts = [...bodies[name], new Uint8Array([13, 10, ...marker(serial, true)])];
      const stamp = await frame();
      await delay(Math.max(0, stamp + (interval * phase) / 8 - now()));
      active = {};
      const start = now();
      for (const part of parts) term.write(part);
      const returned = now();
      for (let n = 0; active.answer === undefined && n < 90; n++) await frame();
      verify(active.answer !== undefined, "Missing DSR for " + name);
      const answer = active.answer;
      await frame();
      active = undefined;
      const { history, screen } = await check(serial, true);
      if (alternate) verify(inAlt() && history === 0, "Unexpected alternate-screen history");
      screens[name] ??= screen;
      verify(screens[name] === screen, "Changed visible rows for " + name);
      if (k >= 0)
        samples.push({
          name,
          phase,
          arrival: round(start - stamp),
          returned: round(returned - start),
          reply: round(answer - start),
          history,
        });
    }
  }
  const view = main.status();
  if (alternate) {
    term.write("\x1b[?1049l");
    await settle();
    const depth = isWterm ? term.bridge.getScrollbackCount() : term.buffer.active.length - grid.rows;
    verify(!inAlt() && depth === 0, "Primary screen changed during alternate-screen control");
  }
  return {
    interval: round(interval),
    samples,
    screens,
    view,
    ...(alternate ? { primaryDepth: 0 } : {}),
  };
}

async function neighbors() {
  for (let n = 0; n < 6; n++) {
    const el = document.createElement("div");
    el.className = "small";
    document.querySelector("#panes").append(el);
    const pane = await open(el, 50, 10, true, n);
    pane.term.write("\x1b[?25lReady");
    others.push(pane);
  }
  term?.focus();
  await settle();
}
async function finish() {
  await settle();
  return {
    keys,
    incoming,
    errors,
    view: main?.status(),
    panes: others.map((o) => ({ ...o.status(), first: row(0, o.term).join("").slice(0, 4) })),
  };
}
async function state(last, group) {
  await settle();
  const checked = await check(last, workloadNames.includes(group));
  const serial = String(last).padStart(4, "0");
  if (["quiet", "busy", "neighbors", "warm"].includes(group))
    verify(row(18).join("").trimEnd() === "$ a " + serial, "Echo is missing");
  if (group === "busy") checked.first = row(0).join("").slice(0, 4);
  if (group.startsWith("stream"))
    verify(
      row(0)
        .join("")
        .startsWith(serial + " task "),
      "Stale update",
    );
  return { ...checked, view: main.status() };
}
let ticks;
function startMonitor() {
  ticks = [];
  const tick = (stamp) => {
    if (!ticks) return;
    ticks.push(stamp);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
async function endMonitor() {
  const stamps = ticks;
  ticks = null;
  await settle();
  if (paneSurfaces) {
    main?.status();
    for (const pane of others) pane.status();
  }
  return {
    stamps,
    panes: others.map((o) => row(0, o.term).join("").slice(0, 4)),
    messages: incoming.length,
    errors,
    // CDP samples the parent. These same-origin frames can have different time origins.
    offset: performance.timeOrigin - window.parent.performance.timeOrigin,
    receipts: incoming.slice(-120),
  };
}
window.study = { direct, finish, state, settle, neighbors, startMonitor, endMonitor };
if (location.search.includes("proof")) window.study.inspect = { term, row, others };
if (location.search.includes("socket")) {
  const addressed = location.search.includes("addressed");
  socket = new WebSocket("ws://" + location.host + new URL("pty", location.href).pathname);
  socket.binaryType = "arraybuffer";
  socket.onmessage = (e) => {
    const bytes = new Uint8Array(e.data);
    const begin = now();
    const multi = others.length && bytes[0] === 0;
    if (multi && addressed) others[bytes[1]].term.write(bytes.subarray(2));
    else if (multi) for (const pane of others) pane.term.write(bytes.subarray(1));
    else term.write(bytes);
    incoming.push([bytes.length, round(begin), round(now()), Number(Boolean(multi))]);
  };
  socket.onerror = () => errors.push("WebSocket error");
}
