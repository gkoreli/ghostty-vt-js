import { beforeAll, expect, test } from "bun:test";
import {
  anyOf, atPrompt, commandEnded, loadEngine, programBlocked, quietFor, TerminalTimeoutError, text, until,
  type Engine, type TerminalEvent, type TerminalReader,
} from "../src/headless/index.ts";
import { TerminalSessionHost } from "../src/server/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";

let engine: Engine;
beforeAll(async () => { engine = await loadEngine(); });
const osc = (s: string) => "\x1b]" + s + "\x07";
const report = (s: string) => osc("7501;" + s);
const blocked = report("state=blocked:kind=permission:id=build/test:msg=QXBwbHk/");
const run = osc("133;C") + "failed\r\n" + osc("133;D;1");

test("the engine separates progress, status, and requests for attention across UTF-8 splits", () => {
  const t = engine.createTerminal();
  try {
    const seen: TerminalEvent[] = [];
    t.onEvent(e => seen.push(e));
    const data = report("state=working:app=ci:progress=0") + blocked + osc("9;hello") + osc("9;4;1;25")
      + "\x1b]777;notify;新しい;body\x1b\\" + report("state=bogus");
    for (const byte of new TextEncoder().encode(data)) t.write(Uint8Array.of(byte));
    expect(seen).toEqual([
      { type: "program-status", status: { id: "", app: "ci", state: "working", kind: "none", progress: 0, title: "", message: "" } },
      { type: "program-status", status: { id: "build/test", app: "", state: "blocked", kind: "permission", progress: null, title: "", message: "Apply?" } },
      { type: "notification", notification: { title: "", body: "hello" } },
      { type: "progress", progress: { state: "set", value: 25 } },
      { type: "notification", notification: { title: "新しい", body: "body" } },
    ]);
    expect(t.programs[1].app).toBe("ci");
    expect(Object.isFrozen(t.programs[0])).toBe(true);
    t.write(report("state=working:id=build:app=runner"));
    expect(t.programs[1].app).toBe("runner");
    t.write(report("state=done:id=build/test") + report("state=done:id=builder"));
    expect(t.programs.at(-2)).toMatchObject({ state: "done", message: "", kind: "none" });
    t.write(report("state=clear:id=build"));
    expect(t.programs.map(p => p.id)).toEqual(["", "builder"]);
    t.write(osc("133;A"));
    expect(t.programs.map(p => p.id)).toEqual(["builder"]);
    t.write("\x1bc");
    expect(t.programs).toHaveLength(0);
    expect(seen.at(-1)).toMatchObject({ type: "program-status", status: { state: "clear", id: "" } });
  } finally { t.dispose(); }
});

test("bound current status by update order, and never reissue notifications on restore", () => {
  const t = engine.createTerminal();
  try {
    const requests: string[] = [];
    t.onEvent(e => { if (e.type === "notification") requests.push(e.notification.body); });
    t.write(Array.from({ length: 256 }, (_, i) => report("state=working:id=p" + i)).join(""));
    t.write(report("state=done:id=p0") + report("state=done:id=p256") + osc("9;once"));
    expect(t.programs).toHaveLength(256);
    expect(t.programs[0].id).toBe("p2");
    expect(t.programs.at(-2)?.id).toBe("p0");
    t.restore(t.snapshot());
    expect(t.programs).toEqual([]);
    expect(requests).toEqual(["once"]);
  } finally { t.dispose(); }
});

test("browser receives the same reports in order without accessing OS notification APIs", async () => {
  const term = await headlessTerminal();
  try {
    const seen: string[] = [];
    term.onProgramStatus(s => seen.push(s.state));
    term.onNotification(n => seen.push(n.title + n.body));
    await new Promise<void>(done => term.write(blocked + osc("777;notify;title;body") + report("state=done"), done));
    expect(seen).toEqual(["blocked", "titlebody", "done"]);
    expect(term.programs[0].kind).toBe("permission");
    term.reset();
    expect(term.programs).toEqual([]);
  } finally { term.dispose(); }
});

test("event waits ignore the past, resolve at the first matching event and retain that exact record after eviction", async () => {
  const t = engine.createTerminal();
  try {
    t.trackCommands({ sessionId: "s", epoch: "a", capacity: 1, maxOutputLength: 64 });
    t.write(run + blocked);
    const command = until(t, commandEnded());
    const permission = until(t, programBlocked({ id: "build/test", kind: "permission" }));
    t.write(report("state=blocked:kind=question:id=build/test") + report("state=blocked:kind=permission:id=other")
      + blocked + report("state=done:id=build/test") + run + run);
    expect((await permission).status).toMatchObject({ kind: "permission", id: "build/test", message: "Apply?" });
    expect((await command).indexed).toMatchObject({ id: { ordinal: 2 }, output: { kind: "text", text: "failed" } });
    expect(t.commands?.last()?.id.ordinal).toBe(3);
  } finally { t.dispose(); }
});

test("state waits see existing text, exclude marked input and match soft wraps across writes", async () => {
  const t = engine.createTerminal({ columns: 8 });
  try {
    t.write(osc("133;A") + "$ " + osc("133;B") + "ready");
    expect((await until(t, atPrompt())).type).toBe("prompt");
    expect((await until(t, text("ready", { in: "screen" }))).type).toBe("text");
    const result = until(t, anyOf(text("ready"), commandEnded()));
    t.write("\r\n" + run);
    expect((await result).type).toBe("command");
    const found = until(t, text("listening on port"));
    t.write("listening ");
    t.write("on port");
    expect((await found).screen.lines.some(line => line.wraps)).toBe(true);
    const quiet = until(t, anyOf(quietFor(3), commandEnded()));
    t.write("again");
    expect(await quiet).toEqual({ type: "quiet", ms: 3 });
  } finally { t.dispose(); }
});

test("deadline carries the last screen, and abort, reset, restore and disposal release observers", async () => {
  const t = engine.createTerminal();
  const snapshot = t.snapshot();
  const controller = new AbortController();
  const abandoned = until(t, quietFor(60_000), { signal: controller.signal });
  controller.abort(new Error("cancelled"));
  await expect(abandoned).rejects.toThrow("cancelled");
  await expect(until(t, text("present"), { signal: controller.signal })).rejects.toThrow("cancelled");
  const timeout = until(t, commandEnded(), { timeout: 2 });
  t.write("waiting");
  const e = await timeout.catch(reason => reason);
  expect(e).toBeInstanceOf(TerminalTimeoutError);
  expect(e.screen.lines[0].text).toBe("waiting");
  expect(t["activity"].observed).toBe(false);
  for (const change of [() => t.reset(), () => t.restore(snapshot), () => t.dispose()]) {
    const pending = until(t, commandEnded());
    change();
    await expect(pending).rejects.toThrow(/observation ended/);
    expect(t["activity"].observed).toBe(false);
  }
  await expect(until(t, commandEnded())).rejects.toThrow(/disposed/);
});

test("a single reader can inspect a session through exit without a viewer or extra replies", async () => {
  const writes: string[] = [];
  const host = await TerminalSessionHost.create({
    engine, sessionId: "read", initialGeometry: { cols: 24, rows: 3 },
    pty: { write(data) { writes.push(data); }, resize() {}, kill() {} },
  });
  const local = engine.createTerminal({ columns: 24, rows: 3, scrollback: 1000, theme: {} });
  const inspect = (reader: TerminalReader) => {
    const range = reader.search("error")[0]!;
    const match = reader.formatBytes({ range });
    expect(new TextDecoder().decode(match)).toBe("ERROR");
    structuredClone(match, { transfer: [match.buffer] });
    expect(reader.memoryUsage().totalBytes).toBeGreaterThan(0);
    return [reader.screen({ scrollback: 12 }), reader.format({ range }), reader.colors()];
  };
  try {
    const feed = (data: string) => { host.ingest(data); local.write(data); };
    feed("\x1b[31mERROR\x1b[0m 漢字\r\ntwo\r\nthree\r\nfour\x1b[6n");
    expect(inspect(host)).toEqual(inspect(local));
    expect(host.clientCount).toBe(0);
    feed("!\x1b[6n");
    expect(writes).toEqual(["\x1b[3;5R", "\x1b[3;6R"]);
    host.notifyExit(0);
    local.endProgram();
    feed(" trailing\x1b[6n");
    expect(inspect(host)).toEqual(inspect(local));
    expect(host.format()).toContain("four! trailing");
    expect(writes).toHaveLength(2);
  } finally { local.dispose(); host.dispose(); }
  expect(() => host.screen()).toThrow(/disposed/);
});

test("an unattended session uses its own mirror without publishing command evidence or duplicating PTY replies", async () => {
  const writes: unknown[] = [];
  const host = await TerminalSessionHost.create({
    sessionId: "s", initialGeometry: { cols: 40, rows: 4 },
    pty: { write(data) { writes.push(data); }, resize() {}, kill() {} },
  });
  try {
    host.trackCommands({ epoch: "a", capacity: 2, maxOutputLength: 64 });
    const first = host.until(commandEnded());
    host.ingest(run + blocked + "\x1b[6n");
    expect((await first).indexed?.id).toEqual({ sessionId: "s", epoch: "a", ordinal: 1 });
    expect(host.programs[0].kind).toBe("permission");
    expect(writes).toHaveLength(1);
    const next = host.until(commandEnded());
    host.ingest(osc("133;C"));
    host.notifyExit(0);
    await expect(next).rejects.toThrow(/observation ended/);
    await expect(host.until(commandEnded())).rejects.toThrow(/observation ended/);
    expect(host.programs).toEqual([]);
    expect(host.commands?.last()?.outcome).toBe("interrupted");
    const frames: unknown[] = [];
    host.attach({ send(frame) { frames.push(frame); } }, { cols: 40, rows: 4 }, true);
    host.notifyExit(13);
    expect(frames).toEqual([expect.objectContaining({ kind: "attached" }), { kind: "exit", code: 0 }]);
  } finally { host.dispose(); }
});
