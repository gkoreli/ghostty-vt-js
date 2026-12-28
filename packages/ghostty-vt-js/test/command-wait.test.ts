import { afterEach, expect, spyOn, test } from "bun:test";
import { getEventListeners } from "node:events";
import {
  anyOf,
  commandEnded,
  loadEngine,
  programBlocked,
  TerminalTimeoutError,
  text,
  until,
  type CommandId,
  type IndexedCommand,
  type ObservableTerminal,
} from "../src/headless/index.ts";
import { TerminalSessionHost } from "../src/server/index.ts";

const engine = await loadEngine();
const options = { sessionId: "s", epoch: "e", capacity: 1, maxOutputLength: 64 };
const mark = (s: string) => "\x1b]133;" + s + "\x07";
const start = mark("C;cmdline_url=private");
const finish = (code: number) => "\r\n" + mark("D;" + code);
const later = start + "later" + finish(7);
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

async function open(kind: "headless" | "host") {
  if (kind === "headless") {
    const terminal = engine.createTerminal();
    cleanup.push(() => terminal.dispose());
    return {
      terminal,
      history: terminal.trackCommands(options),
      write: (s: string) => terminal.write(s),
      exit: () => terminal.endProgram(),
    };
  }
  const host = await TerminalSessionHost.create({
    sessionId: options.sessionId,
    initialGeometry: { cols: 80, rows: 24 },
    engine,
    pty: { writeBytes() {}, resize() {}, kill() {} },
  });
  cleanup.push(() => host.dispose());
  return {
    terminal: host,
    history: host.trackCommands(options),
    write: (s: string) => host.ingest(s),
    exit: () => host.notifyExit(42),
  };
}

async function exact(terminal: ObservableTerminal, id: CommandId): Promise<IndexedCommand> {
  const result = await terminal.until(commandEnded(id), { timeout: 500 });
  if (result.type === "command-unavailable") throw new Error(result.reason);
  return result.indexed;
}

for (const kind of ["headless", "host"] as const) {
  test(kind + " resolves an already finished ID from history and leaves the next end untouched", async () => {
    const { terminal, history, write } = await open(kind);
    write(start + "first" + finish(3));
    const first = history.last()!;
    const retained = exact(terminal, { ...first.id });
    const next = terminal.until(commandEnded());
    write(later);
    expect(await retained).toBe(first);
    expect((await next).indexed?.id.ordinal).toBe(2);
    expect(history.get(first.id)).toBeUndefined();
    expect(await until(terminal, commandEnded(first.id), { timeout: 0 })).toEqual({
      type: "command-unavailable",
      id: first.id,
      reason: "evicted",
    });
  });

  test(kind + " active waiters keep the exact outcome even when another end evicts it in the same write", async () => {
    const { terminal, history, write } = await open(kind);
    write(start);
    const id = history.running!.id;
    const a = exact(terminal, id),
      b = exact(terminal, { ...id });
    write("failed" + finish(3) + later);
    const result = await a;
    expect(await b).toBe(result);
    expect(Object.isFrozen(result)).toBe(true);
    expect(result).toMatchObject({
      id,
      outcome: "failed",
      exitCode: 3,
      commandLine: null,
      output: { kind: "text", text: "failed" },
    });
    expect(history.get(id)).toBeUndefined();
    expect(history.last()?.id.ordinal).toBe(2);
  });

  test(kind + " replacement and RIS settle the interrupted ID before a later command ends", async () => {
    for (const boundary of ["", "\x1bc"]) {
      const { terminal, history, write } = await open(kind);
      write(start + "unfinished");
      const id = history.running!.id;
      const current = exact(terminal, id);
      const next = terminal.until(commandEnded());
      write(boundary + later);
      expect(await current).toMatchObject({
        id,
        outcome: "interrupted",
        exitCode: null,
        endedAt: null,
        output: { kind: "unavailable", reason: "interrupted" },
      });
      expect((await next).indexed?.id.ordinal).toBe(2);
      expect(history.get(id)).toBeUndefined();
    }
  });

  test(kind + " exit interrupts the known command and keeps it readable while ordinary waits end", async () => {
    const { terminal, history, write, exit } = await open(kind);
    write(start);
    const id = history.running!.id;
    const current = exact(terminal, id);
    const generic = terminal.until(commandEnded()).catch((e) => e);
    exit();
    expect((await generic).message).toContain("observation ended");
    const result = await current;
    expect(result).toMatchObject({ id, outcome: "interrupted", exitCode: null, endedAt: null });
    write(later);
    expect(await exact(terminal, id)).toBe(result);
    expect(history.last()).toBe(result);
  });

  test(kind + " unavailable IDs never claim a future command or a lookalike in another epoch", async () => {
    const { terminal, history, write } = await open(kind);
    write(start);
    const current = history.running!.id;
    const cases = [
      [{ ...current, sessionId: "other" }, "other-session"],
      [{ ...current, epoch: "other" }, "other-epoch"],
      [{ ...current, ordinal: 2 }, "not-observed"],
    ] as const;
    const results = cases.map(([id]) => terminal.until(commandEnded(id), { timeout: 0 }));
    write(finish(0) + later);
    for (const [i, [id, reason]] of cases.entries()) {
      expect(await results[i]).toEqual({ type: "command-unavailable", id, reason });
    }
    history.dispose();
    expect(await terminal.until(commandEnded(current), { timeout: 0 })).toEqual({
      type: "command-unavailable",
      id: current,
      reason: "not-tracked",
    });
  });

  test(
    kind + " an explicit end without a status stays distinct from interruption and can be read after exit",
    async () => {
      const { terminal, history, write, exit } = await open(kind);
      write(start);
      const id = history.running!.id;
      const current = exact(terminal, id);
      write("output\r\n" + mark("D"));
      exit();
      const record = await current;
      expect(record.outcome).toBe("unknown");
      expect(record.endedAt).toBeNumber();
      expect(record.exitCode).toBeNull();
      expect(await exact(terminal, id)).toBe(record);
    },
  );

  test(kind + " anyOf follows exact outcomes, matching states and earlier program reports in order", async () => {
    const { terminal, history, write } = await open(kind);
    write(start + "ready");
    const target = commandEnded(history.running!.id);
    const state = terminal.until(anyOf(target, text("ready")));
    const event = until(terminal, anyOf(target, programBlocked()));
    const finishFirst = terminal.until(anyOf(text("later"), target));
    write("\x1b]7501;state=blocked:kind=permission:id=ci\x07" + finish(0) + later);
    expect((await state).type).toBe("text");
    expect((await event).type).toBe("blocked");
    const result = await finishFirst;
    if (result.type !== "indexed-command") throw new Error("The first completion was lost");
    expect(result.indexed.outcome).toBe("succeeded");
    expect((await terminal.until(anyOf(target, text("later")))).type).toBe("command-unavailable");
    expect((await terminal.until(anyOf(text("later"), target))).type).toBe("text");
  });

  test(kind + " stopping command tracking releases only its own waiters", async () => {
    const { terminal, history, write } = await open(kind);
    write(start);
    const id = history.running!.id;
    const pending = terminal.until(commandEnded(id));
    const next = terminal.until(commandEnded());
    history.dispose();
    const replacement = terminal.trackCommands({ ...options, epoch: "replacement" });
    write(later);
    expect(await pending).toEqual({ type: "command-unavailable", id, reason: "not-tracked" });
    expect((await next).indexed).toBe(replacement.last());
    expect(replacement.last()?.id.ordinal).toBe(id.ordinal);
    expect(await terminal.until(commandEnded(id))).toEqual({ type: "command-unavailable", id, reason: "other-epoch" });
  });

  test(kind + " cancellation and timeout release losing waiters without affecting peers", async () => {
    const { terminal, history, write } = await open(kind);
    write(start + "running");
    const id = history.running!.id;
    const target = commandEnded(id);
    const controller = new AbortController();
    const { signal } = controller;
    const cancelled = terminal.until(anyOf(target, text("late")), { signal });
    const survivor = exact(terminal, id);
    expect(getEventListeners(signal, "abort")).toHaveLength(1);
    controller.abort(new Error("cancelled"));
    await expect(cancelled).rejects.toThrow("cancelled");
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    const failure = await terminal.until(target, { timeout: 0 }).catch((error) => error);
    expect(failure).toBeInstanceOf(TerminalTimeoutError);
    expect(failure.screen.lines[0].text).toContain("running");
    write(finish(0));
    expect((await survivor).outcome).toBe("succeeded");
    await expect(terminal.until(target, { signal })).rejects.toThrow("cancelled");
    await expect(terminal.until(target, { timeout: -1 })).rejects.toThrow(RangeError);
  });
}

test("a wait binds the ID by value without retaining extra fields or exposing discarded text", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const history = t.trackCommands({ ...options, maxOutputLength: 0 });
  t.write(start);
  const id = history.running!.id;
  const copy = { ...id, note: "not part of a command identity" };
  const target = commandEnded(copy);
  copy.ordinal = 9;
  expect(Object.isFrozen(target.id)).toBe(true);
  expect(target.id).toEqual(id);
  const result = t.until(target);
  t.write("secret" + finish(0));
  const record = history.get(id)!;
  expect(record).toMatchObject({ commandLine: null, output: { kind: "unavailable", reason: "not-captured" } });
  expect(await result).toEqual({ type: "indexed-command", indexed: record });
  expect(await t.until(target)).toEqual({ type: "indexed-command", indexed: record });
});

test("an invalid or absent ID cannot silently turn into a wait for the next end", () => {
  // @ts-expect-error The explicit argument must identify an observed command.
  expect(() => commandEnded(undefined)).toThrow(TypeError);
  const id = { sessionId: "s", epoch: "e", ordinal: 1 };
  for (const ordinal of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => commandEnded({ ...id, ordinal })).toThrow(RangeError);
  }
  for (const wrong of [{ epoch: "" }, { sessionId: "  " }]) {
    expect(() => commandEnded({ ...id, ...wrong })).toThrow(TypeError);
  }
});

test("a command finishing during the initial read of another alternative cannot fall between lookup and subscription", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const history = t.trackCommands(options);
  t.write(start);
  const id = history.running!.id;
  const read = t.screen.bind(t);
  const screen = spyOn(t, "screen").mockImplementationOnce(() => {
    const view = read();
    t.write(finish(0) + later);
    return view;
  });
  const result = await t.until(anyOf(commandEnded(id), text("other")), { timeout: 30 });
  screen.mockRestore();
  expect(result).toMatchObject({ type: "indexed-command", indexed: { id, outcome: "succeeded" } });
});

test("after exit only retained command evidence can satisfy a mixed wait", async () => {
  const { terminal, history, write, exit } = await open("host");
  write(later);
  const record = history.last()!;
  exit();
  const wait = terminal.until(anyOf(text("later"), commandEnded(record.id)));
  expect(await wait).toEqual({ type: "indexed-command", indexed: record });
});

test("an exact wait started at a shell step captures that command even in a single write", async () => {
  const t = engine.createTerminal({ now: () => 42 });
  cleanup.push(() => t.dispose());
  const history = t.trackCommands(options);
  const pending: Promise<IndexedCommand>[] = [];
  t.onEvent((event) => {
    if (event.type === "shell-step" && event.step.kind === "output") {
      pending.push(exact(t, history.running!.id));
    }
  });
  t.write(start + "same" + finish(2) + start + "same" + finish(0));
  const records = await Promise.all(pending);
  expect(records.map((r) => [r.id.ordinal, r.startedAt, r.exitCode])).toEqual([
    [1, 42, 2],
    [2, 42, 0],
  ]);
  expect(history.get(records[0].id)).toBeUndefined();
});

test("a tracker gap, a terminal replacement and disposal cannot bind a wait to a new stream", async () => {
  for (const boundary of ["reset", "restore", "dispose"]) {
    const t = engine.createTerminal();
    cleanup.push(() => t.dispose());
    const snapshot = t.snapshot();
    const history = t.trackCommands(options);
    t.write(start);
    const id = history.running!.id;
    const old = t.until(commandEnded(id));
    if (boundary === "restore") t.restore(snapshot);
    else if (boundary === "reset") t.reset();
    else t.dispose();
    expect(await old).toEqual({ type: "command-unavailable", id, reason: "not-tracked" });
    if (boundary === "dispose") {
      await expect(t.until(commandEnded(id))).rejects.toThrow(/disposed/);
    } else {
      const next = t.trackCommands({ ...options, epoch: "next" });
      t.write(later);
      expect(next.last()?.id.ordinal).toBe(1);
      expect(await t.until(commandEnded(id))).toMatchObject({ type: "command-unavailable", reason: "other-epoch" });
    }
  }
});

test("failure to restore leaves the existing index and its waiters in place", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const history = t.trackCommands(options);
  t.write(start);
  const pending = exact(t, history.running!.id);
  expect(() => t.restore(Uint8Array.of(1, 2))).toThrow();
  t.write(finish(1));
  expect(await pending).toBe(history.last()!);
});

test("an invalid clock interrupts a known command without inventing its time or losing the next reply", async () => {
  let now = 1;
  const t = engine.createTerminal({ now: () => now });
  cleanup.push(() => t.dispose());
  const history = t.trackCommands(options);
  const replies: string[] = [];
  t.onReply((bytes) => replies.push(new TextDecoder().decode(bytes)));
  t.write(start);
  const id = history.running!.id;
  const wait = exact(t, id);
  now = NaN;
  expect(() => t.write(mark("D;0") + "\x1b[6n")).toThrow(/time/);
  now = 10;
  t.write(later);
  expect(await wait).toMatchObject({ id, endedAt: null, outcome: "interrupted", exitCode: null });
  expect(replies).toEqual(["\x1b[1;1R"]);
});

test("a copied condition cannot change targets during a live wait", async () => {
  const { terminal, history, write } = await open("host");
  write(start);
  const id = history.running!.id;
  const condition = structuredClone(commandEnded(id));
  const pending = terminal.until(condition);
  Object.assign(condition.id, { ordinal: 2 });
  write(finish(0) + later);
  expect(await pending).toMatchObject({ type: "indexed-command", indexed: { id, outcome: "succeeded" } });
});

test("an ID wait observes publication directly and keeps the same bounded evidence as history", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const history = t.trackCommands({ ...options, maxTextLength: 2, maxOutputLength: 4 });
  const screen = spyOn(t, "screen");
  cleanup.push(() => screen.mockRestore());
  t.write(start);
  const pending = exact(t, history.running!.id);
  expect(t["activity"].observed).toBe(false);
  for (const c of "long output") t.write(c);
  t.write(finish(0));
  const record = await pending;
  expect(record).toBe(history.last()!);
  expect(record.commandLine).toBeNull();
  expect(record.output).toEqual({ kind: "text", text: "tput", complete: false });
  expect(await exact(t, record.id)).toBe(record);
  expect(screen).not.toHaveBeenCalled();
});

test("waiting for an ID never starts tracking, reserves an ordinal or creates a viewer", async () => {
  const host = await TerminalSessionHost.create({
    engine,
    sessionId: "s",
    initialGeometry: { cols: 80, rows: 24 },
    pty: { write() {}, resize() {}, kill() {} },
  });
  cleanup.push(() => host.dispose());
  const id = { sessionId: "s", epoch: "e", ordinal: 1 };
  const target = commandEnded(id);
  expect(await host.until(target)).toEqual({ type: "command-unavailable", id, reason: "not-tracked" });
  expect(host.commands).toBeUndefined();
  const history = host.trackCommands(options);
  expect(await host.until(target)).toEqual({ type: "command-unavailable", id, reason: "not-observed" });
  host.ingest(start);
  expect(history.running?.id).toEqual(id);
  const pending = host.until(target);
  host.ingest(finish(0));
  expect(await pending).toEqual({ type: "indexed-command", indexed: history.last()! });
  expect(host.clientCount).toBe(0);
});

test("every winning and losing path releases both subscriptions and the abort listener", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const history = t.trackCommands(options);
  t.write(start);
  const index = t["commandIndex"]!;
  const target = commandEnded(history.running!.id);
  for (const stop of ["state", "event", "abort", "timeout", "match"]) {
    const controller = new AbortController();
    const { signal } = controller;
    const wait = t.until(anyOf(target, text("ready"), programBlocked()), {
      timeout: stop === "timeout" ? 0 : 500,
      signal,
    });
    expect(index["changes"]?.observed).toBe(true);
    expect(t["activity"].observed).toBe(true);
    if (stop === "state") t.write("ready");
    if (stop === "event") t.write("\x1b]7501;state=blocked:kind=permission:id=ci\x07");
    if (stop === "abort") controller.abort();
    if (stop === "match") t.write(finish(0));
    if (stop === "timeout") await expect(wait).rejects.toBeInstanceOf(TerminalTimeoutError);
    else if (stop === "abort") await expect(wait).rejects.toBeDefined();
    else expect((await wait).type).toBe(stop === "state" ? "text" : stop === "event" ? "blocked" : "indexed-command");
    expect(index["changes"]?.observed).toBe(false);
    expect(t["activity"].observed).toBe(false);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    t.write("\r\x1b[2K");
  }
});
