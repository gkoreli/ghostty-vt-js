// What a person types and what a program prints survive a bad connection. Drives <GhosttyTerminal> in Chromium against a
// real session host whose sockets fail on purpose. Run from the root with bun scripts/check-sessions.mjs.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const pkg = resolve("packages/ghostty-vt-js");
const { TerminalSessionHost } = await import(join(pkg, "src/server/index.ts"));

const work = await mkdtemp(join(pkg, ".check-sessions-"));
let js;
try {
  await writeFile(join(work, "page.tsx"), `
    import { createRoot } from "react-dom/client";
    import { GhosttyTerminal } from "../src/react/index.tsx";
    const log = (window as any).log = { attaches: 0, closes: 0, errors: [] as string[] };
    createRoot(document.getElementById("root")!).render(
      <GhosttyTerminal url={"/ws" + location.search} sessionId="s" style={{ width: 800, height: 400 }}
        onTerminal={(terminal) => { (window as any).terminal = terminal; }}
        onAttach={() => { log.attaches++; }} onClose={() => { log.closes++; }} onError={(message) => { log.errors.push(message); }} />);
  `);
  const built = await Bun.build({ entrypoints: [join(work, "page.tsx")], target: "browser", define: { "process.env.NODE_ENV": '"production"' } });
  if (!built.success) throw new AggregateError(built.logs, "Browser build failed");
  js = await built.outputs[0].text();
} finally {
  await rm(work, { recursive: true });
}

/** A session whose program repeats what it is sent, and a network this script can break. */
async function session() {
  const typed = [];
  const network = { refuse: false, deaf: false, mute: false };
  let host;
  const pty = { write: (data) => { typed.push(data); host.ingest(data.replaceAll("\r", "\r\n")); }, resize() {}, kill() {} };
  host = await TerminalSessionHost.create({ sessionId: "s", pty, initialGeometry: { cols: 80, rows: 24 } });
  return { host, network, typed: () => typed.join(""), sockets: new Set() };
}
const sessions = new Map();
const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  routes: {
    "/": () => new Response(`<!doctype html><body style="margin:0"><div id="root"></div><script type="module" src="/page.js"></script>`, { headers: { "Content-Type": "text/html" } }),
    "/page.js": () => new Response(js, { headers: { "Content-Type": "text/javascript" } }),
    "/ghostty-vt.wasm": () => new Response(Bun.file(join(pkg, "wasm/ghostty-vt.wasm"))),
    "/favicon.ico": () => new Response(null, { status: 204 }),
  },
  fetch(request, server) {
    const at = sessions.get(new URL(request.url).search);
    if (at.network.refuse) return new Response("down", { status: 503 });
    return server.upgrade(request, { data: at }) ? undefined : new Response("no", { status: 400 });
  },
  websocket: {
    open(ws) {
      const { network, sockets } = ws.data;
      ws.client = { send: (frame) => { if (!network.mute) ws.send(JSON.stringify(frame)); } };
      sockets.add(ws);
    },
    // A deaf network takes what the page sends and delivers it nowhere, as a dead Wi-Fi link does.
    message(ws, raw) { if (!ws.data.network.deaf) ws.data.host.handle(ws.client, JSON.parse(String(raw))); },
    // Whoever holds a lost connection learns of it late. The application detaches it only then.
    close(ws) { ws.data.sockets.delete(ws); setTimeout(() => ws.data.host.detach(ws.client), 1_000); },
  },
});

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
async function open(name) {
  const at = await session();
  sessions.set(`?${name}`, at);
  const page = await browser.newPage();
  await page.goto(`${server.url.href}?${name}`);
  await page.waitForFunction(() => window.log?.attaches === 1);
  await page.locator("textarea").first().focus();
  const settled = () => Bun.sleep(150);
  return {
    ...at, page, settled,
    drop: () => { for (const ws of at.sockets) ws.terminate(); },
    attached: (count) => page.waitForFunction((n) => window.log.attaches >= n, count, { timeout: 8_000 }),
    log: () => page.evaluate(() => window.log),
    screen: () => page.evaluate(() => { const b = window.terminal.buffer.active; return Array.from({ length: window.terminal.rows }, (_, y) => b.getLine(b.viewportY + y)?.translateToString(true) ?? "").join("\n").trimEnd(); }),
    hostScreen: () => at.host.mirror.screen().lines.map((line) => line.text).join("\n").trimEnd(),
  };
}

const checks = {
  async "keys typed while disconnected"() {
    const s = await open("down");
    await s.page.keyboard.type("echo one ");
    await s.settled();
    s.network.refuse = true;
    s.drop();
    await s.settled();
    await s.page.keyboard.type("&& rm draft-");
    s.network.refuse = false;
    await s.attached(2);
    await s.page.keyboard.type("old.txt\r");
    await s.settled();
    return [s.typed(), "echo one && rm draft-old.txt\r"];
  },
  async "keys typed into a dead connection that still looks open"() {
    const s = await open("dead");
    await s.page.keyboard.type("echo one ");
    await s.settled();
    s.network.deaf = true;
    await s.page.keyboard.type("&& rm draft-");
    await s.settled();
    s.network.deaf = false;
    s.drop();
    await s.attached(2);
    await s.page.keyboard.type("old.txt\r");
    await s.settled();
    return [s.typed(), "echo one && rm draft-old.txt\r"];
  },
  async "output lost on the way"() {
    const s = await open("lossy");
    s.host.ingest("one\r\n");
    s.network.mute = true;
    s.host.ingest("two\r\n");
    s.network.mute = false;
    s.host.ingest("three\r\n");
    await Bun.sleep(600);
    return [await s.screen(), s.hostScreen()];
  },
  async "the size after a reconnect, while the lost connection lingers"() {
    const s = await open("ghost");
    s.drop();
    await s.attached(2);
    const count = s.host.clientCount;
    return [`${count} client`, "1 client"];
  },
};

try {
  const failed = [];
  await Promise.all(Object.entries(checks).map(async ([name, check]) => {
    const [actual, expected] = await check();
    const ok = actual === expected;
    if (!ok) failed.push(name);
    console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(actual)}${ok ? "" : `, not ${JSON.stringify(expected)}`}`);
  }));
  assert.deepEqual(failed, []);
} finally {
  await browser.close();
  server.stop(true);
}
