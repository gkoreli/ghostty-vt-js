// What a person types and what a program prints survive a bad connection, a slow one does not hold up the session, and a
// session fits whoever uses it. Drives <GhosttyTerminal>, and the guide's client without React, in Chromium against a real
// session host whose sockets fail on purpose. Run from the root with bun scripts/check-sessions.mjs.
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
  ['"@gkoreli/ghostty-vt-js/client"', '"../src/client/index.ts"'],
  ['"/ws"', '"/ws" + location.search'],
].reduce((code, [from, to]) => {
  assert.equal(code.split(from).length, 2, `The guide's client has ${from} once`);
  return code.replace(from, to);
}, client);

const work = await mkdtemp(join(pkg, ".check-sessions-"));
const scripts = {};
try {
  await writeFile(
    join(work, "plain.ts"),
    `
    const log = (window as any).log = { errors: [] as string[] };
    const notify = (message: string) => { log.errors.push(message); };
    ${plain}
    (window as any).terminal = terminal;
  `,
  );
  await writeFile(
    join(work, "react.tsx"),
    `
    import { createRoot } from "react-dom/client";
    import { GhosttyTerminal } from "../src/react/index.tsx";
    const log = (window as any).log = { errors: [] as string[] };
    const root = createRoot(document.getElementById("terminal")!);
    const render = (window as any).render = (options?: object) => root.render(
      <GhosttyTerminal url={"/ws" + location.search} sessionId="s" style={{ width: "100%", height: "100%" }} options={options}
        onTerminal={(terminal) => { (window as any).terminal = terminal; }}
        onError={(message) => { log.errors.push(message); }} />);
    render();
  `,
  );
  for (const name of ["react.tsx", "plain.ts"]) {
    const built = await Bun.build({
      entrypoints: [join(work, name)],
      target: "browser",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    if (!built.success) throw new AggregateError(built.logs, "Browser build failed");
    scripts[name.split(".")[0]] = await built.outputs[0].text();
  }
} finally {
  await rm(work, { recursive: true });
}

/** A session whose program repeats what it is sent, and a network this script can break. */
async function session(processPty, initialGeometry = { cols: 80, rows: 24 }) {
  const typed = [];
  const network = { refuse: false, deaf: false, mute: false, held: null };
  let host;
  const pty = {
    write: (data) => {
      typed.push(data);
      host.ingest(data.replaceAll("\r", "\r\n"));
    },
    resize() {},
    kill() {},
  };
  host = await TerminalSessionHost.create({
    sessionId: "s",
    pty: processPty ?? pty,
    initialGeometry,
  });
  return { host, network, typed: () => typed.join(""), sockets: new Set(), attaches: 0, sent: 0, screens: 0 };
}
const sessions = new Map();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  routes: {
    "/:client": ({ params, url }) =>
      new Response(
        `<!doctype html><body style="margin:0"><div id="terminal" style="width:${new URL(url).searchParams.get("width") ?? 800}px;height:400px"></div><script type="module" src="/js/${params.client}"></script>`,
        { headers: { "Content-Type": "text/html" } },
      ),
    "/js/:client": ({ params }) =>
      new Response(scripts[params.client], { headers: { "Content-Type": "text/javascript" } }),
    "/ghostty-vt.wasm": () => new Response(Bun.file(join(pkg, "wasm/ghostty-vt.wasm"))),
    "/favicon.ico": () => new Response(null, { status: 204 }),
    "/ws": (request, server) => {
      const at = sessions.get(new URL(request.url).searchParams.get("session"));
      if (at.network.refuse) return new Response("down", { status: 503 });
      return server.upgrade(request, { data: at }) ? undefined : new Response("no", { status: 400 });
    },
  },
  websocket: {
    open(ws) {
      const { network, sockets } = ws.data;
      const send = (frame) => {
        network.trace?.push(frame);
        if (frame.kind === "attached") ws.data.screens += 1;
        if (frame.kind === "output") ws.data.sent += frame.data.length;
        ws.send(JSON.stringify(frame));
      };
      ws.client = {
        ...("control" in ws.data ? { control: ws.data.control } : {}),
        send: (frame) => {
          if (network.held) network.held.push(() => send(frame));
          else if (!network.mute) send(frame);
        },
      };
      sockets.add(ws);
    },
    // A deaf network takes what the page sends and delivers it nowhere, as a dead Wi-Fi link does.
    message(ws, raw) {
      if (ws.data.network.deaf) return;
      const frame = JSON.parse(String(raw));
      if (frame.kind === "attach" && ws.data.network.forceReplay) frame.engine = "other";
      ws.data.host.handle(ws.client, frame);
      if (frame.kind === "attach") ws.data.attaches += 1;
    },
    // Whoever holds a lost connection learns of it late. The application detaches it only then.
    close(ws) {
      ws.data.sockets.delete(ws);
      setTimeout(() => ws.data.host.detach(ws.client), 1_000);
    },
  },
});

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
/** A page of `width` pixels with a terminal on a session: a new one, or the one of another page. */
async function open(client, name, { width = 800, beside } = {}) {
  const at = beside?.at ?? (await session());
  const key = `${client}-${name}`;
  sessions.set(key, at);
  const search = `?session=${key}&width=${width}`;
  const before = at.attaches;
  const page = await browser.newPage();
  // A slow page takes longer than any fixed time. It has done what it was given once it draws again.
  const drawn = () =>
    page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const settled = async () => {
    await drawn();
    await Bun.sleep(150);
    await drawn();
  };
  const attached = async (count) => {
    for (const until = Date.now() + 8_000; at.attaches < count;) {
      if (Date.now() > until) throw new Error(`${search} attached ${at.attaches} times, not ${count}`);
      await Bun.sleep(20);
    }
    await settled();
  };
  await page.goto(`${server.url.href}${client}${search}`);
  await attached(before + 1);
  await page.locator("textarea").first().focus();
  return {
    at,
    proposal: () => page.evaluate(() => window.terminal.proposal),
    host: at.host,
    network: at.network,
    page,
    settled,
    attached,
    /** What the program was sent, once that is as long as `text`, and anything that follows it. */
    arrived: async (text) => {
      for (const until = Date.now() + 8_000; at.typed().length < text.length && Date.now() < until;)
        await Bun.sleep(20);
      await settled();
      return at.typed();
    },
    drop: () => {
      for (const ws of at.sockets) ws.terminate();
    },
    errors: () => page.evaluate(() => window.log.errors.join("; ")),
    screen: () =>
      page.evaluate(() => {
        const b = window.terminal.buffer.active;
        return Array.from(
          { length: window.terminal.rows },
          (_, y) => b.getLine(b.viewportY + y)?.translateToString(true) ?? "",
        )
          .join("\n")
          .trimEnd();
      }),
    hostScreen: () =>
      at.host.mirror
        .screen()
        .lines.map((line) => line.text)
        .join("\n")
        .trimEnd(),
  };
}

// A raw PTY turns every byte back around. Check the actual input stream as well as write boundaries.
async function checkPointerAndWheel() {
  const writes = [],
    received = [];
  const grid = { cols: 200, rows: 150 };
  const ready = "\x1b[?1;1000;1004;2004hR";
  const child = Bun.spawn(["sh", "-c", 'stty raw -echo && printf "%s" "$1" && exec cat', "pty", ready], {
    terminal: { ...grid, data: (_, bytes) => received.push(Buffer.from(bytes)) },
  });
  const send = (data) => {
    writes.push(Buffer.from(data));
    child.terminal.write(data);
  };
  const at = await session({ writeBytes: send, resize() {}, kill() {} }, grid);
  try {
    const waitFor = async (length) => {
      for (const until = Date.now() + 5000; Buffer.concat(received).length < length;) {
        if (Date.now() > until) throw Error("Timed out waiting for input at the PTY");
        await Bun.sleep(10);
      }
    };
    // The program sets the modes. No viewer has connected to interpret them.
    await waitFor(ready.length);
    assert.equal(Buffer.concat(received).toString(), ready);
    at.host.ingest(Buffer.concat(received));
    const point = { x: 162, y: 136 }; // Two legacy coordinate bytes that also spell é in UTF-8.
    for (const input of [
      { type: "key", code: "ArrowUp" },
      { type: "paste", text: "ok" },
      { type: "mouse", action: "press", button: "left", ...point },
      { type: "mouse", action: "release", button: "left", x: 110, y: 2 },
      { type: "wheel", rows: -2, ...point },
      { type: "focus", focused: true },
      { type: "focus", focused: false },
    ]) {
      assert.equal(at.host.sendInput(input).kind, "accepted");
    }
    const step = [27, 91, 77, 96, 195, 169];
    const local = [
      Buffer.from(ready),
      Buffer.from("\x1bOA"),
      Buffer.from("\x1b[200~ok\x1b[201~"),
      Buffer.from([27, 91, 77, 32, 195, 169]),
      Buffer.from([27, 91, 77, 35, 143, 35]),
      Buffer.from([...step, ...step]),
      Buffer.from("\x1b[I"),
      Buffer.from("\x1b[O"),
    ];
    await waitFor(Buffer.concat(local).length);
    assert.deepEqual(Buffer.concat(received), Buffer.concat(local));
    assert.equal(at.host.clientCount, 0);
    console.log("ok  raw PTY received all five hosted inputs without a viewer");

    at.host.ingest("\x1bc");
    const s = await open("plain", "wheel", { width: 1600, beside: { at } });
    at.host.ingest("\x1b[?1000;1006h");
    await s.page.waitForFunction(() => window.terminal.wasmTerm.hasMouseTracking());
    const trace = await s.page.evaluate(() => {
      const t = window.terminal;
      const events = [];
      t.onPtyData((e) => events.push(e));
      window.wheel = (x, dy, dx = 0, ctrlKey = false) => {
        const box = t.cellClientRect(x, 2);
        document.querySelector("canvas").dispatchEvent(
          new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            deltaMode: 1,
            deltaY: dy,
            deltaX: dx,
            ctrlKey,
            clientX: box.left + box.width / 2,
            clientY: box.top + box.height / 2,
          }),
        );
      };
      for (let i = 0; i < 30; i++) window.wheel(1, 3);
      t.input("x", true);
      window.wheel(3, -2, 1, true);
      return events;
    });
    const down = "\x1b[<65;2;3M".repeat(3);
    const diagonal = "\x1b[<80;4;3M".repeat(2) + "\x1b[<83;4;3M";
    assert.deepEqual(trace, [
      ...Array(30).fill({ source: "mouse", data: down }),
      { source: "keyboard", data: "x" },
      { source: "mouse", data: diagonal },
    ]);
    // Resetting SGR after UTF-8 can leave the UTF-8 mode bit set. The next
    // legacy coordinate is a lone 0x8f, which no UTF-8 string can reproduce.
    at.host.ingest("\x1b[?1005h\x1b[?1006h\x1b[?1006l");
    await s.page.waitForFunction(() => !window.terminal.wasmTerm.getMode(1006));
    const legacy = await s.page.evaluate(() => {
      const events = [];
      window.terminal.onPtyData((e) => events.push(e));
      window.wheel(110, 3);
      return events;
    });
    assert.equal(legacy.length, 1);
    assert.equal(legacy[0].binary, true);
    const packet = Buffer.from(legacy[0].data, "latin1");
    assert.equal(packet.length, 18);
    assert.ok(packet[4] > 127);
    // Use the actual DOM, WebSocket, session host and raw PTY. A high legacy coordinate must
    // stay a single byte. A locally selected range must contribute no bytes at all.
    const { mouse, keyboard } = s.page;
    const atCell = (x) =>
      s.page.evaluate((x) => {
        const c = window.terminal.cellClientRect(x, 2);
        return [c.left + c.width / 2, c.top + c.height / 2];
      }, x);
    await mouse.click(...(await atCell(110)));
    const legacyPress = Buffer.from([27, 91, 77, 32, 143, 35]);
    const legacyRelease = Buffer.from([27, 91, 77, 35, 143, 35]);
    at.host.ingest("\x1b[?1006h");
    await s.page.waitForFunction(() => window.terminal.wasmTerm.getMode(1006));
    await mouse.move(...(await atCell(1)));
    await mouse.down();
    await keyboard.down("Shift");
    const [x] = await atCell(3);
    await mouse.move(x, 510); // Below the host, still in the page.
    await mouse.up();
    await mouse.move(...(await atCell(2)));
    await mouse.down();
    await keyboard.up("Shift");
    await mouse.move(...(await atCell(6)));
    await mouse.up();
    await keyboard.type("z");
    const expected = [
      ...local,
      ...trace.map((e) => Buffer.from(e.data)),
      packet,
      legacyPress,
      legacyRelease,
      Buffer.from("\x1b[<0;2;3M"),
      Buffer.from(`\x1b[<4;4;${s.host.geometry.rows}m`),
      Buffer.from("z"),
    ];
    await waitFor(Buffer.concat(expected).length);
    assert.deepEqual(writes, expected.slice(1));
    assert.deepEqual(Buffer.concat(received), Buffer.concat(expected));
    console.log("ok  raw PTY received exact wheel, drag, modifier, keyboard and legacy bytes");
  } finally {
    child.kill();
    await child.exited;
    child.terminal.close();
    at.host.dispose();
  }
}

const line = "echo one && rm draft-old.txt\r";
const checks = {
  async "split process bytes across a snapshot, VT replay and live output"(client) {
    // Wait for a real key at each cut. The kernel can split any write into several reads.
    let child;
    const at = await session({
      writeBytes: (bytes) => {
        assert.equal(child.terminal.write(bytes), bytes.length);
      },
      resize: ({ cols, rows }) => child.terminal.resize(cols, rows),
      kill: () => child.kill(),
    });
    const trace = (at.network.trace = []);
    let received = 0;
    const waitFor = async (count) => {
      for (const until = Date.now() + 5000; received < count;) {
        if (Date.now() > until) throw Error(`Received ${received} of ${count} bytes from the PTY`);
        await Bun.sleep(10);
      }
      assert.equal(received, count);
    };
    const script = String.raw`
      stty raw -echo || exit 1
      printf 'A\360\237'
      read -r -n 1 -t 30 key && [[ "$key" == a ]] || exit 2
      printf '\222\241\347'
      read -r -n 1 -t 30 key && [[ "$key" == b ]] || exit 3
      printf '\225\214\377'
    `;
    child = Bun.spawn(["bash", "--noprofile", "--norc", "-c", script], {
      terminal: {
        ...at.host.geometry,
        data(_, bytes) {
          at.host.ingest(bytes);
          received += bytes.length;
        },
      },
    });
    try {
      await waitFor(3);
      const s = await open(client, "byte-output", { beside: { at } });
      assert.ok(trace[0].snapshot);
      assert.equal(await s.screen(), "A");
      await s.page.keyboard.type("a");
      await waitFor(6);
      await s.settled();
      assert.equal(await s.screen(), "A💡");
      at.network.forceReplay = true;
      s.drop();
      await s.attached(2);
      const replay = trace.filter((frame) => frame.kind === "attached").at(-1);
      assert.equal(replay.encoding, "base64");
      assert.equal(Buffer.from(replay.replay, "base64").at(-1), 0xe7);
      await s.page.keyboard.type("b");
      await waitFor(9);
      assert.equal(await child.exited, 0);
      s.host.ingest("!");
      await s.settled();
      const output = trace.filter((frame) => frame.kind === "output");
      assert.equal(output.pop().data, "!");
      const packets = output.map((frame) => {
        assert.equal(frame.encoding, "base64");
        return Buffer.from(frame.data, "base64");
      });
      assert.deepEqual(Buffer.concat(packets), Buffer.from([0x92, 0xa1, 0xe7, 0x95, 0x8c, 0xff]));
      assert.equal(await s.screen(), s.hostScreen());
      return [(await s.screen()) + (await s.errors()), "A💡界�!"];
    } finally {
      child.kill();
      await child.exited;
      child.terminal.close();
      at.host.dispose();
    }
  },
  async "one grant survives a reconnect and a handoff retires the next pending key"(client) {
    const at = await session();
    at.control = at.host.grantControl();
    const s = await open(client, "handoff", { beside: { at } });
    s.network.deaf = true;
    await s.page.keyboard.type("a");
    await s.settled();
    s.drop();
    s.network.deaf = false;
    await s.attached(2);
    assert.equal(await s.arrived("a"), "a");

    s.network.deaf = true;
    await s.page.keyboard.type("y");
    await s.settled();
    at.control.revoke();
    s.network.deaf = false;
    await s.page.waitForFunction(() => window.log.errors.length === 1, null, { timeout: 8_000 });
    await s.page.keyboard.type("ignored");
    at.control = at.host.grantControl();
    assert.equal(at.control.sendInput({ type: "paste", text: "n" }).kind, "accepted");
    await s.settled();
    assert.equal(await s.screen(), "an");
    assert.equal(at.screens, 2);
    s.drop();
    await s.attached(3);
    return [
      JSON.stringify([at.typed(), await s.screen(), await s.errors()]),
      JSON.stringify(["an", "an", "Some of what you typed may not have reached the program."]),
    ];
  },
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
    return [(await s.arrived(line)) + (await s.errors()), line];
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
    return [(await s.arrived(line)) + (await s.errors()), line];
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
  async "a flood that the line can't carry"(client) {
    const s = await open(client, "slow");
    s.network.held = [];
    const row = "all work and no play makes a dull terminal\r\n";
    for (let n = 0; n < 200; n++) s.host.ingest(row.repeat(500));
    s.host.ingest("^C\r\n$ ");
    // The line goes on, a frame at a time, with what the page asks and gets in between, until the page is up to date.
    const caughtUp = async () => s.network.held.length === 0 && (await s.screen()) === s.hostScreen();
    for (let frames = 0, until = Date.now() + 20_000; Date.now() < until && !(await caughtUp()); frames++) {
      s.network.held.shift()?.();
      if (frames % 10 === 9 || s.network.held.length === 0) await Bun.sleep(5);
    }
    s.network.held = null;
    const printed = row.length * 100_000;
    const end = (screen) => `${screen.split("\n").length} rows, ${screen.split("\n").slice(-2).join(" ")}`;
    return [
      `${s.at.screens} screens, less than half sent: ${s.at.sent < printed / 2}, ${end(await s.screen())}`,
      `2 screens, less than half sent: true, ${end(s.hostScreen())}`,
    ];
  },
  async "a desk and a phone on one session"(client) {
    const desk = await open(client, "desk");
    const phone = await open(client, "phone", { width: 260, beside: desk });
    const size = ({ cols, rows }) => `${cols}x${rows}`;
    const sizes = [size(desk.host.geometry)];
    // Whoever types has the size. The phone then sees the desk's grid, as far as its box goes.
    await desk.page.keyboard.type("x".repeat(60));
    await desk.settled();
    sizes.push(size(desk.host.geometry));
    const seen = await phone.page
      .waitForFunction(
        () => {
          const { left, width } = window.terminal.cellClientRect(60, 0);
          return left >= 0 && left + width <= 260;
        },
        null,
        { timeout: 8_000 },
      )
      .then(
        () => true,
        () => false,
      );
    await phone.page.mouse.click(100, 100);
    await phone.settled();
    sizes.push(
      size(desk.host.geometry),
      size({
        cols: await phone.page.evaluate(() => window.terminal.cols),
        rows: await phone.page.evaluate(() => window.terminal.rows),
      }),
    );
    const [large, small] = [size(await desk.proposal()), size(await phone.proposal())];
    return [`${sizes.join(" ")}, cursor in view: ${seen}`, `${small} ${large} ${small} ${small}, cursor in view: true`];
  },
  async "options that change while it is attached"(client) {
    const s = await open(client, "options");
    await s.page.keyboard.type("still here");
    await s.settled();
    const options = { fontSize: 30, theme: { background: "#102030" } };
    await s.page.evaluate(
      ({ client, options }) => {
        window.same = window.terminal;
        if (client === "react") window.render(options);
        else Object.assign(window.terminal.options, options);
      },
      { client, options },
    );
    // The page proposes a size for the larger font, and has it once the host has decided.
    await s.page.waitForFunction(() => window.terminal.cols < 60, null, { timeout: 8_000 }).catch(() => {});
    await s.settled();
    const { cols } = s.host.geometry;
    const now = await s.page.evaluate(() => ({
      same: window.same === window.terminal,
      theme: window.terminal.options.theme.background,
      cols: window.terminal.cols,
    }));
    return [
      JSON.stringify([now, s.at.attaches, await s.screen(), cols < 60]),
      JSON.stringify([{ same: true, theme: "#102030", cols }, 1, "still here", true]),
    ];
  },
};

try {
  await checkPointerAndWheel();
  const failed = [];
  const runs = ["react", "plain"].flatMap((client) =>
    Object.entries(checks).map(([name, check]) => ({ client, name: `${client}: ${name}`, check })),
  );
  await Promise.all(
    runs.map(async ({ client, name, check }) => {
      const [actual, expected] = await check(client);
      const ok = actual === expected;
      if (!ok) failed.push(name);
      console.log(
        `${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(actual)}${ok ? "" : `, not ${JSON.stringify(expected)}`}`,
      );
    }),
  );
  assert.deepEqual(failed, []);
} finally {
  await browser.close();
  server.stop(true);
}
