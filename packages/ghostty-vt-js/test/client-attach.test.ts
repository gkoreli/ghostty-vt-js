// A terminal attached to a session through `/client`: over transports that the test drives, and over a real socket.
import { afterEach, expect, test } from "bun:test";

import { attachTerminal, webSocketTransport, type AttachOptions, type SessionTerminal, type TerminalSocketClose, type TransportEvents } from "../src/client/index.ts";
import type { TerminalClientFrame, TerminalGrid, TerminalServerFrame, ViewerInputSource } from "../src/protocol/index.ts";
import type { TerminalClient, TerminalSessionHost } from "../src/server/index.ts";
import { CELL, GRID, engine, program } from "./session-network.ts";

const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

/** What a session needs of a browser terminal, on an engine without a page. */
function screenTerminal() {
  const screen = engine.createTerminal({ columns: GRID.cols, rows: GRID.rows, scrollback: 1_000 });
  const typing = new Set<(event: { data: string; source: ViewerInputSource }) => void>();
  const sizes = new Set<(viewport: TerminalGrid) => void>();
  const subscribe = <T,>(listeners: Set<T>) => (listener: T) => { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; };
  const terminal: SessionTerminal = {
    proposal: GRID, engineVersion: screen.engineVersion, cellPixels: () => CELL,
    onPtyData: subscribe(typing), onProposal: subscribe(sizes),
    applyGeometry: ({ cols, rows }) => screen.resize(cols, rows, CELL),
    write: (data, applied) => { screen.write(data); applied?.(); },
    showAttachment: (data, applied) => {
      if (typeof data === "string") screen.write(data);
      else screen.restore(data);
      applied?.();
    },
  };
  return {
    terminal, screen, listeners: () => typing.size + sizes.size,
    type: (data: string) => { for (const listener of typing) listener({ data, source: "keyboard" }); },
    fit: (viewport: TerminalGrid) => { for (const listener of sizes) listener(viewport); },
    text: () => screen.screen().lines.map((line) => line.text).join("\n").trimEnd(),
  };
}

/** Connections to a host in this process. Each opens when `open` is called, and loses what `lossy` says. */
function wires(host: TerminalSessionHost) {
  const connections: { events: TransportEvents; client: TerminalClient; sent: TerminalClientFrame[]; closed: boolean; lossy: boolean }[] = [];
  return {
    connections,
    get last() { return connections.at(-1)!; },
    transport: (events: TransportEvents) => {
      const wire = {
        events, sent: [] as TerminalClientFrame[], closed: false, lossy: false,
        client: { send: (frame: TerminalServerFrame) => { if (!wire.closed && !wire.lossy) events.frame(JSON.parse(JSON.stringify(frame))); } },
      };
      connections.push(wire);
      return {
        send: (frame: TerminalClientFrame) => { wire.sent.push(frame); host.handle(wire.client, frame); },
        close: () => { wire.closed = true; host.detach(wire.client); },
      };
    },
  };
}

async function attached(options: Partial<Omit<AttachOptions, "url" | "transport">> = {}) {
  const { host, got } = await program();
  const wire = wires(host);
  const page = screenTerminal();
  const events: string[] = [];
  const attachment = attachTerminal(page.terminal, {
    sessionId: "s", transport: wire.transport, reconnectDelayMs: 1,
    onAttach: () => { events.push("attach"); },
    onClose: ({ code }) => { events.push(`close ${code}`); },
    onExit: (code) => { events.push(`exit ${code}`); },
    onError: (message) => { events.push(message); },
    onTypingLost: () => { events.push("typing lost"); },
    ...options,
  });
  stops.push(() => attachment.detach());
  return { host, got, wire, page, events, attachment, reconnected: async (count: number) => { while (wire.connections.length < count) await Bun.sleep(1); } };
}

test("the terminal shows the session, types into it and proposes its size, until it lets go", async () => {
  const { host, got, wire, page, events, attachment } = await attached();
  host.ingest("before\r\n");
  expect(wire.last.sent).toEqual([]);
  wire.last.events.open();
  expect(wire.last.sent[0]).toMatchObject({ kind: "attach", sessionId: "s", viewport: GRID, cellPixels: CELL, canDeferQueries: true, engine: page.terminal.engineVersion });
  page.type("ls");
  page.fit({ cols: 50, rows: 9 });
  host.notifyExit(0);
  expect(page.text().startsWith("before\nls")).toBe(true);
  expect(got).toEqual(["ls"]);
  expect([host.geometry, page.screen.columns]).toEqual([{ cols: 50, rows: 9 }, 50]);
  expect(events).toEqual(["attach", "exit 0"]);
  attachment.detach();
  attachment.detach();
  expect([page.listeners(), host.clientCount, wire.last.closed]).toEqual([0, 0, true]);
  // Late events of a connection it gave up change nothing.
  wire.last.events.close({ code: 1000, reason: "" });
  await Bun.sleep(5);
  expect([wire.connections.length, events.length]).toEqual([1, 2]);
});

test("a lost connection is made again, with what was typed meanwhile, once", async () => {
  const { host, got, wire, page, events, reconnected } = await attached();
  wire.last.events.open();
  page.type("a");
  host.detach(wire.last.client);
  wire.last.events.close({ code: 1006, reason: "" });
  page.type("b");
  await reconnected(2);
  wire.last.events.open();
  page.type("c");
  expect(got.join("")).toBe("abc");
  expect(page.text()).toBe("abc");
  expect(events).toEqual(["attach", "close 1006", "attach"]);
});

test("byte output requires replay support and a text-only adapter keeps its original write contract", async () => {
  for (const bytes of [false, true]) {
    const { host } = await program();
    const wire = wires(host);
    const page = screenTerminal();
    const received: (string | Uint8Array)[] = [];
    const terminal: SessionTerminal = {
      ...page.terminal,
      engineVersion: "different",
      write(data: string | Uint8Array, applied) {
        received.push(data);
        page.screen.write(data);
        applied?.();
      },
      ...(bytes ? { showReplay(data: Uint8Array, applied?: () => void) { page.screen.write(data); applied?.(); } } : {}),
    };
    const attachment = attachTerminal(terminal, { sessionId: "s", transport: wire.transport });
    try {
      host.ingest(Uint8Array.of(65, 0xe7));
      wire.last.events.open();
      const request = wire.last.sent[0]!;
      if (bytes) expect(request).toMatchObject({ canReceiveBytes: true });
      else expect(request).not.toHaveProperty("canReceiveBytes");
      host.ingest(Uint8Array.of(0x95, 0x8c));
      host.ingest("!");
      expect(received).toEqual([bytes ? Uint8Array.of(0x95, 0x8c) : "界", "!"]);
      expect(page.text()).toBe("A界!");
    } finally {
      attachment.detach();
      page.screen.dispose();
      host.dispose();
    }
  }
});

test("a lost write error still reports uncertain typing after the new screen, without resending it", async () => {
  const attempts: string[] = [];
  const { host } = await program(false, { pty: {
    write(data) { attempts.push(data); throw new Error("adapter failed"); },
    resize() {}, kill() {},
  } });
  const wire = wires(host);
  const page = screenTerminal();
  const events: string[] = [];
  const attachment = attachTerminal(page.terminal, {
    sessionId: "s", transport: wire.transport, reconnectDelayMs: 1,
    onAttach: () => events.push("attached"),
    onTypingLost: () => events.push("lost"),
  });
  try {
    wire.last.events.open();
    wire.last.lossy = true;
    expect(() => page.type("one")).toThrow("adapter failed");
    host.detach(wire.last.client);
    wire.last.events.close({ code: 1006, reason: "" });
    page.type("two");
    while (wire.connections.length < 2) await Bun.sleep(1);
    wire.last.events.open();
    expect(events).toEqual(["attached", "attached", "lost"]);
    expect(attempts).toEqual(["one"]);
    expect(wire.last.sent.map(frame => frame.kind)).toEqual(["attach", "applied"]);
  } finally {
    attachment.detach();
    page.screen.dispose();
    host.dispose();
  }
});

test("a hole in the output ends the connection, and the next one shows the whole screen", async () => {
  const { host, wire, page, events, reconnected } = await attached();
  wire.last.events.open();
  wire.last.lossy = true;
  host.ingest("lost ");
  wire.last.lossy = false;
  host.ingest("and found");
  expect([events, wire.last.closed]).toEqual([["attach", "close 1006"], true]);
  await reconnected(2);
  wire.last.events.open();
  expect(page.text()).toBe("lost and found");
});

test("a terminal that skipped ahead is not attached anew", async () => {
  const { host, wire, page, events } = await attached();
  wire.last.events.open();
  host.ingest("now");
  host["skipAhead"](host["clients"].get(wire.last.client)!);
  expect(page.text()).toBe("now");
  expect(events).toEqual(["attach"]);
});

test("a later screen can reveal a missed revocation without a second attach event", async () => {
  const { host, wire, page, events, got } = await attached();
  const control = host.grantControl();
  Object.assign(wire.last.client, { control });
  wire.last.events.open();
  wire.last.lossy = true;
  control.revoke();
  page.type("pending");
  host.ingest("watched");
  wire.last.lossy = false;
  host["skipAhead"](host["clients"].get(wire.last.client)!);
  host["skipAhead"](host["clients"].get(wire.last.client)!);
  page.type("ignored");
  expect(events).toEqual(["attach", "typing lost"]);
  expect([got, page.text()]).toEqual([[], "watched"]);
});

test("the application says after which close there is no point in trying again", async () => {
  const closes: TerminalSocketClose[] = [];
  const { wire } = await attached({ shouldReconnect: (close) => { closes.push(close); return close.code < 4000; } });
  wire.last.events.close({ code: 1001, reason: "" });
  while (wire.connections.length < 2) await Bun.sleep(1);
  wire.last.events.close({ code: 4001, reason: "signed out" });
  await Bun.sleep(5);
  expect(wire.connections).toHaveLength(2);
  expect(closes).toEqual([{ code: 1001, reason: "" }, { code: 4001, reason: "signed out" }]);
  const never = await attached({ reconnectDelayMs: 0 });
  never.wire.last.events.close({ code: 1006, reason: "" });
  await Bun.sleep(5);
  expect(never.wire.connections).toHaveLength(1);
});

test("a watcher sends its attach and what it has applied, and nothing else", async () => {
  const { host, got, wire, page } = await attached({ watch: true });
  wire.last.events.open();
  page.type("x");
  page.fit({ cols: 5, rows: 5 });
  host.ingest("seen");
  expect(wire.last.sent.map(({ kind }) => kind)).toEqual(["attach", "applied"]);
  expect([got, host.geometry, page.text()]).toEqual([[], GRID, "seen"]);
});

test("over a WebSocket, whose address is asked for before each connection", async () => {
  const { host, got } = await program();
  const server = Bun.serve<{ client: TerminalClient }>({
    port: 0, hostname: "127.0.0.1",
    fetch: (request, server) => new URL(request.url).searchParams.get("ticket") !== "1" && server.upgrade(request, { data: { client: undefined! } })
      ? undefined : new Response("no", { status: 403 }),
    websocket: {
      open(ws) { ws.data = { client: { send: (frame) => { ws.send(JSON.stringify(frame)); } } }; },
      message(ws, raw) { host.handle(ws.data.client, JSON.parse(String(raw))); },
      close(ws) { host.detach(ws.data.client); },
    },
  });
  stops.push(() => { void server.stop(true); });
  const page = screenTerminal();
  const asked: string[] = [];
  let tries = 0;
  const attachedOnce = Promise.withResolvers<void>();
  const attachment = attachTerminal(page.terminal, {
    sessionId: "s", reconnectDelayMs: 1, onAttach: attachedOnce.resolve, onClose: ({ code }) => { asked.push(`closed ${code}`); },
    // The first has no answer, the second is refused, and the third is good.
    transport: webSocketTransport(async () => {
      tries += 1;
      asked.push(`ticket ${tries - 1}`);
      if (tries === 1) throw new Error("the ticket office is closed");
      return `ws://127.0.0.1:${server.port}/?ticket=${tries - 1}`;
    }),
  });
  stops.push(() => attachment.detach());
  await attachedOnce.promise;
  expect(asked).toEqual(["ticket 0", "closed 1006", "ticket 1", "closed 1006", "ticket 2"]);
  page.type("hello");
  while (page.text() !== "hello") await Bun.sleep(1);
  expect(got).toEqual(["hello"]);
});
