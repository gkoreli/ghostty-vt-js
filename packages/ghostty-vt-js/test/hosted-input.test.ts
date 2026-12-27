// A local caller owns no viewer. Observe what the PTY receives, including the
// silent cases where neither the mirror nor another viewer should see a change.
import { afterEach, expect, test } from "bun:test";
import { parseKey, type TerminalInput } from "../src/headless/index.ts";
import type { TerminalServerFrame } from "../src/protocol/index.ts";
import { CONFIRM_EVERY } from "../src/server/delivery.ts";
import {
  TerminalSessionHost,
  type BytePtyHandle,
  type HostedInputResult,
  type PtyHandle,
  type SessionInput,
  type TerminalSessionHostOptions,
} from "../src/server/index.ts";
import { engine, GRID } from "./session-network.ts";

const hosts: TerminalSessionHost[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.dispose();
});

async function session(
  adapter: Partial<PtyHandle> = {},
  options: Partial<Pick<TerminalSessionHostOptions, "initialGeometry" | "policy">> = {},
) {
  const writes: string[] = [];
  const host = await TerminalSessionHost.create({
    engine,
    sessionId: "s",
    initialGeometry: GRID,
    ...options,
    pty: {
      write: (data) => writes.push(data),
      resize() {},
      kill() {},
      ...adapter,
    },
  });
  hosts.push(host);
  return { host, writes };
}

const up = parseKey("up");
const paste = { type: "paste", text: "first\nsecond" } as const;
const click = { type: "mouse", action: "press", button: "left", x: 2, y: 3 } as const;
const wheel = { type: "wheel", x: 1, y: 2, rows: -2 } as const;
const focus = { type: "focus", focused: true } as const;
const large = { cols: 200, rows: 150 };
const high = { x: 162, y: 136 }; // legacy c3 a9 also happens to be UTF-8 for é

test("one input value uses the destination's live modes without a viewer or local echo", async () => {
  const a = await session();
  const b = await session();
  const send = (host: TerminalSessionHost, input: TerminalInput): HostedInputResult => host.sendInput(input);
  a.host.ingest("\x1b[?1h");
  const before = a.host.screen();
  expect(send(a.host, up)).toEqual({ kind: "accepted" });
  expect(send(b.host, up)).toEqual({ kind: "accepted" });
  expect(a.host.screen()).toEqual(before);
  a.host.ingest("\x1b[?1l");
  expect(send(a.host, up).kind).toBe("accepted");
  const interrupt = parseKey("ctrl+c");
  expect(send(a.host, { ...interrupt, action: "release" }).kind).toBe("ignored");
  expect(send(a.host, interrupt).kind).toBe("accepted");
  a.host.ingest("\x1b[>1u");
  expect(send(a.host, interrupt).kind).toBe("accepted");
  expect(a.writes).toEqual(["\x1bOA", "\x1b[A", "\x03", "\x1b[99;5u"]);
  expect(b.writes).toEqual(["\x1b[A"]);
  expect(a.host.clientCount).toBe(0);
  expect(b.host.clientCount).toBe(0);
});

test("the host alone may approve a refused paste and each paste uses current bracketing", async () => {
  const { host, writes } = await session();
  // @ts-expect-error A payload cannot grant itself permission, even from plain JavaScript.
  expect(host.sendInput({ ...paste, allowUnsafe: true }).kind).toBe("refused");
  expect(host.sendInput(paste, { allowUnsafe: false }).kind).toBe("refused");
  expect(host.sendInput({ type: "paste", text: "" }).kind).toBe("ignored");
  expect(writes).toEqual([]);
  expect(host.sendInput(paste, { allowUnsafe: true }).kind).toBe("accepted");
  expect(host.sendInput({ type: "paste", text: "\ufeff🌍界" }).kind).toBe("accepted");
  host.ingest("\x1b[?2004h");
  expect(host.sendInput(paste).kind).toBe("accepted");
  expect(host.sendInput({ type: "paste", text: "end\x1b[201~" }).kind).toBe("refused");
  host.ingest("\x1b[?2004l");
  expect(host.sendInput(paste).kind).toBe("refused");
  expect(writes).toEqual(["first\rsecond", "\ufeff🌍界", "\x1b[200~first\nsecond\x1b[201~"]);
});

test("focus, mouse, motion and both wheel axes follow the program's reporting modes", async () => {
  const { host, writes } = await session();
  const move = { type: "mouse", action: "move", x: 6, y: 7 } as const;
  for (const event of [focus, click, move, wheel]) expect(host.sendInput(event).kind).toBe("ignored");
  host.ingest("\x1b[?1004h");
  expect(host.sendInput(focus).kind).toBe("accepted");
  expect(host.sendInput({ ...focus, focused: false }).kind).toBe("accepted");
  host.ingest("\x1b[?1004l\x1b[?1003;1006h");
  expect(host.sendInput(focus).kind).toBe("ignored");
  expect(host.sendInput(click).kind).toBe("accepted");
  expect(host.sendInput({ ...click, action: "release" }).kind).toBe("accepted");
  expect(host.sendInput(move).kind).toBe("accepted");
  expect(host.sendInput(move).kind).toBe("ignored");
  expect(host.sendInput({ ...wheel, columns: 1 }).kind).toBe("accepted");
  expect(writes).toEqual([
    "\x1b[I",
    "\x1b[O",
    "\x1b[<0;3;4M",
    "\x1b[<0;3;4m",
    "\x1b[<35;7;8M",
    "\x1b[<64;2;3M".repeat(2) + "\x1b[<67;2;3M",
  ]);
});

test("wheel input leaves local history alone and follows alternate scroll and cursor modes", async () => {
  const { host, writes } = await session();
  host.ingest("line\r\n".repeat(40));
  const before = host.screen();
  expect(host.sendInput(wheel).kind).toBe("ignored");
  expect(host.screen()).toEqual(before);
  host.ingest("\x1b[?1049h");
  expect(host.sendInput(wheel).kind).toBe("accepted");
  host.ingest("\x1b[?1h");
  expect(host.sendInput({ ...wheel, x: GRID.cols }).kind).toBe("ignored");
  expect(() => host.sendInput({ ...wheel, rows: 0x10000 })).toThrow(RangeError);
  expect(host.sendInput(wheel).kind).toBe("accepted");
  host.ingest("\x1b[?1007l");
  expect(host.sendInput(wheel).kind).toBe("ignored");
  expect(writes).toEqual(["\x1b[A".repeat(2), "\x1bOA".repeat(2)]);
});

test("byte adapters receive each whole input once, including ambiguous legacy coordinates", async () => {
  const raw: Uint8Array[] = [];
  const { host, writes } = await session({ writeBytes: (data) => raw.push(data) }, { initialGeometry: large });
  host.ingest("\x1b[?1;1000;1004;2004h");
  const events: SessionInput[] = [up, paste, { ...click, ...high }, { ...wheel, ...high }, focus];
  for (const event of events) expect(host.sendInput(event).kind).toBe("accepted");
  const utf8 = new TextEncoder();
  const report = (button: number) => [27, 91, 77, button, 195, 169];
  expect(raw).toEqual([
    utf8.encode("\x1bOA"),
    utf8.encode("\x1b[200~first\nsecond\x1b[201~"),
    Uint8Array.from(report(32)),
    Uint8Array.from([...report(96), ...report(96)]),
    utf8.encode("\x1b[I"),
  ]);
  expect(writes).toEqual([]);
});

test("a UTF-8 writer sends all and only the mouse packets it can reproduce byte for byte", async () => {
  const { host, writes } = await session({}, { initialGeometry: large });
  const point = { ...click, ...high };
  const scroll = { ...wheel, ...high, columns: 1 };
  host.ingest("\x1b[?1000h");
  expect(host.sendInput(click).kind).toBe("accepted");
  expect(host.sendInput({ ...click, x: 110 }).kind).toBe("unsupported");
  expect(host.sendInput({ ...wheel, x: 110 }).kind).toBe("unsupported");
  expect(host.sendInput(point).kind).toBe("accepted");
  expect(host.sendInput(scroll).kind).toBe("accepted");
  host.ingest("\x1b[?1005h");
  expect(host.sendInput(point).kind).toBe("accepted");
  expect(host.sendInput(scroll).kind).toBe("accepted");
  // Resetting SGR restores fixed-width reports even while mode 1005 still reads as set.
  host.ingest("\x1b[?1006h\x1b[?1006l");
  expect(host.sendInput(point).kind).toBe("accepted");
  expect(host.sendInput(scroll).kind).toBe("accepted");
  expect(host.sendInput({ ...click, x: 110 }).kind).toBe("unsupported");
  const legacy = ["1b5b4d20c3a9", "1b5b4d60c3a9".repeat(2) + "1b5b4d63c3a9"];
  expect(writes.map((text) => Buffer.from(text).toString("hex"))).toEqual([
    "1b5b4d202324",
    ...legacy,
    "1b5b4d20c383c2a9",
    "1b5b4d60c383c2a9".repeat(2) + "1b5b4d63c383c2a9",
    ...legacy,
  ]);
});

test("one byte writer carries local actions, viewer input and mirror replies in order", async () => {
  const writes: Uint8Array[] = [];
  const pty: BytePtyHandle = {
    writeBytes(bytes) {
      expect(this).toBe(pty);
      writes.push(bytes);
    },
    resize() {},
    kill() {},
  };
  const host = await TerminalSessionHost.create({ engine, sessionId: "s", initialGeometry: large, pty });
  hosts.push(host);
  const frames: TerminalServerFrame[] = [];
  const viewer = { send: (frame: TerminalServerFrame) => frames.push(frame) };
  host.attach(viewer, large, false, undefined, { viewer: "v", canDeferQueries: true });
  host.ingest("ab\x1b[?1000h\x1b[6n");
  expect(host.sendInput({ ...click, x: 110, y: 2 }).kind).toBe("accepted");
  host.handle(viewer, { kind: "input", data: "\x1b[Ma\x8f#", binary: true });
  host.handle(viewer, { kind: "input", data: "\ufeff🌍界", seq: 1 });
  host.handle(viewer, { kind: "input", data: "duplicate", seq: 1 });
  host.handle(viewer, { kind: "input", data: "\x1b[I" });
  host.ingest("\x1b[6n");
  expect(frames.at(-1)).toMatchObject({ kind: "output", inputApplied: 1 });
  expect(writes.map((bytes) => Buffer.from(bytes).toString("hex"))).toEqual([
    "1b5b313b3352",
    "1b5b4d208f23",
    "1b5b4d618f23",
    "efbbbff09f8c8de7958c",
    "1b5b49",
    "1b5b313b3352",
  ]);
  host.notifyExit(0);
  expect(host.sendInput(up).kind).toBe("closed");
  host.ingest("\x1b[6n");
  expect(writes).toHaveLength(6);
});

test("a failing byte writer cannot acknowledge its synchronous echo or replay the rest of a viewer's typing", async () => {
  const writes: Uint8Array[] = [];
  const failure = new Error("write failed");
  const host: TerminalSessionHost = await TerminalSessionHost.create({
    sessionId: "s",
    engine,
    initialGeometry: GRID,
    pty: {
      writeBytes(bytes) {
        writes.push(bytes);
        host.ingest("echo");
        throw failure;
      },
      resize() {},
      kill() {},
    },
  });
  hosts.push(host);
  const frames: TerminalServerFrame[] = [];
  const peer = { send: (frame: TerminalServerFrame) => frames.push(frame) };
  const attach = () => host.attach(peer, GRID, false, undefined, { viewer: "v" });
  attach();
  expect(() => host.handle(peer, { kind: "input", seq: 1, data: "界" })).toThrow(failure);
  const echo = frames.find((frame) => frame.kind === "output");
  expect(echo?.data).toBe("echo");
  expect(echo?.inputApplied).toBeUndefined();
  expect(frames.at(-1)?.kind).toBe("error");
  host.handle(peer, { kind: "input", seq: 2, data: "suffix" });
  host.detach(peer);
  attach();
  expect(frames.at(-1)).toMatchObject({ kind: "attached", inputApplied: null });
  expect(writes).toEqual([new TextEncoder().encode("界")]);
});

test("exit when resolving a viewer or query writer cancels the write before any acknowledgement", async () => {
  for (const source of ["numbered", "transient", "raw", "reply"]) {
    const writes: Uint8Array[] = [];
    const pty: BytePtyHandle = { writeBytes: (bytes) => writes.push(bytes), resize() {}, kill() {} };
    const host = await TerminalSessionHost.create({ engine, sessionId: "s", initialGeometry: GRID, pty });
    hosts.push(host);
    const frames: TerminalServerFrame[] = [];
    const peer = { send: (frame: TerminalServerFrame) => frames.push(frame) };
    const attach = () => host.attach(peer, GRID, false, undefined, { viewer: "v", canDeferQueries: true });
    attach();
    const write = pty.writeBytes;
    Object.defineProperty(pty, "writeBytes", {
      get() {
        host.notifyExit(1);
        return write;
      },
    });
    if (source === "numbered") host.handle(peer, { kind: "input", seq: 1, data: "a" });
    if (source === "transient") host.handle(peer, { kind: "input", data: "\x1b[I" });
    if (source === "raw") host.handle(peer, { kind: "input", data: "\x1b[M \x8f#", binary: true });
    if (source === "reply") host.ingest("\x1b[6n\x1b[6n");
    expect(writes).toEqual([]);
    attach();
    expect(frames.at(-2)).toMatchObject({ kind: "attached", inputApplied: 0 });
    expect(frames.at(-1)).toMatchObject({ kind: "exit", code: 1 });
  }
});

test("local input leaves viewer geometry, authority and typing acknowledgements alone", async () => {
  const sizes: unknown[] = [];
  const { host, writes } = await session({ resize: (size) => sizes.push(size) });
  const frames: TerminalServerFrame[] = [];
  const viewer = { send: (frame: TerminalServerFrame) => frames.push(frame) };
  const watcher = { send() {} };
  const other = { send() {} };
  const proposal = { viewer: "one", canDeferQueries: true };
  const small = { cols: 20, rows: 4 };
  host.attach(viewer, GRID, false, undefined, proposal);
  host.handle(viewer, { kind: "input", seq: 1, data: "a" });
  host.attach(other, small, false, undefined, { canDeferQueries: true });
  host.attach(watcher, GRID, true);
  const sent = frames.length;
  expect(host.sendInput(up).kind).toBe("accepted");
  expect(host.sendInput({ type: "paste", text: "hi" }).kind).toBe("accepted");
  host.handle(watcher, { kind: "input", data: "blocked" });
  expect(frames).toHaveLength(sent);
  expect(host.clientCount).toBe(3);
  expect(host.geometry).toEqual(small);
  host.attach(viewer, GRID, false, undefined, proposal);
  expect(frames.at(-1)).toMatchObject({ kind: "attached", inputApplied: 1, geometry: small });
  host.handle(viewer, { kind: "input", seq: 2, data: "b" });
  host.ingest("ok");
  expect(frames.at(-1)).toMatchObject({ kind: "output", inputApplied: 2 });
  expect(writes).toEqual(["a", "\x1b[A", "hi", "b"]);
  expect(sizes).toEqual([small, GRID]);
});

test("an echo, a query reply and the next action survive a broken observer", async () => {
  async function run(observer: "absent" | "reading" | "detached" | "throwing") {
    const received: string[] = [];
    const { host } = await session({
      write(data) {
        received.push(data);
        if (data === "a") host.ingest("abc\x1b[?1h\x1b[6n");
      },
    });
    const healthy: TerminalServerFrame[] = [];
    const peer = { send: (frame: TerminalServerFrame) => healthy.push(frame) };
    const reader = {
      send(frame: TerminalServerFrame) {
        if (frame.kind !== "output") return;
        host.screen();
        if (observer === "throwing") throw new Error("viewer failed");
      },
    };
    if (observer !== "absent") host.attach(reader, GRID, true);
    if (observer === "detached") host.detach(reader);
    host.attach(peer, GRID, false, undefined, { canDeferQueries: true });
    expect(host.sendInput(parseKey("a")).kind).toBe("accepted");
    host.handle(peer, { kind: "viewport", viewport: { cols: 10, rows: 3 } });
    expect(host.sendInput(up).kind).toBe("accepted");
    host.ingest("d\x1b[6n");
    expect(received).toEqual(["a", "\x1b[1;4R", "\x1bOA", "\x1b[1;5R"]);
    return { screen: host.screen(), healthy };
  }
  const control = await run("absent");
  for (const observer of ["reading", "detached", "throwing"] as const) {
    expect(await run(observer)).toEqual(control);
  }
});

for (const binary of [false, true]) {
  test(
    "an uncertain " + (binary ? "byte" : "text") + " write is attempted once, with no fallback or replay",
    async () => {
      for (const delivered of [false, true]) {
        const failure = new Error("write failed");
        let attempts = 0;
        const accepted: string[] = [];
        const fail = () => {
          attempts++;
          if (delivered) accepted.push("x");
          throw failure;
        };
        const { host, writes } = await session(binary ? { writeBytes: fail } : { write: fail });
        const result = host.sendInput(parseKey("x"));
        expect(result.kind).toBe("uncertain");
        if (result.kind === "uncertain") expect(result.cause).toBe(failure);
        const viewer = { send() {} };
        host.attach(viewer, GRID, false, undefined, { viewer: "v" });
        host.detach(viewer);
        host.attach(viewer, GRID, false, undefined, { viewer: "v" });
        expect(attempts).toBe(1);
        expect(accepted).toEqual(delivered ? ["x"] : []);
        expect(writes).toEqual([]);
      }
    },
  );
}

test("an adapter that observes exit while resolving the writer cannot write to the dead process", async () => {
  for (const method of ["write", "writeBytes"]) {
    let attempts = 0;
    const pty: PtyHandle = {
      write() {
        attempts++;
      },
      resize() {},
      kill() {},
    };
    const host = await TerminalSessionHost.create({ sessionId: "s", engine, initialGeometry: GRID, pty });
    hosts.push(host);
    Object.defineProperty(pty, method, {
      get() {
        host.notifyExit(0);
        return () => attempts++;
      },
    });
    expect(host.sendInput(up).kind).toBe("closed");
    expect(attempts).toBe(0);
  }
});

test("exit inside a successful write closes all five inputs while the final screen still accepts output", async () => {
  const calls: string[] = [];
  const { host } = await session({
    write(data) {
      calls.push(data);
      host.notifyExit(0);
    },
  });
  host.ingest("\x1b[?1000;1004;2004h");
  expect(host.sendInput(up).kind).toBe("accepted");
  const checkClosed = () => {
    for (const input of [up, paste, click, wheel, focus]) expect(host.sendInput(input).kind).toBe("closed");
  };
  checkClosed();
  host.ingest("last\x1b[6n");
  expect(host.format()).toContain("last");
  host.dispose();
  checkClosed();
  expect(calls).toEqual(["\x1b[A"]);
});

test("callback input cannot overtake delivery, a resize, another write or a query reply", async () => {
  const nested: string[] = [];
  const writes: string[] = [];
  const probe = (source: string) => {
    const result = host.sendInput(parseKey("q"));
    nested.push(source + " " + result.kind);
  };
  const { host } = await session(
    {
      write(data) {
        writes.push(data);
        if (data !== "q") probe("write");
      },
      writeBytes(bytes) {
        const data = new TextDecoder().decode(bytes);
        writes.push(data);
        if (data !== "q") probe("bytes");
      },
      resize: () => probe("resize"),
      kill: () => probe("kill"),
    },
    {
      policy(proposals) {
        probe("policy");
        return proposals.at(-1)?.viewport ?? null;
      },
    },
  );
  const client = { send: (frame: TerminalServerFrame) => probe(frame.kind) };
  host.attach(client, { cols: 20, rows: 4 }, false, undefined, { viewer: "v", canDeferQueries: true });
  host.handle(client, { kind: "input", data: "a", seq: 1 });
  host.handle(client, { kind: "input", data: "b" });
  host.handle(client, { kind: "input", data: "c", binary: true });
  host.ingest("abc\x1b[6n");
  host.handle(client, { kind: "kill" });
  expect(host.sendInput(up).kind).toBe("accepted");
  expect(nested).toEqual([
    "policy busy",
    "resize busy",
    "attached busy",
    "write busy",
    "write busy",
    "bytes busy",
    "output busy",
    "write busy",
    "kill busy",
    "bytes busy",
  ]);
  expect(writes).toEqual(["a", "b", "c", "\x1b[1;4R", "\x1b[A"]);
});

test("pause and resume callbacks cannot inject local input or leave the host busy", async () => {
  const nested: string[] = [];
  const { host, writes } = await session({
    pause: () => nested.push(host.sendInput(up).kind),
    resume: () => nested.push(host.sendInput(up).kind),
  });
  const peer = { send() {} };
  host.attach(peer, GRID, false, undefined, { viewer: "v" });
  host.handle(peer, { kind: "applied", position: 0 });
  const chunk = "\0".repeat(CONFIRM_EVERY);
  for (let i = 0; i < 8; i++) host.ingest(chunk);
  host.handle(peer, { kind: "applied", position: 8 });
  expect(nested).toEqual(["busy", "busy"]);
  expect(host.sendInput(up).kind).toBe("accepted");
  host.dispose();
  expect(host.sendInput(up).kind).toBe("closed");
  expect(writes).toEqual(["\x1b[A"]);
});
