import { afterEach, expect, spyOn, test } from "bun:test";
import { getEventListeners } from "node:events";
import {
  anyOf,
  commandEnded,
  outputDrained,
  programBlocked,
  quietFor,
  text,
  until,
  TerminalTimeoutError,
  type ObservableTerminal,
  type OutputCompletion,
  type TerminalObservation,
} from "../src/headless/index.ts";
import { engine, GRID, Page, program } from "./session-network.ts";
import { continuationKind } from "../src/wasm/snapshot.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const release of cleanup.splice(0)) release();
});

const start = Uint8Array.of(0xf0, 0x9f);
const rest = Uint8Array.of(0x92, 0xa1);
const complete = { type: "output-drained", continuation: "none" } as const;
const mark = (s: string) => "\x1b]133;" + s + "\x07";

async function open(kind: "headless" | "host") {
  if (kind === "headless") {
    const source = engine.createTerminal({ columns: GRID.cols, rows: GRID.rows });
    const replies: string[] = [];
    source.onReply((bytes) => replies.push(new TextDecoder().decode(bytes)));
    cleanup.push(() => source.dispose());
    return {
      source,
      replies,
      write: (data: string | Uint8Array) => source.write(data),
      exit: () => source.endProgram(),
      track: () => source.trackCommands({ sessionId: "s", epoch: "e", capacity: 1 }),
      replay: () => source.replayBytes(),
    };
  }
  const { host: source, got: replies } = await program(false);
  cleanup.push(() => source.dispose());
  return {
    source,
    replies,
    write: (data: string | Uint8Array) => source.ingest(data),
    exit: () => source.notifyExit(7),
    track: () => source.trackCommands({ epoch: "e", capacity: 1 }),
    replay: () => source.serializeBytes(),
  };
}

function drain(source: ObservableTerminal): Promise<OutputCompletion> {
  return until(source, outputDrained(), { timeout: 500 });
}

async function change(reader: TerminalObservation) {
  const result = await reader.next();
  if (result.done) throw Error("Observation ended early");
  return result.value;
}

for (const kind of ["headless", "host"] as const) {
  test(kind + " lets the last UTF-8 bytes arrive after exit, even for a wait opened after exit", async () => {
    const { source, write, exit, replies } = await open(kind);
    const changes = source.observe();
    const first = await change(changes);
    const waiting = drain(source);
    write("before");
    write(start);
    exit();
    const ended = await change(changes);
    expect(ended.revision).toBeGreaterThan(first.revision);
    expect(ended).toMatchObject({ programEnded: true, outputDrained: false });
    expect(source.format()).toBe("before");
    const afterExit = source.until(outputDrained());
    const settled: OutputCompletion[] = [];
    void waiting.then((result) => settled.push(result));
    void afterExit.then((result) => settled.push(result));
    write("");
    write(rest);
    write("\x1b[6n");
    const trailing = await change(changes);
    expect(trailing).toMatchObject({ programEnded: true, outputDrained: false });
    expect(settled).toEqual([]);
    expect(source.format()).toBe("before💡");
    expect(replies).toEqual([]);
    source.endOutput();
    source.endOutput();
    const last = await change(changes);
    expect(last).toEqual({ revision: trailing.revision + 1, programEnded: true, outputDrained: true });
    expect(await waiting).toEqual(complete);
    expect(await afterExit).toBe(await waiting);
    expect(await source.until(outputDrained(), { timeout: 0 })).toBe(await waiting);
    expect(settled).toHaveLength(2);
    expect(Object.isFrozen(await waiting)).toBe(true);
    const late = source.observe();
    expect(await change(late)).toEqual(last);
    await late.return();
    await changes.return();
  });

  test(kind + " can drain before exit and rejects later writes without inventing an exit", async () => {
    const { source, write, exit, track, replies } = await open(kind);
    const history = track();
    const changes = source.observe();
    write(mark("C") + "command");
    const id = history.running!.id;
    const exact = source.until(commandEnded(id));
    const waiting = source.until(anyOf(commandEnded(id), outputDrained()));
    source.endOutput();
    expect(await waiting).toEqual(complete);
    expect(await change(changes)).toMatchObject({ outputDrained: true, programEnded: false });
    expect(history.running?.id).toBe(id);
    for (const data of ["late\x1b[6n", rest]) expect(() => write(data)).toThrow(/output has ended/);
    expect(source.format()).toBe("command");
    expect(replies).toEqual([]);
    exit();
    expect(await change(changes)).toMatchObject({ outputDrained: true, programEnded: true });
    expect(await exact).toMatchObject({ type: "indexed-command", indexed: { id, outcome: "interrupted" } });
    expect(await drain(source)).toEqual(complete);
    await changes.return();
  });

  test(
    kind + " reports the parser boundary without injecting bytes, a replacement character or an OSC terminator",
    async () => {
      for (const [data, continuation] of [
        ["", "none"],
        [Uint8Array.of(0xff), "none"],
        [Uint8Array.of(0xc2), "utf8"],
        [Uint8Array.of(0xe7, 0x95), "utf8"],
        [Uint8Array.of(0xf0, 0x9f, 0x92), "utf8"],
        ["\x1b", "control"],
        ["\x1b[", "control"],
        ["\x1b]2;unfinished", "control"],
        [Uint8Array.of(27, 93, 50, 59, 240, 159), "control"],
        ["\x1b]1337;File=inline=1:" + "A".repeat(70_000), "unavailable"],
      ] as const) {
        const { source, write, replies, replay } = await open(kind);
        write("seen");
        write(data);
        const before = source.screen();
        const bytes = replay();
        const finished = drain(source);
        source.endOutput();
        expect(await finished).toEqual({ type: "output-drained", continuation });
        expect(source.screen()).toEqual(before);
        expect(replay()).toEqual(bytes);
        expect(replies).toEqual([]);
      }
    },
  );

  test(kind + " exit retires program alternatives and silence timers without cancelling the output wait", async () => {
    const { source, write, exit } = await open(kind);
    const condition = anyOf(text("tail"), commandEnded(), quietFor(0), programBlocked(), outputDrained());
    const pending = source.until(condition);
    const stopped = source.until(text("tail")).catch((error) => error);
    exit();
    write("tail");
    expect((await stopped).message).toContain("observation ended");
    const late = source.until(condition);
    await Bun.sleep(5);
    source.endOutput();
    expect(await pending).toEqual(complete);
    expect(await late).toEqual(complete);
    expect(await source.until(condition)).toEqual(complete);
  });

  test(kind + " preserves first match and checks retained facts in caller order", async () => {
    const { source, write, exit, track } = await open(kind);
    const history = track();
    const wait = source.until(anyOf(text("ready"), outputDrained()));
    write(mark("C") + "ready");
    const id = history.running!.id;
    const exact = source.until(anyOf(outputDrained(), commandEnded(id)));
    exit();
    source.endOutput();
    expect((await wait).type).toBe("text");
    expect(await exact).toMatchObject({ type: "indexed-command", indexed: { outcome: "interrupted" } });
    expect(await source.until(anyOf(outputDrained(), commandEnded(id)))).toEqual(complete);
    expect((await source.until(anyOf(commandEnded(id), outputDrained()))).type).toBe("indexed-command");
  });

  test(kind + " never infers a drain from exit, silence, timeout, cancellation or disposal", async () => {
    const { source, write, exit } = await open(kind);
    write("partial");
    exit();
    const controller = new AbortController();
    const cancelled = source.until(outputDrained(), { signal: controller.signal });
    const timeout = source.until(outputDrained(), { timeout: 0 }).catch((error) => error);
    const surviving = drain(source);
    const cause = new Error("read failed");
    controller.abort(cause);
    await expect(cancelled).rejects.toBe(cause);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    const failed = await timeout;
    expect(failed).toBeInstanceOf(TerminalTimeoutError);
    expect(failed.screen.lines[0].text).toBe("partial");
    source.dispose();
    await expect(surviving).rejects.toThrow(/observation ended/);
    await expect(source.until(outputDrained())).rejects.toThrow(/disposed/);
  });

  test(kind + " a committed completion wins over immediate disposal but still checks options", async () => {
    const { source, write } = await open(kind);
    write(start);
    const pending = drain(source);
    source.endOutput();
    const late = source.until(outputDrained(), { timeout: 0 });
    const reason = new Error("stop");
    await expect(source.until(outputDrained(), { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    await expect(source.until(outputDrained(), { timeout: -1 })).rejects.toThrow(RangeError);
    source.dispose();
    expect(await pending).toEqual({ type: "output-drained", continuation: "utf8" });
    expect(await late).toBe(await pending);
  });
}

test("a successful reset or restore opens a fresh stream and cannot fulfill an older wait", async () => {
  for (const boundary of ["reset", "restore"]) {
    const t = engine.createTerminal();
    cleanup.push(() => t.dispose());
    t.write(start);
    const snapshot = t.snapshot();
    const replace = () => (boundary === "reset" ? t.reset() : t.restore(snapshot));
    const old = drain(t);
    const changes = t.observe();
    t.endProgram();
    replace();
    t.endOutput();
    expect((await changes.next()).done).toBe(true);
    await expect(old).rejects.toThrow(/observation ended/);
    expect((await drain(t)).continuation).toBe(boundary === "reset" ? "none" : "utf8");
    expect(() => t.restore(Uint8Array.of(1, 2))).toThrow();
    expect(() => t.write("still sealed")).toThrow(/output has ended/);
    replace();
    const next = drain(t);
    expect(() => t.restore(Uint8Array.of(1, 2))).toThrow();
    t.write(boundary === "reset" ? "open" : rest);
    t.endOutput();
    expect(await next).toEqual(complete);
    expect(t.format()).toBe(boundary === "reset" ? "open" : "💡");
  }
});

test("a drain on its own never reads a screen, registers for writes or starts command tracking", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const read = spyOn(t, "screen");
  const waiting = drain(t);
  expect(t["activity"].observed).toBe(false);
  expect(t.commands).toBeUndefined();
  for (let n = 0; n < 1000; n++) t.write("a");
  t.endProgram();
  t.endOutput();
  expect(await waiting).toEqual(complete);
  expect(await drain(t)).toEqual(complete);
  expect(read).not.toHaveBeenCalled();
});

test("anyOf releases the activity, index, output and abort subscriptions on every path", async () => {
  for (const stop of ["drain", "command", "text", "abort", "timeout", "reset"]) {
    const t = engine.createTerminal();
    cleanup.push(() => t.dispose());
    const history = t.trackCommands({ sessionId: "s", epoch: "one", capacity: 1 });
    const controller = new AbortController();
    const { signal } = controller;
    t.write(mark("C"));
    const index = t["commandIndex"]!;
    const pending = t.until(anyOf(commandEnded(history.running!.id), outputDrained(), text("done")), {
      timeout: stop === "timeout" ? 0 : 500,
      signal,
    });
    const ends = t["revisions"]["endings"]!;
    expect(ends.observed).toBe(true);
    expect(index["changes"]?.observed).toBe(true);
    expect(t["activity"].observed).toBe(true);
    if (stop === "drain") t.endOutput();
    if (stop === "command") t.write(mark("D;0"));
    if (stop === "text") t.write("done");
    if (stop === "abort") controller.abort();
    if (stop === "reset") t.reset();
    if (stop === "timeout") await expect(pending).rejects.toBeInstanceOf(TerminalTimeoutError);
    else if (stop === "abort" || stop === "reset") await expect(pending).rejects.toBeDefined();
    else
      expect((await pending).type).toBe(
        stop === "drain" ? "output-drained" : stop === "command" ? "indexed-command" : "text",
      );
    expect(ends.observed).toBe(false);
    expect(index["changes"]?.observed).toBe(false);
    expect(t["activity"].observed).toBe(false);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
  }
});

test("a drain inside an initial state read cannot fall between evaluation and subscription", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const screen = t.screen.bind(t);
  spyOn(t, "screen").mockImplementationOnce(() => {
    const view = screen();
    t.endOutput();
    return view;
  });
  expect(await t.until(anyOf(outputDrained(), text("missing")), { timeout: 100 })).toEqual(complete);
});

test("an already drained result cannot switch streams during the initial read of another alternative", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  t.write(start);
  t.endOutput();
  const screen = t.screen.bind(t);
  spyOn(t, "screen").mockImplementationOnce(() => {
    const view = screen();
    t.reset();
    t.endOutput();
    return view;
  });
  const result = await t.until(anyOf(text("missing"), outputDrained()), { timeout: 100 });
  expect(result).toEqual({ type: "output-drained", continuation: "utf8" });
  expect(await drain(t)).toEqual(complete);
});

test("the parser probe borrows at most three bytes and reads through native memory growth", () => {
  const terminal = engine.createTerminal();
  cleanup.push(() => terminal.dispose());
  const vt = terminal.vt;
  const ex = vt._ghostty.exports;
  const sizes: number[] = [];
  const measured = {
    ...ex,
    ghostty_terminal_continuation_buf(handle: number, ptr: number, length: number, written: number) {
      sizes.push(length);
      const result = ex.ghostty_terminal_continuation_buf(handle, ptr, length, written);
      ex.memory.grow(1);
      return result;
    },
  };
  terminal.write(start);
  expect(continuationKind(measured, vt.handle)).toBe("utf8");
  terminal.write(rest);
  expect(continuationKind(measured, vt.handle)).toBe("none");
  terminal.write("\x1b]2;" + "x".repeat(50_000));
  expect(continuationKind(measured, vt.handle)).toBe("control");
  terminal.write("x".repeat(20_000));
  expect(continuationKind(measured, vt.handle)).toBe("unavailable");
  expect(sizes).toEqual([3, 3, 3, 3]);
});

test("a deferred completion stays with its original waiters across a reset in the same callback", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const old = drain(t);
  let fresh: Promise<OutputCompletion> | undefined;
  t.onReply(() => {
    t.endOutput();
    t.reset();
    fresh = drain(t);
  });
  t.write(Uint8Array.of(27, 91, 54, 110, ...start));
  expect(await old).toEqual({ type: "output-drained", continuation: "utf8" });
  t.write("fresh");
  t.endOutput();
  expect(await fresh).toEqual(complete);
  expect(t.format()).toBe("fresh");
});

test("EOF does not close input or end a view that can still resize before exit", async () => {
  const { host, got } = await program(false);
  cleanup.push(() => host.dispose());
  const changes = host.observe();
  host.endOutput();
  const ended = await change(changes);
  const pending = changes.next();
  host.setSizePolicy(() => ({ cols: 45, rows: 9 }));
  expect((await pending).value).toEqual({
    revision: ended.revision + 1,
    programEnded: false,
    outputDrained: true,
  });
  expect(host.sendInput({ type: "paste", text: "answer" }).kind).toBe("accepted");
  host.notifyExit(0);
  expect(host.sendInput({ type: "paste", text: "late" }).kind).toBe("closed");
  expect(got).toEqual(["answer"]);
  await changes.return();
});

test("EOF during a bell cannot overtake earlier command and screen effects from the same write", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const history = t.trackCommands({ sessionId: "s", epoch: "e", capacity: 1 });
  t.write(mark("C"));
  const id = history.running!.id;
  const exact = t.until(anyOf(commandEnded(id), outputDrained()));
  const next = t.until(anyOf(commandEnded(), outputDrained()));
  const view = t.until(anyOf(text("printed"), outputDrained()));
  const waiting = drain(t);
  let rejected = false;
  t.onEvent((event) => {
    if (event.type !== "bell") return;
    t.endOutput();
    try {
      t.write("late");
    } catch {
      rejected = true;
    }
  });
  t.write("\x07printed\r\n" + mark("D;2"));
  expect(rejected).toBe(true);
  expect(await exact).toMatchObject({ type: "indexed-command", indexed: { id, exitCode: 2 } });
  expect((await next).type).toBe("command");
  expect((await view).type).toBe("text");
  expect(await waiting).toEqual(complete);
});

test("local drain neither waits for a viewer nor changes its frames, replies or pacing", async () => {
  const { host, got } = await program(false);
  const page = new Page(host);
  cleanup.push(() => {
    page.screen.dispose();
    host.dispose();
  });
  const waiting = drain(host);
  expect(host.clientCount).toBe(0);
  page.connect(GRID, true);
  page.settle();
  host.ingest("Q\x1b[6n");
  host.ingest(start);
  host.notifyExit(9);
  const before = [...page.connection!.down];
  host.endOutput();
  expect((await waiting).continuation).toBe("utf8");
  expect(page.connection!.down).toEqual(before);
  expect(host.clientCount).toBe(1);
  expect(got).toEqual(["\x1b[1;2R"]);
  page.settle();
  expect(page.screen.screen()).toEqual(host.screen());
  expect(page.exits).toEqual([9]);
  page.cut();
  page.connect(GRID, true);
  page.settle();
  expect(page.screen.screen()).toEqual(host.screen());
  expect(await drain(host)).toBe(await waiting);
});

test("waiting, cancelling and a failed reader leave a live host and its surviving peer unchanged", async () => {
  async function run(mode: "absent" | "waiting" | "cancelled" | "failed") {
    const operations: string[] = [];
    const { host } = await program(false, {
      pty: {
        write: (bytes) => operations.push(bytes),
        resize: ({ cols, rows }) => operations.push([cols, rows].join("x")),
        pause: () => operations.push("pause"),
        resume: () => operations.push("resume"),
        kill: () => operations.push("kill"),
      },
    });
    try {
      const controller = new AbortController();
      const reader =
        mode === "absent"
          ? undefined
          : host
              .until(outputDrained(), { signal: controller.signal })
              .then(() => {
                if (mode === "failed") throw new Error("reader stopped");
                return "ready";
              })
              .catch((error: Error) => error.message);
      if (mode === "cancelled") controller.abort(new Error("cancelled"));
      const frames: unknown[] = [];
      const peer = { send: (frame: unknown) => frames.push(frame) };
      host.attach(peer, { cols: 26, rows: 5 }, false, undefined, { canDeferQueries: true });
      host.attach(
        {
          send(frame) {
            if (frame.kind === "output") throw new Error("gone");
          },
        },
        GRID,
        true,
      );
      host.ingest("ready\x1b[6n");
      host.handle(peer, { kind: "input", data: "answer" });
      host.ingest(start);
      host.notifyExit(0);
      host.ingest(rest);
      host.ingest("\x1b[6n");
      host.endOutput();
      if (reader)
        expect(await reader).toBe(mode === "cancelled" ? "cancelled" : mode === "failed" ? "reader stopped" : "ready");
      return { operations, frames, screen: host.screen(), clients: host.clientCount };
    } finally {
      host.dispose();
    }
  }
  const control = await run("absent");
  expect(control.operations).toEqual(["26x5", "\x1b[1;6R", "answer"]);
  expect(control.clients).toBe(1);
  for (const mode of ["waiting", "cancelled", "failed"] as const) expect(await run(mode)).toEqual(control);
});
