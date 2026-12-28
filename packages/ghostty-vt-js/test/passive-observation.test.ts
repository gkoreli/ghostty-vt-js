import { afterEach, expect, spyOn, test } from "bun:test";
import { getEventListeners } from "node:events";
import {
  commandEnded,
  loadEngine,
  programBlocked,
  text,
  until,
  type ObservableTerminal,
  type TerminalObservation,
  type TerminalReader,
} from "../src/headless/index.ts";
import { TerminalSessionHost } from "../src/server/index.ts";

const engine = await loadEngine();
const grid = { cols: 32, rows: 4 };
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

async function open(kind: "headless" | "host") {
  const replies: string[] = [];
  const theme = { background: "#111111" };
  if (kind === "headless") {
    const terminal = engine.createTerminal({ columns: grid.cols, rows: grid.rows, theme });
    cleanup.push(() => terminal.dispose());
    terminal.onReply((bytes) => replies.push(new TextDecoder().decode(bytes)));
    return {
      source: terminal,
      replies,
      write: (s: string) => terminal.write(s),
      resize: () => terminal.resize(15, 5),
      theme: () => terminal.setTheme({ background: "#222222" }),
      trim: () => terminal.setScrollbackBytes(0),
      end: () => terminal.endProgram(),
      dispose: () => terminal.dispose(),
    };
  }
  const host = await TerminalSessionHost.create({
    engine,
    initialGeometry: grid,
    sessionId: "s",
    theme,
    pty: {
      write(data) {
        replies.push(data);
      },
      resize() {},
      kill() {},
    },
  });
  cleanup.push(() => host.dispose());
  return {
    source: host,
    replies,
    write: (s: string) => host.ingest(s),
    resize: () => host.setSizePolicy(() => ({ cols: 15, rows: 5 })),
    theme: () => host.setTheme({ background: "#222222" }),
    trim: () => host.setMirrorScrollbackBytes(0),
    end: () => host.notifyExit(0),
    dispose: () => host.dispose(),
  };
}

async function pull(stream: TerminalObservation) {
  const update = await stream.next();
  if (update.done) throw new Error("expected a change");
  return update.value;
}

/** This code has read access only. It can be shared by a session and a standalone terminal. */
async function readOnce(terminal: ObservableTerminal) {
  const feed = terminal.observe();
  for await (const change of feed) {
    return { change, text: terminal.format(), feed };
  }
  throw new Error("unexpected end");
}

for (const kind of ["headless", "host"] as const) {
  test(kind + " provides a current read, then coalesces changes without losing the last one", async () => {
    const { source, write } = await open(kind);
    const read = (reader: TerminalReader) => reader.format();
    write("one");
    const changes = source.observe();
    const initial = await pull(changes);
    expect(initial.programEnded).toBe(false);
    expect(read(source)).toBe("one");
    const pending = pull(changes);
    write(" two");
    write(" three");
    const burst = await pending;
    expect(burst.revision).toBe(initial.revision + 2);
    expect(read(source)).toBe("one two three");
    for (let i = 0; i < 1000; i++) write("\r" + i);
    const latest = await pull(changes);
    expect(latest.revision).toBe(burst.revision + 1000);
    expect(source.screen().lines[0].text).toStartWith("999");
    const next = pull(changes);
    write("\r");
    expect((await next).revision).toBe(latest.revision + 1);
    expect(source.screen().cursor?.x).toBe(0);
    changes.dispose();
  });

  test(kind + " notifies on resize, colors and history eviction, never on a read or empty input", async () => {
    const { source, write, resize, theme, trim } = await open(kind);
    const changes = source.observe();
    write("line\r\n".repeat(30));
    const start = (await pull(changes)).revision;
    const pending = pull(changes);
    source.screen();
    source.format();
    source.colors();
    source.memoryUsage();
    source.formatBytes();
    source.search("line");
    write("");
    await Promise.resolve();
    resize();
    expect((await pending).revision).toBe(start + 1);
    expect(source.screen()).toMatchObject({ columns: 15, rows: 5 });
    theme();
    expect((await pull(changes)).revision).toBe(start + 2);
    expect(source.colors().background).toBe("#222222");
    expect(source.screen().history).toBeGreaterThan(0);
    trim();
    expect((await pull(changes)).revision).toBe(start + 3);
    expect(source.screen().history).toBe(0);
    changes.dispose();
  });

  test(
    kind + " keeps exact events and momentary text for until while a passive read skips intermediate states",
    async () => {
      const { source, write } = await open(kind);
      const changes = source.observe();
      const first = await pull(changes);
      const transient = source.until(text("working"));
      const blocked = until(source, programBlocked({ id: "ci" }));
      const finish = source.until(commandEnded());
      const later = pull(changes);
      write("working");
      write(
        "\r\x1b[2K\x1b]7501;state=blocked:kind=permission:id=ci\x07\x1b]7501;state=done:id=ci\x07" +
          "\x1b]133;C\x07\x1b]133;D;3\x07\x1b]133;C\x07done\x1b]133;D;0\x07",
      );
      expect((await transient).screen.lines[0].text).toBe("working");
      expect((await blocked).status.state).toBe("blocked");
      expect((await finish).command.exitCode).toBe(3);
      expect((await later).revision).toBe(first.revision + 2);
      expect(source.format()).toBe("done");
      changes.dispose();
    },
  );

  test(kind + " program end rejects waits and keeps final output observable through disposal", async () => {
    const { source, write, end, dispose, replies } = await open(kind);
    const changes = source.observe();
    const first = await pull(changes);
    const wait = source.until(text("tail"));
    end();
    await expect(wait).rejects.toThrow(/observation ended/);
    const ended = await pull(changes);
    expect(ended).toEqual({ revision: first.revision + 1, programEnded: true, outputDrained: false });
    const late = source.observe();
    expect(await pull(late)).toEqual(ended);
    end();
    write("tail\x1b[6n");
    const tail = await pull(changes);
    expect(tail).toEqual({ revision: ended.revision + 1, programEnded: true, outputDrained: false });
    expect(await pull(late)).toEqual(tail);
    expect(source.format()).toBe("tail");
    expect(replies).toEqual([]);
    await expect(until(source, text("tail"))).rejects.toThrow(/observation ended/);
    const pending = late.next();
    dispose();
    expect((await pending).done).toBe(true);
    expect((await changes.next()).done).toBe(true);
    expect(() => source.observe()).toThrow(/disposed/);
  });

  test(kind + " closes one consumer on break, throw or cancellation without dropping its peers", async () => {
    const { source, write, replies } = await open(kind);
    const peer = source.observe();
    const first = await pull(peer);
    const pending = pull(peer);
    const one = await readOnce(source);
    expect(one.change).toEqual(first);
    expect(one.text).toBe("");
    expect((await one.feed.next()).done).toBe(true);

    const failing = source.observe();
    const failure = new Error("consumer failed");
    const task = (async () => {
      for await (const _ of failing) {
        source.screen();
        throw failure;
      }
    })();
    await expect(task).rejects.toThrow(failure);
    expect((await failing.next()).done).toBe(true);

    const controller = new AbortController();
    const cancelled = source.observe({ signal: controller.signal });
    await pull(cancelled);
    const waiting = cancelled.next();
    controller.abort();
    expect((await waiting).done).toBe(true);
    expect((await source.observe({ signal: controller.signal }).next()).done).toBe(true);
    write("abc\x1b[6n");
    expect((await pending).revision).toBe(first.revision + 1);
    expect((await cancelled.next()).done).toBe(true);
    expect(replies).toEqual(["\x1b[1;4R"]);
    peer.dispose();
  });

  test(kind + " has one outstanding pull per observation and can interrupt a pending next", async () => {
    const { source, write } = await open(kind);
    for (const stop of ["dispose", "return", "abort"]) {
      const controller = new AbortController();
      const stream = source.observe({ signal: controller.signal });
      await pull(stream);
      const pending = stream.next();
      await expect(stream.next()).rejects.toThrow(/one next/);
      if (stop === "dispose") stream.dispose();
      if (stop === "return") expect((await stream.return()).done).toBe(true);
      if (stop === "abort") controller.abort();
      expect((await pending).done).toBe(true);
      stream.dispose();
      write("later");
      expect((await stream.next()).done).toBe(true);
    }
  });

  test(kind + " cancels undelivered initial and queued reads", async () => {
    const { source, write, dispose } = await open(kind);
    const cancelled = source.observe();
    const initial = cancelled.next();
    cancelled.dispose();
    expect((await initial).done).toBe(true);
    const a = source.observe();
    const b = source.observe();
    await Promise.all([pull(a), pull(b)]);
    const reads = [a.next(), b.next()];
    write("first");
    a.dispose();
    dispose();
    expect((await Promise.all(reads)).map((read) => read.done)).toEqual([true, true]);
  });

  test(kind + " a slow reader can skip thousands of changes while a fast peer reads each turn", async () => {
    const { source, write } = await open(kind);
    const fast = source.observe(),
      slow = source.observe();
    const [a, b] = await Promise.all([pull(fast), pull(slow)]);
    expect(a).toEqual(b);
    expect(Object.isFrozen(a)).toBe(true);
    for (let batch = 1; batch <= 16; batch++) {
      const next = pull(fast);
      for (let i = 0; i < 128; i++) write("\r" + i);
      expect((await next).revision).toBe(a.revision + batch * 128);
    }
    const current = await pull(slow);
    expect(current.revision).toBe(b.revision + 2048);
    const late = source.observe();
    expect(await pull(late)).toEqual(current);
    const after = [pull(fast), pull(slow), pull(late)];
    write("!");
    const results = await Promise.all(after);
    expect(results.map((r) => r.revision)).toEqual(Array(3).fill(current.revision + 1));
    for (const observer of [fast, slow, late]) observer.dispose();
  });
}

test("a failed restore keeps the current observation, while replacement ends active and idle readers", async () => {
  const terminal = engine.createTerminal();
  cleanup.push(() => terminal.dispose());
  terminal.write("one");
  const snapshot = terminal.snapshot();
  for (const replace of [() => terminal.reset(), () => terminal.restore(snapshot)]) {
    const active = terminal.observe();
    const idle = terminal.observe();
    const initial = await pull(active);
    const waiting = pull(active);
    expect(() => terminal.restore(Uint8Array.of(1, 2, 3))).toThrow();
    terminal.write("two");
    expect((await waiting).revision).toBe(initial.revision + 1);
    const pending = active.next();
    terminal.write("old");
    replace();
    terminal.write("new");
    expect((await pending).done).toBe(true);
    expect((await idle.next()).done).toBe(true);
    expect((await readOnce(terminal)).change.programEnded).toBe(false);
  }
});

test("local history navigation wakes the reader", async () => {
  const terminal = engine.createTerminal({ columns: 20, rows: 3 });
  cleanup.push(() => terminal.dispose());
  terminal.write("above\r\nbelow\r\nbottom\r\n");
  const reader = terminal.observe();
  const initial = await pull(reader);
  const pending = pull(reader);
  terminal.scroll("top");
  expect((await pending).revision).toBe(initial.revision + 1);
  expect(terminal.format()).toContain("above");
  reader.dispose();
});

test("passive iteration reads no screens and one logical write produces one revision", async () => {
  const t = engine.createTerminal();
  const screen = spyOn(t, "screen");
  cleanup.push(() => {
    screen.mockRestore();
    t.dispose();
  });
  const changes = t.observe();
  const first = await pull(changes);
  const command = t.until(commandEnded());
  const next = pull(changes);
  t.write(new TextEncoder().encode("\x1b]133;C\x07" + "\0".repeat(200_000) + "\x1b]133;D;0\x07"));
  expect((await command).command.exitCode).toBe(0);
  expect((await next).revision).toBe(first.revision + 1);
  expect(screen).not.toHaveBeenCalled();
  changes.dispose();
});

test("only a pending pull listens for abort, including across a wakeup, replacement and disposal", async () => {
  const terminal = engine.createTerminal();
  cleanup.push(() => terminal.dispose());
  const { signal } = new AbortController();
  const listeners = () => getEventListeners(signal, "abort").length;
  const stream = terminal.observe({ signal });
  expect(listeners()).toBe(0);
  await pull(stream);
  expect(listeners()).toBe(0);
  for (let i = 0; i < 100; i++) {
    const change = stream.next();
    expect(listeners()).toBe(1);
    terminal.write("x");
    expect((await change).done).toBe(false);
    expect(listeners()).toBe(0);
  }
  const last = stream.next();
  terminal.reset();
  expect((await last).done).toBe(true);
  expect(listeners()).toBe(0);
  const fresh = terminal.observe({ signal });
  await pull(fresh);
  const closing = fresh.next();
  terminal.dispose();
  expect((await closing).done).toBe(true);
  expect(listeners()).toBe(0);
});

test("replacing a terminal in a reply cannot wake a new stream with the previous write", async () => {
  const t = engine.createTerminal();
  cleanup.push(() => t.dispose());
  const old = t.observe();
  await pull(old);
  const pending = old.next();
  const wait = t.until(text("missing"));
  let fresh: TerminalObservation | undefined;
  const activity: string[] = [];
  t.onReply(() => {
    t.reset();
    fresh = t.observe();
    t.onActivity((change) => {
      if (typeof change === "string") activity.push(change);
    });
  });
  t.write("old\x1b[6n");
  expect((await pending).done).toBe(true);
  await expect(wait).rejects.toThrow(/observation ended/);
  expect(activity).toEqual([]);
  expect((await pull(fresh!)).revision).toBe(0);
  t.write("new");
  expect((await pull(fresh!)).revision).toBe(1);
  expect(t.format()).toBe("new");
  fresh!.dispose();
});

test("a pending local reader resumes outside the host's delivery stack and sees the completed synchronous echo", async () => {
  const order: string[] = [];
  const host: TerminalSessionHost = await TerminalSessionHost.create({
    engine,
    sessionId: "s",
    initialGeometry: grid,
    pty: {
      write(data) {
        order.push(data);
        if (data === "\x1b[1;4R") host.ingest("!");
      },
      resize() {},
      kill() {},
    },
  });
  cleanup.push(() => host.dispose());
  host.attach(
    {
      send(frame) {
        if (frame.kind === "output") order.push("viewer " + frame.data);
      },
    },
    grid,
    true,
  );
  const monitor = host.observe();
  const first = await pull(monitor);
  const read = monitor.next().then(({ value }) => {
    order.push("reader " + host.format());
    expect(host.sendInput({ type: "key", code: "KeyX" }).kind).toBe("accepted");
    return value;
  });
  host.ingest("abc\x1b[6n");
  expect(order).toEqual(["viewer abc\x1b[6n", "\x1b[1;4R", "viewer !"]);
  expect(await read).toMatchObject({ revision: first.revision + 2 });
  expect(order.slice(-2)).toEqual(["reader abc!", "x"]);
  monitor.dispose();
});

test("reads stay local while a viewer attaches, drives a resize and leaves", async () => {
  const calls: string[] = [];
  const host = await TerminalSessionHost.create({
    engine,
    sessionId: "s",
    initialGeometry: grid,
    pty: { write: (data) => calls.push(data), resize: () => calls.push("resize"), kill() {} },
  });
  cleanup.push(() => host.dispose());
  const feed = host.observe();
  const first = await pull(feed);
  const next = pull(feed);
  const peer = { send() {} };
  host.attach(peer, grid, false, undefined, { canDeferQueries: true });
  host.serialize();
  host.sendInput({ type: "key", code: "ArrowUp" });
  host.handle(peer, { kind: "input", data: "x" });
  await Promise.resolve();
  host.handle(peer, { kind: "viewport", viewport: { cols: 40, rows: 3 } });
  expect((await next).revision).toBe(first.revision + 1);
  expect(host.screen().columns).toBe(40);
  host.detach(peer);
  expect(host.clientCount).toBe(0);
  expect(calls).toEqual(["\x1b[A", "x", "resize"]);
  feed.dispose();
});
