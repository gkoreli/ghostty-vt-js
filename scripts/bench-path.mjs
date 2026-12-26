// The path a person sees, in Chromium: a key press through a real session host and back to the screen, panes that stream
// an agent's output, a flood and its Ctrl+C, and a terminal's first frame. Run from the root:
//   bun scripts/bench-path.mjs [--package <dir>] [--renderer gpu|canvas] [--only key,panes,flood,open] [--json <file>]
// `--package` measures another checkout of packages/ghostty-vt-js with this script's workloads.
import { parseArgs } from "node:util";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { arch, cpus, platform } from "node:os";
import { chromium } from "playwright";

const { values: args } = parseArgs({ options: {
  package: { type: "string", default: "packages/ghostty-vt-js" },
  renderer: { type: "string", default: "gpu" },
  only: { type: "string", default: "key,panes,flood,open" },
  json: { type: "string" },
} });
const pkg = resolve(args.package);
const only = new Set(args.only.split(","));
const manifest = await Bun.file(join(pkg, "package.json")).json();
const packed = !existsSync(join(pkg, "src"));
const entry = name => join(pkg, packed ? manifest.exports["./" + name].import : "src/" + name + "/index.ts");
const { TerminalSessionHost } = await import(entry("server"));

const built = await Bun.build({ entrypoints: [entry("browser-terminal"), entry("protocol")], target: "browser", minify: true });
if (!built.success) throw new AggregateError(built.logs, "Browser build failed");
const scripts = Object.fromEntries(await Promise.all(built.outputs.map(async (file) => [file.path.split("/").at(-2), await file.text()])));

/** A coding agent's screen: a transcript with styles and a diff, then a box for the prompt and a status line. */
const GRID = { cols: 160, rows: 48 };
const transcript = (i) => [
  `\x1b[1m⏺\x1b[0m I'll check how \x1b[36msrc/server/index.ts\x1b[0m handles the \x1b[1mresize\x1b[0m before the attach (${i}).`,
  `  \x1b[2m⎿\x1b[0m  Read \x1b[1m${100 + i % 400}\x1b[0m lines \x1b[2m(ctrl+o to expand)\x1b[0m`,
  `\x1b[48;2;34;60;38m\x1b[38;2;120;200;130m${String(i).padStart(5)} +\x1b[39m   const decided = arbitrateGeometry(proposals, policy);\x1b[K\x1b[0m`,
  `\x1b[48;2;70;36;40m\x1b[38;2;220;120;120m${String(i).padStart(5)} -\x1b[39m   const decided = proposals.at(-1) ?? null;\x1b[K\x1b[0m`,
].join("\r\n") + "\r\n";
const screenful = "\x1b[?25h" + Array.from({ length: 12 }, (_, i) => transcript(i)).join("") + "\x1b[2m╭" + "─".repeat(100) + "╮\x1b[0m\r\n> ";
/** One update of a streaming agent, as Ink draws it: a synchronized redraw of the last rows. */
const update = (i) => `\x1b[?2026h\x1b[3A\r\x1b[J\x1b[35m${"✶✸✹✺✹✷"[i % 6]}\x1b[0m \x1b[1mThinking…\x1b[0m \x1b[2m(${i}s · ↓ ${i * 7} tokens · esc to interrupt)\x1b[0m\r\n`
  + `\x1b[2m${"─".repeat(120)}\x1b[0m\r\n> \x1b[7m \x1b[0m\r\n\x1b[?2026l`;
const lines = (count, from = 0) => Array.from({ length: count }, (_, i) => `\x1b[32m[${from + i}]\x1b[0m compiling module/${"path/".repeat(6)}file-${i}.ts \x1b[1;33mok\x1b[0m\r\n`).join("");

/** Sessions by the page's query. Each program repeats what it is sent, or floods until Ctrl+C. */
const sessions = new Map();
async function makeSession(name) {
  let host, flood;
  const pty = {
    write(data) {
      if (data === "\x03") { clearInterval(flood); host.ingest("^C\r\nstopped\r\n$ "); return; }
      host.ingest(data);
    },
    resize() {}, kill() {},
  };
  host = await TerminalSessionHost.create({ sessionId: name, pty, initialGeometry: GRID, policy: "manual", mirrorScrollback: 10_000 });
  host.ingest(screenful);
  const at = { host, startFlood() { let n = 0; const chunk = lines(700); flood = setInterval(() => { for (let k = 0; k < 8; k++) { host.ingest(chunk); n++; } at.flooded = n * chunk.length; }, 1); } };
  sessions.set(name, at);
  return at;
}

const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  routes: {
    "/": () => new Response(`<!doctype html><body style="margin:0;background:#000"><div id="panes"></div>`, { headers: { "Content-Type": "text/html" } }),
    "/js/:name": ({ params }) => new Response(scripts[params.name], { headers: { "Content-Type": "text/javascript" } }),
    "/ghostty-vt.wasm": () => new Response(Bun.file(join(pkg, "wasm/ghostty-vt.wasm"))),
    "/favicon.ico": () => new Response(null, { status: 204 }),
    "/ws": (request, server) => server.upgrade(request, { data: sessions.get(new URL(request.url).searchParams.get("s")) }) ? undefined : new Response("no", { status: 400 }),
  },
  websocket: {
    backpressureLimit: 1 << 30,
    open(ws) { ws.client = { send: (frame) => ws.send(JSON.stringify(frame)) }; },
    message(ws, raw) { ws.data.host.handle(ws.client, JSON.parse(String(raw))); },
    close(ws) { ws.data.host.detach(ws.client); },
  },
});

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: platform() === "darwin" ? ["--enable-gpu", "--use-angle=metal"] : ["--enable-gpu"] });
const summary = (samples) => {
  assert(samples.length && samples.every(value => Number.isFinite(value) && value >= 0));
  const sorted = samples.toSorted((a, b) => a - b);
  const round = value => Number(value.toFixed(2));
  const middle = (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
  return { median: round(middle), p95: round(sorted[Math.ceil(sorted.length * 0.95) - 1]), max: round(sorted.at(-1)), samples };
};

async function newPage() {
  const page = await browser.newPage({ viewport: { width: 1800, height: 1100 }, deviceScaleFactor: 2 });
  page.on("pageerror", (error) => { console.error("page:", error.message); process.exitCode = 1; });
  await page.goto(server.url.href);
  await page.evaluate(async ({ renderer }) => {
    const { init, Terminal } = await import("/js/browser-terminal");
    const { SessionViewer, snapshotFromWire } = await import("/js/protocol");
    await init();
    const frame = () => new Promise(requestAnimationFrame);
    /** A terminal in a box of its own, attached to a session as the guide's client is. */
    window.openPane = async (name, { width = 1500, height = 900, fontSize = 13 } = {}) => {
      const box = document.createElement("div");
      box.style.cssText = `width:${width}px;height:${height}px;display:inline-block`;
      document.querySelector("#panes").append(box);
      const cpu = [];
      const terminal = new Terminal({ renderer, fontSize, cols: 160, rows: 48, rendererTiming: { onFrame: ({ cpuMs }) => cpu.push(cpuMs) } });
      terminal.open(box);
      if (terminal.renderer.backend !== (renderer === "gpu" ? "webgl2" : "canvas")) throw Error("Unexpected renderer fallback");
      const viewer = new SessionViewer({ sessionId: name, onTypingLost() {} });
      const socket = new WebSocket(`ws://${location.host}/ws?s=${name}`);
      const connection = viewer.connect((f) => socket.send(JSON.stringify(f)));
      const pane = { terminal, cpu, box, onOutput: undefined, received: 0, parsed: 0, screens: 0 };
      terminal.onPtyData(({ data, source }) => viewer.input(data, source));
      await new Promise((attached) => {
        socket.onopen = () => connection.attach({ viewport: { cols: 160, rows: 48 }, engine: terminal.engineVersion, canDeferQueries: true });
        socket.onmessage = ({ data }) => {
          const f = JSON.parse(data);
          if (!connection.receive(f)) throw new Error("lost output");
          if (f.kind === "attached") {
            terminal.applyGeometry(f.geometry);
            pane.screens++;
            // `applied` is new after 1.13.0, which sends every viewer everything.
            terminal.showAttachment(f.snapshot !== undefined ? snapshotFromWire(f.snapshot) : f.replay, () => { connection.applied?.(f); attached(); });
          } else if (f.kind === "output") {
            pane.received += f.data.length;
            pane.onOutput?.(f.data);
            terminal.write(f.data, () => { pane.parsed += f.data.length; pane.onParsed?.(); connection.applied?.(f); });
          }
        };
      });
      await frame(); await frame();
      return pane;
    };
    window.frame = frame;
  }, { renderer: args.renderer });
  return page;
}

const results = {};

/** One key at a varying offset in the display's cycle, with other panes streaming meanwhile. */
async function key(others) {
  const name = `key-${others}`;
  await makeSession(name);
  const page = await newPage();
  const streams = [];
  for (let i = 0; i < others; i++) {
    const at = await makeSession(`${name}-${i}`);
    let n = 0;
    streams.push(() => at.host.ingest(update(n++)));
  }
  const timer = setInterval(() => { for (const next of streams) next(); }, 16);
  const samples = await page.evaluate(async ({ name, others }) => {
    for (let i = 0; i < others; i++) await window.openPane(`${name}-${i}`, { width: 580, height: 340, fontSize: 5 });
    const pane = await window.openPane(name, { width: 1500, height: 900 });
    const input = pane.box.querySelector("textarea");
    const samples = [];
    for (let i = 0; i < 100; i++) {
      // Spread arrivals across the frame without changing the input schedule on every run.
      await new Promise((go) => setTimeout(go, 20 + (i * 17) % 30));
      const times = {};
      let echo = "";
      const drawn = new Promise((resolve) => {
        pane.onOutput = data => { times.arrived ??= performance.now(); echo += data; };
        pane.onParsed = () => {
          times.parsed ??= performance.now();
          pane.onParsed = undefined;
          const { dispose } = pane.terminal.onRender(() => { times.drawn = performance.now(); dispose(); resolve(); });
        };
      });
      const start = performance.now();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true }));
      const sent = performance.now();
      await drawn;
      if (echo !== "a") throw new Error("Unexpected PTY echo at key " + i);
      if (i >= 20) samples.push({ encode: sent - start, session: times.arrived - sent, queue: times.parsed - times.arrived, frame: times.drawn - times.parsed, total: times.drawn - start });
    }
    const screen = pane.terminal.buffer.active;
    const last = screen.getLine(screen.length - 1)?.translateToString(true);
    if (!last?.endsWith("a".repeat(100))) throw new Error("The final row lost an echo");
    return { samples, cpu: pane.cpu.slice(-80) };
  }, { name, others });
  clearInterval(timer);
  await page.close();
  const stage = (field) => summary(samples.samples.map((s) => s[field]));
  return { encode: stage("encode"), session: stage("session"), queue: stage("queue"), frame: stage("frame"), total: stage("total"), renderCpu: summary(samples.cpu) };
}

/** `count` panes that each stream an agent's output: how much of the page's one thread that takes. */
async function panes(count) {
  const name = `panes-${count}`;
  const hosts = [];
  for (let i = 0; i < count; i++) hosts.push((await makeSession(`${name}-${i}`)).host);
  const page = await newPage();
  const wide = count === 1;
  await page.evaluate(async ({ name, count, wide }) => {
    window.open_ = [];
    for (let i = 0; i < count; i++) window.open_.push(await window.openPane(`${name}-${i}`, wide ? {} : { width: 580, height: 340, fontSize: 5 }));
  }, { name, count, wide });
  let n = 0;
  const timer = setInterval(() => { for (const host of hosts) host.ingest(update(n)); n++; }, 16);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const read = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
  await page.waitForTimeout(1_000);
  await page.evaluate(() => { for (const pane of window.open_) pane.cpu.length = 0; window.frames = 0; const tick = () => { window.frames++; requestAnimationFrame(tick); }; tick(); });
  const before = await read();
  await page.waitForTimeout(3_000);
  const after = await read();
  const { cpu, frames } = await page.evaluate(() => ({ cpu: window.open_.flatMap((pane) => pane.cpu), frames: window.frames }));
  clearInterval(timer);
  await page.close();
  const seconds = after.Timestamp - before.Timestamp;
  const share = (metric) => Number(((after[metric] - before[metric]) / seconds * 100).toFixed(1));
  return { threadBusyPercent: share("TaskDuration"), scriptPercent: share("ScriptDuration"), renderCpu: summary(cpu), fps: Number((frames / seconds).toFixed(1)) };
}

/** A program that prints without end, for two seconds, and then Ctrl+C: how long until the screen says it stopped. */
async function flood() {
  const at = await makeSession("flood");
  const page = await newPage();
  await page.evaluate(async () => { window.pane = await window.openPane("flood"); });
  at.startFlood();
  const run = await page.evaluate(async () => {
    const { pane, frame } = window;
    let frames = 0, worst = 0, last = performance.now(), most = 0, on = true;
    const tick = (now) => { frames++; worst = Math.max(worst, now - last); last = now; most = Math.max(most, pane.received - pane.parsed); if (on) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const began = performance.now();
    await new Promise((go) => setTimeout(go, 2_000));
    const seconds = (performance.now() - began) / 1000;
    const parsed = pane.parsed;
    const start = performance.now();
    const waiting = pane.received - pane.parsed;
    pane.box.querySelector("textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "c", code: "KeyC", ctrlKey: true, bubbles: true, cancelable: true }));
    const stopped = () => { const b = pane.terminal.buffer.active; for (let y = 0; y < 48; y++) if (b.getLine(b.viewportY + y)?.translateToString(true).startsWith("stopped")) return true; return false; };
    while (!stopped()) await frame();
    on = false;
    return { fps: frames / ((performance.now() - began) / 1000), worstFrameMs: worst, parsedMiBPerSecond: parsed / 2 ** 20 / seconds, mostWaitingMiB: most / 2 ** 20, waitingAtCtrlCMiB: waiting / 2 ** 20, ctrlCToStoppedMs: performance.now() - start, skips: pane.screens - 1 };
  });
  await page.close();
  return Object.fromEntries(Object.entries(run).map(([k, v]) => [k, Number(v.toFixed(2))]));
}

/** From `new Terminal` to a drawn screen, on a loaded engine: the first pane of a page, and those after it. */
async function open() {
  const first = [], next = [], loads = [];
  for (let run = 0; run < 6; run++) {
    const page = await browser.newPage({ viewport: { width: 1800, height: 1100 }, deviceScaleFactor: 2 });
    await page.goto(server.url.href);
    const times = await page.evaluate(async ({ renderer, screenful }) => {
      const began = performance.now();
      const { init, Terminal } = await import("/js/browser-terminal");
      await init();
      const loaded = performance.now() - began;
      const once = async () => {
        const box = document.createElement("div");
        box.style.cssText = "width:1500px;height:900px";
        document.body.append(box);
        const start = performance.now();
        const terminal = new Terminal({ renderer, fontSize: 13, cols: 160, rows: 48 });
        terminal.open(box);
        if (terminal.renderer.backend !== (renderer === "gpu" ? "webgl2" : "canvas")) throw Error("Unexpected renderer fallback");
        const opened = performance.now();
        const drawn = new Promise((resolve) => terminal.write(screenful, () => { const parsed = performance.now(); const { dispose } = terminal.onRender(() => { dispose(); resolve({ parsed, drawn: performance.now() }); }); }));
        const t = await drawn;
        await new Promise(requestAnimationFrame);
        return { open: opened - start, total: t.drawn - start };
      };
      return { loaded, first: await once(), next: [await once(), await once(), await once()] };
    }, { renderer: args.renderer, screenful });
    loads.push(times.loaded); first.push(times.first); next.push(...times.next);
    await page.close();
  }
  return { load: summary(loads), firstOpen: summary(first.map((t) => t.open)), firstDrawn: summary(first.map((t) => t.total)), nextOpen: summary(next.map((t) => t.open)), nextDrawn: summary(next.map((t) => t.total)) };
}

try {
  const page = await newPage();
  results.gpu = await page.evaluate(() => { const gl = document.createElement("canvas").getContext("webgl2"); const info = gl?.getExtension("WEBGL_debug_renderer_info"); return gl && gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER); });
  await page.close();
  if (only.has("key")) { results["key, quiet page"] = await key(0); results["key, 6 streaming panes"] = await key(6); }
  if (only.has("panes")) for (const count of [1, 6]) results[`panes ${count}`] = await panes(count);
  if (only.has("flood")) results.flood = await flood();
  if (only.has("open")) results.open = await open();
} finally {
  await browser.close();
  server.stop(true);
}
const record = { measuredAt: new Date().toISOString(), version: manifest.version, packed, machine: { platform: `${platform()}/${arch()}`, cpu: cpus()[0]?.model.trim(), cores: cpus().length }, browser: `Chromium ${browser.version()}`, bun: Bun.version, renderer: args.renderer, grid: GRID, dpr: 2, results };
if (args.json) await Bun.write(args.json, `${JSON.stringify(record, null, 2)}\n`);
console.log(JSON.stringify(results, (key, value) => key === "samples" ? undefined : value, 1).replace(/\n {3,}/g, " ").replace(/\n {2}\}/g, " }"));
process.exit();
