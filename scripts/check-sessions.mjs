// What a person types and what a program prints survive a bad connection. Drives <GhosttyTerminal>, and the guide's client
// without React, in Chromium against a real session host whose sockets fail on purpose. Run from the root with bun scripts/check-sessions.mjs.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const pkg = resolve("packages/ghostty-vt-js");
const { TerminalSessionHost } = await import(join(pkg, "src/server/index.ts"));

/** The client in the guide, as it stands there, with this checkout's modules and a socket for each session of this check. */
const guide = await readFile("docs/getting-started.md", "utf8");
const [, client] = guide.slice(guide.indexOf("### Without React")).match(/```ts\n([^]*?)```/);
const plain = [
  ['"@gkoreli/ghostty-vt-js"', '"../src/browser-terminal/index.ts"'],
  ['"@gkoreli/ghostty-vt-js/protocol"', '"../src/protocol/index.ts"'],
  ['"/ws"', '"/ws" + location.search'],
].reduce((code, [from, to]) => {
  assert.equal(code.split(from).length, 2, `The guide's client has ${from} once`);
  return code.replace(from, to);
}, client);

const work = await mkdtemp(join(pkg, ".check-sessions-"));
const scripts = {};
try {
  await writeFile(join(work, "plain.ts"), `
    const log = (window as any).log = { errors: [] as string[] };
    const notify = (message: string) => { log.errors.push(message); };
    ${plain}
    (window as any).terminal = terminal;
  `);
  await writeFile(join(work, "react.tsx"), `
    import { createRoot } from "react-dom/client";
    import { GhosttyTerminal } from "../src/react/index.tsx";
    const log = (window as any).log = { errors: [] as string[] };
    createRoot(document.getElementById("terminal")!).render(
      <GhosttyTerminal url={"/ws" + location.search} sessionId="s" style={{ width: 800, height: 400 }}
        onTerminal={(terminal) => { (window as any).terminal = terminal; }}
        onError={(message) => { log.errors.push(message); }} />);
  `);
  for (const name of ["react.tsx", "plain.ts"]) {
    const built = await Bun.build({ entrypoints: [join(work, name)], target: "browser", define: { "process.env.NODE_ENV": '"production"' } });
    if (!built.success) throw new AggregateError(built.logs, "Browser build failed");
    scripts[name.split(".")[0]] = await built.outputs[0].text();
  }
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
  return { host, network, typed: () => typed.join(""), sockets: new Set(), attaches: 0 };
}
const sessions = new Map();
const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  routes: {
    "/:client": ({ params }) => new Response(`<!doctype html><body style="margin:0"><div id="terminal" style="width:800px;height:400px"></div><script type="module" src="/js/${params.client}"></script>`, { headers: { "Content-Type": "text/html" } }),
    "/js/:client": ({ params }) => new Response(scripts[params.client], { headers: { "Content-Type": "text/javascript" } }),
    "/ghostty-vt.wasm": () => new Response(Bun.file(join(pkg, "wasm/ghostty-vt.wasm"))),
    "/favicon.ico": () => new Response(null, { status: 204 }),
    "/ws": (request, server) => {
      const at = sessions.get(new URL(request.url).search);
      if (at.network.refuse) return new Response("down", { status: 503 });
      return server.upgrade(request, { data: at }) ? undefined : new Response("no", { status: 400 });
    },
  },
  websocket: {
    open(ws) {
      const { network, sockets } = ws.data;
      ws.client = { send: (frame) => { if (!network.mute) ws.send(JSON.stringify(frame)); } };
      sockets.add(ws);
    },
    // A deaf network takes what the page sends and delivers it nowhere, as a dead Wi-Fi link does.
    message(ws, raw) {
      if (ws.data.network.deaf) return;
      const frame = JSON.parse(String(raw));
      ws.data.host.handle(ws.client, frame);
      if (frame.kind === "attach") ws.data.attaches += 1;
    },
    // Whoever holds a lost connection learns of it late. The application detaches it only then.
    close(ws) { ws.data.sockets.delete(ws); setTimeout(() => ws.data.host.detach(ws.client), 1_000); },
  },
});

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
async function open(client, name) {
  const at = await session();
  const search = `?${client}-${name}`;
  sessions.set(search, at);
  const page = await browser.newPage();
  const settled = () => Bun.sleep(150);
  const attached = async (count) => {
    for (const until = Date.now() + 8_000; at.attaches < count;) {
      if (Date.now() > until) throw new Error(`${search} attached ${at.attaches} times, not ${count}`);
      await Bun.sleep(20);
    }
    await settled();
  };
  await page.goto(`${server.url.href}${client}${search}`);
  await attached(1);
  await page.locator("textarea").first().focus();
  return {
    host: at.host, network: at.network, typed: at.typed, page, settled, attached,
    drop: () => { for (const ws of at.sockets) ws.terminate(); },
    errors: () => page.evaluate(() => window.log.errors.join("; ")),
    screen: () => page.evaluate(() => { const b = window.terminal.buffer.active; return Array.from({ length: window.terminal.rows }, (_, y) => b.getLine(b.viewportY + y)?.translateToString(true) ?? "").join("\n").trimEnd(); }),
    hostScreen: () => at.host.mirror.screen().lines.map((line) => line.text).join("\n").trimEnd(),
  };
}

const checks = {
  async "keys typed while disconnected"(client) {
    const s = await open(client, "down");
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
    return [s.typed() + await s.errors(), "echo one && rm draft-old.txt\r"];
  },
  async "keys typed into a dead connection that still looks open"(client) {
    const s = await open(client, "dead");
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
    return [s.typed() + await s.errors(), "echo one && rm draft-old.txt\r"];
  },
  async "output lost on the way"(client) {
    const s = await open(client, "lossy");
    s.host.ingest("one\r\n");
    s.network.mute = true;
    s.host.ingest("two\r\n");
    s.network.mute = false;
    s.host.ingest("three\r\n");
    await s.attached(2);
    return [await s.screen(), s.hostScreen()];
  },
  async "the size after a reconnect, while the lost connection lingers"(client) {
    const s = await open(client, "ghost");
    s.drop();
    await s.attached(2);
    const count = s.host.clientCount;
    return [`${count} client`, "1 client"];
  },
};

try {
  const failed = [];
  const runs = ["react", "plain"].flatMap((client) => Object.entries(checks).map(([name, check]) => ({ client, name: `${client}: ${name}`, check })));
  await Promise.all(runs.map(async ({ client, name, check }) => {
    const [actual, expected] = await check(client);
    const ok = actual === expected;
    if (!ok) failed.push(name);
    console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(actual)}${ok ? "" : `, not ${JSON.stringify(expected)}`}`);
  }));
  assert.deepEqual(failed, []);
} finally {
  await browser.close();
  server.stop(true);
}
