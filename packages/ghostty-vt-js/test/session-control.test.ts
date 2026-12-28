import { afterEach, expect, test } from "bun:test";
import { parseKey } from "../src/headless/index.ts";
import { TYPING_RUN_MS } from "../src/protocol/typed-input.ts";
import type { TerminalClientFrame, TerminalServerFrame } from "../src/protocol/index.ts";
import type { SessionControl, TerminalClient, TerminalSessionHostOptions } from "../src/server/index.ts";
import { GRID, Page, program, random } from "./session-network.ts";

const small = { cols: 20, rows: 4 };
const input = (seq: number, data: string) => ({ kind: "input", data, seq }) as const;

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const release of cleanup.splice(0)) release();
});

async function setup(options: Partial<TerminalSessionHostOptions> = {}) {
  const { host, got } = await program(false, options);
  const page = new Page(host);
  cleanup.push(() => {
    page.screen.dispose();
    host.dispose();
  });
  function connect(control?: SessionControl | null) {
    page.connect();
    if (control !== undefined) Object.assign(page.connection!.client, { control });
    return page.connection!;
  }
  function join(control?: SessionControl | null) {
    const wire = connect(control);
    page.settle();
    return wire;
  }
  return { host, page, got, connect, join };
}

test("a server-imposed watch between two writable connections retires pending typing", async () => {
  const { host, got, page, connect, join } = await setup();
  host.detach(join().client);
  page.cut();
  page.type("y");
  const peer = { send() {} };
  host.attach(peer, GRID);
  host.handle(peer, { kind: "input", data: "n" });
  host.ingest("Next question?");
  const watch = connect();
  const attach = JSON.parse(watch.up.shift()!);
  host.handle(watch.client, { ...attach, watch: true });
  page.settle();
  page.clock += TYPING_RUN_MS;
  page.type("during watch");
  page.viewer.input("paste", "paste");
  page.viewer.input("click", "mouse");
  page.viewer.propose({ cols: 80, rows: 24 });
  const during = [...watch.up];
  page.cut();
  page.type("offline while watching");
  join();
  expect(got).toEqual(["n"]);
  expect(page.lost).toBe(1);
  expect(during).toEqual([]);
  page.type("new");
  page.settle();
  expect(got).toEqual(["n", "new"]);
});

test("one grant spans sockets, preserves a silent acceptance and retries the rest in order", async () => {
  const { host, got, page, join } = await setup({ maxLagMs: Infinity });
  const control = host.grantControl();
  const old = join(control);
  page.type("once");
  page.up();
  page.type("in flight");
  page.cut();
  page.viewer.input("offline", "paste");
  join(control);
  host.handle(old.client, JSON.parse(old.up.shift()!));
  page.type("after");
  page.settle();
  expect(got).toEqual(["once", "in flight", "offline", "after"]);
  expect(page.lost).toBe(0);
  expect(host.clientCount).toBe(1);
});

test("a writer offline for the entire handoff cannot replay even after losing the first new screen", async () => {
  const { host, page, got, connect, join } = await setup({ maxLagMs: Infinity });
  const first = host.grantControl();
  const wire = join(first);
  host.detach(wire.client);
  page.cut();
  page.type("y");
  first.revoke();
  const second = host.grantControl();
  expect(second.sendInput({ type: "paste", text: "n" })).toEqual({ kind: "accepted" });
  second.revoke();
  const next = host.grantControl();
  connect(next);
  page.up();
  page.cut();
  page.viewer.input("es\r", "paste");
  join(next);
  page.type("same run");
  page.settle();
  expect(got).toEqual(["n"]);
  expect(page.lost).toBe(1);
  page.clock += TYPING_RUN_MS;
  page.cut();
  page.type("fresh");
  join(next);
  expect(got).toEqual(["n", "fresh"]);
  expect(page.lost).toBe(1);
});

test("a grant starts at its first confirmed scope, never with earlier keystrokes", async () => {
  const { host, got, page, connect } = await setup();
  const control = host.grantControl();
  page.type("before");
  connect(control);
  page.type("while connecting");
  page.settle();
  expect([got, page.lost]).toEqual([[], 1]);
  page.clock += TYPING_RUN_MS;
  page.type("first");
  page.settle();
  expect(got).toEqual(["first"]);
});

test("revocation leaves a live viewer and its screen intact and retires only unaccepted typing", async () => {
  for (const pending of [false, true]) {
    const { host, page, got, join } = await setup();
    const control = host.grantControl();
    const wire = join(control);
    page.type("accepted");
    page.up();
    if (pending) page.type("pending");
    control.revoke();
    control.revoke();
    expect(wire.down.map((raw) => JSON.parse(raw))).toEqual([{ kind: "control-revoked", inputApplied: 1 }]);
    page.settle();
    expect(page.lost).toBe(Number(pending));
    page.clock += TYPING_RUN_MS;
    page.type("ignored");
    page.viewer.input("click", "mouse");
    page.viewer.propose(small);
    expect(wire.up).toEqual([]);
    host.ingest("still here\x1b[6n");
    page.settle();
    expect(got).toEqual(["accepted", "\x1b[1;11R"]);
    expect(host.clientCount).toBe(1);
    expect(page.screens).toBe(1);
    expect(page.screen.screen()).toEqual(host.screen());
    join(host.grantControl());
    page.type("new");
    page.settle();
    expect(got.at(-1)).toBe("new");
    expect(page.lost).toBe(Number(pending));
  }
});

test("a lost revocation, a late attach and delayed frames cannot use or replace the successor", async () => {
  let killed = 0;
  const writes: string[] = [];
  const { host, page, connect, join } = await setup({
    pty: {
      write: (text) => writes.push(text),
      writeBytes: () => writes.push("binary"),
      resize() {},
      kill() {
        killed++;
      },
    },
  });
  const old = host.grantControl();
  const wire = connect(old);
  const attach: TerminalClientFrame = JSON.parse(wire.up[0]!);
  page.settle();
  page.type("pending");
  old.revoke();
  wire.down.length = 0;
  page.up();
  const late: TerminalClientFrame[] = [
    input(1, "old"),
    { kind: "input", data: "\x1b[I" },
    { kind: "input", data: "\x1b[M \x8f#", binary: true },
    { kind: "viewport", viewport: small },
    { kind: "kill" },
  ];
  for (const frame of late) host.handle(wire.client, frame);
  expect([writes, killed, host.geometry]).toEqual([[], 0, GRID]);
  const next = host.grantControl();
  join(next);
  host.handle(wire.client, attach);
  for (const frame of late) host.handle(wire.client, frame);
  page.clock += TYPING_RUN_MS;
  page.type("now");
  page.settle();
  expect(page.lost).toBe(1);
  expect([writes, killed, host.geometry, host.clientCount]).toEqual([["now"], 0, GRID, 1]);
});

test("the owner can retire a local task without affecting other grants, mode-aware input or replies", async () => {
  const { host, got } = await setup();
  const task = host.grantControl();
  const send = task.sendInput;
  const peer = host.grantControl();
  host.ingest("\x1b[?1h");
  expect(send(parseKey("up"))).toEqual({ kind: "accepted" });
  const paste = { type: "paste", text: "one\ntwo" } as const;
  expect(send(paste)).toEqual({ kind: "refused" });
  expect(send(paste, { allowUnsafe: true })).toEqual({ kind: "accepted" });
  task.revoke();
  expect(send(parseKey("up"))).toEqual({ kind: "revoked" });
  expect(send(paste, { allowUnsafe: true })).toEqual({ kind: "revoked" });
  host.ingest("\x1b[?1l\x1b[6n");
  expect(peer.sendInput(parseKey("up")).kind).toBe("accepted");
  expect(host.sendInput(parseKey("down")).kind).toBe("accepted");
  expect(got).toEqual(["\x1bOA", "one\rtwo", "\x1b[1;1R", "\x1b[A", "\x1b[B"]);
  host.notifyExit(0);
  expect(peer.sendInput(parseKey("up")).kind).toBe("closed");
  host.ingest("tail\x1b[6n");
  expect(host.format()).toBe("tail");
  expect(got).toHaveLength(5);
});

test("a handoff during an input-driven resize cancels the pending write and its deferred successor", async () => {
  let onResize: (() => void) | undefined;
  const writes: string[] = [];
  const { host, join, page } = await setup({
    pty: {
      write: (data) => writes.push(data),
      resize() {
        onResize?.();
      },
      kill() {},
    },
  });
  const old = host.grantControl();
  const wire = join(old);
  host.attach({ send() {} }, small);
  page.settle();
  onResize = () => {
    onResize = undefined;
    host.handle(wire.client, input(2, "tail"));
    old.revoke();
  };
  page.type("start");
  page.settle();
  expect([writes, page.lost, host.geometry]).toEqual([[], 1, small]);
  expect(page.screen.screen()).toEqual(host.screen());
});

test("revoking from the size policy cannot put the old proposal back", async () => {
  const { host, join } = await setup();
  const control = host.grantControl();
  host.attach({ send() {} }, small);
  join(control);
  host.setSizePolicy((proposals) => {
    control.revoke();
    return proposals.at(-1)?.viewport ?? null;
  });
  expect(host.geometry).toEqual(small);
});

test("the last authority check follows adapter lookup on every write path", async () => {
  for (const kind of ["numbered", "text", "binary", "local", "kill"]) {
    let called = false;
    const { host, join } = await setup();
    const control = host.grantControl();
    const client = join(control).client;
    const key = kind === "kill" ? "kill" : kind === "binary" || kind === "local" ? "writeBytes" : "write";
    Object.defineProperty(host["pty"], key, {
      get() {
        control.revoke();
        return () => {
          called = true;
        };
      },
    });
    if (kind === "numbered") host.handle(client, input(1, "a"));
    if (kind === "text") host.handle(client, { kind: "input", data: "\x1b[I" });
    if (kind === "binary") host.handle(client, { kind: "input", data: "\x1b[M \x8f#", binary: true });
    if (kind === "local") expect(control.sendInput(parseKey("up"))).toEqual({ kind: "revoked" });
    if (kind === "kill") host.handle(client, { kind: "kill" });
    expect(called).toBe(false);
  }
});

test("a previous grant's return or throw cannot advance or poison the next writer's sequence", async () => {
  for (const fail of [false, true]) {
    const writes: string[] = [];
    const { host, page, join } = await setup({
      pty: {
        write(data) {
          writes.push(data);
          if (data !== "old") return;
          old.revoke();
          join(next);
          if (fail) throw new Error("uncertain");
        },
        resize() {},
        kill() {},
      },
    });
    const old = host.grantControl();
    const next = host.grantControl();
    join(old);
    page.type("old");
    if (fail) expect(() => page.up()).toThrow("uncertain");
    else page.up();
    page.clock += TYPING_RUN_MS;
    page.type("new");
    page.settle();
    join(next);
    expect(writes).toEqual(["old", "new"]);
    expect(page.lost).toBe(1);
  }
});

test("a grant belongs to its host, and neither a frame nor a viewer name conveys it", async () => {
  const { host, got, page, connect } = await setup();
  const foreign = (await setup()).host.grantControl();
  const control = host.grantControl();
  const viewer = connect(control);
  const attach = JSON.parse(viewer.up[0]!);
  page.up();
  const { inputScope } = JSON.parse(viewer.down[0]!);
  page.settle();
  for (const invalid of [foreign, { ...control }, inputScope]) {
    const errors: TerminalServerFrame[] = [];
    const client: TerminalClient = { send: (frame) => errors.push(frame), control: invalid };
    host.handle(client, attach);
    host.handle(client, input(1, "invalid"));
    expect(errors).toMatchObject([{ kind: "error" }]);
  }
  const watch = { send() {}, control: null };
  host.handle(watch, { ...attach, viewer: "watch", control, inputScope });
  host.handle(watch, { ...attach, viewer: "watch", watch: false });
  host.handle(watch, input(1, "forged"));
  page.type("valid");
  page.settle();
  expect(got).toEqual(["valid"]);
});

test("losing both screens around a watch interval cannot restore the old shared queue", async () => {
  const { host, got, connect, page, join } = await setup();
  host.detach(join().client);
  page.cut();
  page.type("stale");
  for (const role of [null, undefined]) {
    const wire = connect(role);
    page.up();
    host.detach(wire.client);
    page.cut();
  }
  join();
  expect([got, page.lost]).toEqual([[], 1]);
});

test("a lost first screen after viewer eviction cannot turn an old acceptance into a duplicate", async () => {
  const { host, page, got, connect, join } = await setup();
  const control = host.grantControl();
  const wire = join(control);
  page.type("accepted");
  page.up();
  host.detach(wire.client);
  page.cut();
  for (let i = 0; i < 256; i++) {
    const other = { send() {} };
    host.attach(other, GRID, true, undefined, { viewer: String(i) });
    host.detach(other);
  }
  connect(control);
  page.up();
  page.cut();
  join(control);
  expect([got, page.lost]).toEqual([["accepted"], 1]);
});

test("an older client can still share or watch, but cannot take a grant it cannot retire", async () => {
  const { host, got } = await setup();
  const frames: TerminalServerFrame[] = [];
  const send = (frame: TerminalServerFrame) => frames.push(frame);
  const control = host.grantControl();
  const old = { send, control };
  host.attach(old, small, false, undefined, { viewer: "old" });
  host.handle(old, input(1, "stale"));
  expect(frames).toMatchObject([{ kind: "error" }]);
  expect([host.clientCount, host.geometry]).toEqual([0, GRID]);
  const shared = { send };
  const watcher = { send, control: null };
  host.attach(shared, GRID);
  host.attach(watcher, small);
  const missing: TerminalClient = { send, control: new Map<string, SessionControl>().get("gone") };
  host.attach(missing, small);
  host.handle(shared, { kind: "input", data: "shared" });
  host.handle(watcher, { kind: "input", data: "watch" });
  host.handle(missing, { kind: "input", data: "not granted" });
  expect(got).toEqual(["shared"]);
  expect(host.geometry).toEqual(GRID);
  expect(frames[1]).not.toHaveProperty("inputScope");
  expect(frames[2]).not.toHaveProperty("inputScope");
});

test("a connection cannot pick up a replacement grant through a mutable client object", async () => {
  const { host, got, connect, page, join } = await setup();
  const old = host.grantControl();
  const wire = connect(old);
  const attach = JSON.parse(wire.up[0]!);
  page.settle();
  old.revoke();
  const next = host.grantControl();
  join(next);
  Object.assign(wire.client, { control: next });
  host.handle(wire.client, attach);
  host.handle(wire.client, input(1, "old"));
  page.type("new");
  page.settle();
  expect(got).toEqual(["new"]);
});

test("all clients lose control before callbacks, including query authority when a transport fails", async () => {
  const failures: unknown[] = [];
  const { host, got, page, join } = await setup({ onClientError: (_, error) => failures.push(error) });
  const control = host.grantControl();
  const failure = new Error("gone");
  const broken: TerminalClient = {
    control,
    send(frame) {
      if (frame.kind !== "control-revoked") return;
      host.handle(peer.client, input(1, "stale"));
      host.ingest("a\x1b[6n");
      throw failure;
    },
  };
  host.attach(broken, small, false, undefined, { canScopeInput: true });
  const peer = join(control);
  control.revoke();
  page.settle();
  await Promise.resolve();
  expect(failures).toEqual([failure]);
  expect(got).toEqual(["\x1b[1;2R"]);
  expect(host.clientCount).toBe(1);
  expect(page.screen.screen()).toEqual(host.screen());
});

test("repeated socket loss and control changes deliver each key at most once in its original turn", async () => {
  const next = random(428);
  let turn = 1;
  const delivered: { turn: number; data: string }[] = [];
  const { host, page, connect, join } = await setup({
    pty: { write: (data) => delivered.push({ turn, data }), resize() {}, kill() {} },
  });
  let control = host.grantControl();
  join(control);
  for (let step = 1; step <= 2_000; step++) {
    page.clock += Math.floor(next() * 900);
    if (next() < 0.07) {
      control.revoke();
      turn++;
      control = host.grantControl();
    }
    if (next() < 0.15) page.cut();
    if (!page.connection && next() < 0.6) connect(control);
    if (next() < 0.65) page.viewer.input([turn, step].join("/"), next() < 0.5 ? "keyboard" : "paste");
    if (next() < 0.25) host.ingest(".");
    if (next() < 0.15) page.connection?.down.shift();
    for (let i = Math.floor(next() * 4); i > 0; i--) page.up();
    for (let i = Math.floor(next() * 4); i > 0; i--) page.down();
  }
  join(control);
  page.clock += TYPING_RUN_MS;
  page.type([turn, 2_001].join("/"));
  page.settle();
  expect(delivered.length).toBeGreaterThan(100);
  expect(delivered.at(-1)?.data).toBe([turn, 2_001].join("/"));
  let last = 0;
  for (const { turn: accepted, data } of delivered) {
    const [typed, step] = data.split("/").map(Number);
    expect(typed).toBe(accepted);
    expect(step!).toBeGreaterThan(last);
    last = step!;
  }
  expect(page.screen.screen()).toEqual(host.screen());
});
