import { afterEach, expect, test } from "bun:test";
import { parseKey } from "../src/headless/index.ts";
import { TerminalSessionHost, type PtyHandle, type SessionControl } from "../src/server/index.ts";
import { engine, GRID } from "./session-network.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

function terminal() {
  const term = engine.createTerminal({ columns: GRID.cols, rows: GRID.rows });
  cleanup.push(() => term.dispose());
  return term;
}

async function create(pty?: PtyHandle) {
  const writes: string[] = [];
  const host = await TerminalSessionHost.create({
    engine,
    sessionId: "one",
    initialGeometry: GRID,
    pty: pty ?? {
      write(data) {
        writes.push(data);
      },
      resize() {},
      kill() {},
    },
  });
  cleanup.push(() => host.dispose());
  return { host, writes };
}

const enter = parseKey("enter");

test("the same text can be another decision, even in the same program", async () => {
  const { host, writes } = await create();
  const grant = host.grantControl();
  host.ingest("Continue?");
  const send = host.guardInput(grant);
  const prompt = host.screen();
  host.ingest("\r\x1b[2KContinue?");
  expect(host.screen()).toEqual(prompt);
  expect(send(enter)).toEqual({ kind: "stale" });
  expect(writes).toEqual([]);
  expect(host.guardInput(grant)(enter)).toEqual({ kind: "accepted" });
  expect(writes).toEqual(["\r"]);
});

test("headless reads keep a revision current and restore retires it, even for an identical snapshot", () => {
  const term = terminal();
  term.write("ready");
  const revision = term.captureRevision();
  const snapshot = term.snapshot();
  term.format();
  term.screen();
  term.replayBytes();
  expect(revision.current).toBe(true);
  term.restore(snapshot);
  expect(revision.current).toBe(false);
  expect(term.captureRevision().current).toBe(true);
});

test("an input the shell does not echo still supersedes the old decision", async () => {
  const { host, writes } = await create();
  const first = host.guardInput();
  const second = host.guardInput();
  expect(first(enter).kind).toBe("accepted");
  const next = host.guardInput();
  expect(first(enter).kind).toBe("stale");
  expect(second(enter).kind).toBe("stale");
  expect(next(enter).kind).toBe("accepted");
  expect(writes).toEqual(["\r", "\r"]);
});

test("an old grant and an unknown grant never turn into host authority", async () => {
  const { host, writes } = await create();
  const other = await create();
  const grant = host.grantControl();
  const before = host.guardInput(grant);
  grant.revoke();
  host.grantControl();
  expect(before(enter).kind).toBe("revoked");
  expect(host.guardInput(other.host.grantControl())(enter).kind).toBe("revoked");
  const missing = new Map<string, SessionControl>().get("missing");
  // @ts-expect-error A missing grant is never a request for host authority.
  expect(host.guardInput(missing)(enter).kind).toBe("revoked");
  expect(writes).toEqual([]);
});

test("capture is passive, shared for one revision, and independent of observation cursors", async () => {
  const term = terminal();
  const cursor = term.observe();
  const first = await cursor.next();
  const a = term.captureRevision();
  expect(a).toBe(term.captureRevision());
  expect(Object.isFrozen(a)).toBe(true);
  term.write("");
  term.write(new Uint8Array());
  term.encode(enter);
  term.search("?");
  term.colors();
  expect(a.current).toBe(true);
  term.write("\x1b[");
  expect(a.current).toBe(false);
  const b = term.captureRevision();
  expect(b).not.toBe(a);
  const next = await cursor.next();
  if (first.done || next.done) throw Error("Observation ended early");
  expect(next.value.revision).toBe(first.value.revision + 1);
  expect(b.current).toBe(true);
  term.write("?1h");
  expect(b.current).toBe(false);
  expect(new TextDecoder().decode(term.encode(parseKey("up")))).toBe("\x1bOA");
  cursor.dispose();
});

test("a receipt never crosses lifecycle, view or stream changes", () => {
  const t = terminal();
  const actions = [
    () => t.scroll("bottom"),
    () => t.setTheme({ foreground: "#ffeedd" }),
    () => t.setScrollbackBytes(50000),
    () => t.resize(51, 8),
    () => t.write(Uint8Array.of(0xe2)),
    () => t.reset(),
    () => t.endProgram(),
    () => t.endOutput(),
    () => t.dispose(),
  ];
  for (const change of actions) {
    const rev = t.captureRevision();
    expect(rev.current).toBe(true);
    change();
    expect(rev.current).toBe(false);
  }
  expect(() => t.captureRevision()).toThrow(/disposed/);
});

test("failed restore keeps a receipt and raw mutable access retires it", () => {
  const t = terminal();
  const captured = t.captureRevision();
  expect(() => t.restore(new Uint8Array([1, 2, 3]))).toThrow();
  expect(captured.current).toBe(true);
  const raw = t.vt;
  expect(captured.current).toBe(false);
  raw.write("unsafe to track");
  expect(() => t.captureRevision()).toThrow(/raw terminal/);
  t.reset();
  expect(t.captureRevision().current).toBe(true);
});

test("guard against a peer, including binary, numbered and ordinary input, independent of echo", async () => {
  for (const frame of [
    { kind: "input", data: "t", seq: 1 },
    { kind: "input", data: "\x1b[C" },
    { kind: "input", data: "\x1b[M@!!", binary: true },
  ] as const) {
    const { host, writes } = await create();
    const peer = { send() {} };
    host.attach(peer, GRID, false, undefined, { viewer: "peer" });
    const send = host.guardInput();
    host.handle(peer, frame);
    expect(send(enter).kind).toBe("stale");
    expect(writes).toEqual([frame.data]);
    if ("seq" in frame) {
      const fresh = host.guardInput();
      host.handle(peer, frame);
      expect(fresh(enter).kind).toBe("accepted");
    }
  }
});

test("ordinary typing and query replies stay independent of guarded input", async () => {
  const { host, writes } = await create();
  const at = host.guardInput();
  host.ingest("\x1b[6n");
  expect(at(enter).kind).toBe("stale");
  const next = host.guardInput();
  expect(host.sendInput(enter).kind).toBe("accepted");
  expect(next(enter).kind).toBe("stale");
  expect(writes).toEqual(["\x1b[1;1R", "\r"]);
});

test("a refusal and ignored key make no PTY attempt, a later mode change expires confirmation", async () => {
  const { host, writes } = await create();
  const paste = { type: "paste", text: "one\ntwo" } as const;
  const send = host.guardInput();
  expect(send({ ...enter, action: "release" }).kind).toBe("ignored");
  expect(send(paste).kind).toBe("refused");
  host.ingest("\x1b[?2004h");
  expect(send(paste, { allowUnsafe: true }).kind).toBe("stale");
  expect(host.guardInput()(paste).kind).toBe("accepted");
  expect(writes).toEqual(["\x1b[200~one\ntwo\x1b[201~"]);
});

test("resolve adapter getters before the final check, on byte and text writers", async () => {
  for (const binary of [true, false]) {
    const writes: string[] = [];
    let armed = false;
    const change = () => {
      if (armed) {
        armed = false;
        host.ingest("different prompt");
      }
    };
    const { host } = await create({
      resize() {},
      kill() {},
      get write() {
        change();
        return (v: string) => writes.push(v);
      },
      get writeBytes() {
        if (!binary) return undefined;
        change();
        return (b: Uint8Array) => writes.push(new TextDecoder().decode(b));
      },
    } as PtyHandle);
    const send = host.guardInput();
    armed = true;
    expect(send(enter).kind).toBe("stale");
    expect(writes).toEqual([]);
    expect(host.guardInput()(enter).kind).toBe("accepted");
    expect(writes).toEqual(["\r"]);
  }
});

test("an uncertain adapter write consumes the observation, even before a reentrant callback", async () => {
  const writes: string[] = [];
  const error = new Error("after accepting bytes");
  let reentrant: string | undefined;
  const { host } = await create({
    write(v) {
      writes.push(v);
      reentrant = send(enter).kind;
      throw error;
    },
    resize() {},
    kill() {},
  });
  const send = host.guardInput();
  expect(send(enter)).toEqual({ kind: "uncertain", cause: error });
  expect(reentrant).toBe("stale");
  expect(send(enter).kind).toBe("stale");
  expect(writes).toEqual(["\r"]);
});

test("a watcher alone never makes a fresh input stale, resized views and process events do", async () => {
  const { host, writes } = await create();
  const before = host.guardInput();
  const peer = { send() {} };
  host.attach(peer, { cols: 18, rows: 7 }, true);
  host.handle(peer, { kind: "input", data: "Y" });
  expect(before(enter).kind).toBe("accepted");
  const stale = host.guardInput();
  host.attach({ send() {} }, { cols: 18, rows: 7 });
  expect(stale(enter).kind).toBe("stale");
  const last = host.guardInput();
  host.endOutput();
  expect(last(enter).kind).toBe("stale");
  const done = host.guardInput();
  host.notifyExit(0);
  expect(done(enter).kind).toBe("closed");
  host.dispose();
  expect(host.guardInput()(enter).kind).toBe("closed");
  expect(writes).toEqual(["\r"]);
});

test("a guard obtained during PTY delivery cannot escape the adapter, even after an exception", async () => {
  for (const fail of [false, true]) {
    let nested: ReturnType<TerminalSessionHost["guardInput"]> | undefined;
    const writes: string[] = [];
    const { host } = await create({
      write(data) {
        nested = host.guardInput();
        writes.push(data);
        if (fail) throw Error("accepted some bytes");
      },
      resize() {
        nested = host.guardInput();
      },
      kill() {
        nested = host.guardInput();
      },
    });
    const peer = { send() {} };
    host.attach(peer, { cols: 46, rows: 12 });
    expect(nested?.(enter).kind).toBe("stale");
    expect(host.guardInput()(enter).kind).toBe(fail ? "uncertain" : "accepted");
    expect(nested?.(enter).kind).toBe("stale");
    const before = host.guardInput();
    host.handle(peer, { kind: "kill" });
    expect(before(enter).kind).toBe("stale");
    expect(nested?.(enter).kind).toBe("stale");
    expect(writes).toEqual(["\r"]);
  }
});

test("an uncertain writer lookup retires the original decision", async () => {
  let fail = false;
  const { host } = await create({
    get write() {
      if (fail) throw Error("detached writer");
      return (_text: string) => {};
    },
    resize() {},
    kill() {},
  });
  const send = host.guardInput();
  fail = true;
  expect(send(enter).kind).toBe("uncertain");
  fail = false;
  expect(send(enter).kind).toBe("stale");
  expect(host.guardInput()(enter).kind).toBe("accepted");
});

test("a delayed approval cannot cross a real viewer reconnect and another key on the same grant", async () => {
  const { host, writes } = await create();
  const control = host.grantControl();
  const proposal = { viewer: "operator", canScopeInput: true };
  const peer = { send() {}, control };
  host.attach(peer, GRID, false, undefined, proposal);
  const send = host.guardInput(control);
  host.detach(peer);
  const back = { send() {}, control };
  host.attach(back, GRID, false, undefined, proposal);
  host.handle(peer, { kind: "input", seq: 1, data: "detached" });
  host.handle(back, { kind: "input", seq: 1, data: "y" });
  expect(send(enter).kind).toBe("stale");
  expect(writes).toEqual(["y"]);
});

test("reading or discarding a revision leaves the next resize, partial byte, command and reply alone", () => {
  const run = (read: "absent" | "present" | "discarded") => {
    const t = terminal();
    const replies: number[][] = [];
    t.onReply((b) => replies.push([...b]));
    const history = t.trackCommands({ sessionId: "probe", epoch: "A", capacity: 2 });
    t.write("\x1b]133;C\x07\x1b[?2048htext");
    t.write(Uint8Array.of(0xe2));
    const revision = read === "absent" ? undefined : t.captureRevision();
    if (read === "present") {
      expect(revision?.current).toBe(true);
      history.recentStatuses(1);
    }
    if (read === "discarded") {
      expect(() => history.recentStatuses(-1)).toThrow();
    }
    t.write(Uint8Array.of(0x82, 0xac));
    t.resize(32, 11);
    t.write("\x1b[6n\x1b]133;D;3\x07");
    if (read === "present") expect(revision?.current).toBe(false);
    return { screen: t.screen(), replies, outcome: history.last()?.outcome };
  };
  const expected = run("absent");
  expect(expected.replies.length).toBeGreaterThan(0);
  expect(expected.outcome).toBe("failed");
  expect(run("present")).toEqual(expected);
  expect(run("discarded")).toEqual(expected);
});
