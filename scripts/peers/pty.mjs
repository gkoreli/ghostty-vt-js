import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { packetSize, program, expectedReply, update } from "./fixtures.mjs";
import { grid } from "./profiles.mjs";
const now = () => performance.now();

// A finite open-loop schedule. Each typed key starts a raw PTY transaction.
// Under load the next key keeps its original deadline, even if no frame
// containing the previous response has arrived yet.
export function plan(block, small = false, ask = false) {
  const groups = [];
  let id = 0;
  const add = (name, key, n, period) => {
    const entries = Array.from({ length: n }, (_, i) => ({
      id: id++,
      key,
      offset: key === "m" ? i * period : i * period + ((i * 7 + block * 3) % 13),
    }));
    groups.push({ name, entries });
  };
  add("open", "!", 1, 0);
  add("warm", "a", 3, 95);
  add("quiet", "a", small ? 4 : 16, 73);
  for (let j = 0; j < 4; j++) {
    const [key, name] = [
      ["p", "plain"],
      ["s", "styled"],
      ["u", "unicode"],
      ["t", "redraw"],
    ][(j + block) % 4];
    add(name, key, small ? 2 : 8, 211);
  }
  if (!ask) {
    add("stream30", "m", small ? 8 : 30, 1000 / 30);
    add("stream120", "m", small ? 20 : 120, 1000 / 120);
  }
  add("busy", "a", small ? 5 : 16, 73);
  add("neighbors", "a", small ? 5 : 16, 73);
  groups[0].entries[0].offset = 0;
  return groups;
}

// Use the same fixed key deadlines as the quiet application response, but
// send one space through the raw PTY instead of running a status command.
export function echoPlan(block, small = false) {
  return plan(block, small)
    .filter((g) => g.name === "warm" || g.name === "quiet")
    .map(({ name, entries }) => ({ name, entries: entries.map(({ offset }) => ({ offset })) }));
}

export function fixturesFor(groups, ask = false) {
  const fixture = program(ask);
  const expected = groups.flatMap((g) => g.entries.map(({ key, id }) => fixture(key, id)));
  const background = Array.from({ length: 100 }, (_, i) => fixture("b", i));
  const neighbors = Array.from({ length: 156 }, (_, i) =>
    Buffer.concat([Buffer.from([0]), Buffer.from(update(i, 10))]),
  );
  return { expected, background, neighbors, ask };
}

export function rawTerminal(mode, data) {
  const childPath = fileURLToPath(new URL("./child.mjs", import.meta.url));
  const child = Bun.spawn(
    ["sh", "-c", 'stty raw -echo && exec "$@"', "terminal-bench", process.execPath, childPath, mode],
    { terminal: { ...grid, data } },
  );
  const pty = child.terminal;
  async function close() {
    if (child.exitCode === null) pty.write("\x04");
    const stopped = await Promise.race([child.exited, Bun.sleep(800).then(() => null)]);
    if (stopped === null) child.kill();
    pty.close();
    await child.exited;
  }
  return { child, pty, close };
}

export async function connect(groups, fixtures) {
  const { expected, ask } = fixtures;
  const commands = groups.flatMap((g) => g.entries);
  const completed = [];
  const started = [];
  const arrivals = [];
  const responses = [];
  const answers = [];
  const acknowledgements = [];
  const background = [];
  const sizes = [];
  let client,
    error,
    offset = 0,
    packet = 0,
    ready = false,
    peak = 0;
  // Compare complete PTY bytes outside the measured path. Send fixed-size
  // messages regardless of the operating system's segmentation of PTY reads.
  const received = expected.map((bytes) => Buffer.allocUnsafe(bytes.length));
  const fail = (e) => {
    error ??= e;
  };
  const send = (bytes) => {
    const sent = client.sendBinary(bytes);
    if (sent === 0) fail(Error("WebSocket dropped output"));
    sizes.push(bytes.length);
    peak = Math.max(peak, client.getBufferedAmount());
  };
  function append(bytes) {
    let base = 0;
    while (base < bytes.length) {
      const serial = completed.length;
      const target = received[serial];
      if (offset === 0) arrivals.push(now());
      const n = Math.min(target.length - offset, bytes.length - base);
      target.set(bytes.subarray(base, base + n), offset);
      offset += n;
      base += n;
      while (offset - packet >= packetSize || (offset === target.length && packet < offset)) {
        const end = Math.min(packet + packetSize, target.length);
        send(target.subarray(packet, end));
        packet = end;
      }
      if (offset === target.length) {
        completed.push(now());
        offset = packet = 0;
      }
    }
  }
  function data(_, bytes) {
    try {
      if (!ready) {
        assert.equal(Buffer.from(bytes).toString(), "R", "Missing raw PTY handshake");
        ready = true;
        return;
      }
      if (ask) {
        let ack;
        while ((ack = bytes.indexOf(6)) !== -1) {
          append(bytes.subarray(0, ack));
          acknowledgements.push(now());
          bytes = bytes.subarray(ack + 1);
        }
      }
      append(bytes);
    } catch (e) {
      fail(e);
    }
  }
  const { child, pty, close } = rawTerminal(ask ? "query" : "paint", data);
  function input(key) {
    try {
      if (ask && key.startsWith("\x1b[")) {
        assert(responses.length < completed.length, "Unexpected reply");
        assert.equal(key, expectedReply(responses.length));
        responses.push(now());
        answers.push(key);
        pty.write(key);
        return;
      }
      const expected = commands[started.length];
      assert.equal(key, expected.key);
      started.push(now());
      pty.write(key);
    } catch (e) {
      fail(e);
    }
  }
  async function wait(until, timeout = 4500) {
    const end = now() + timeout;
    while (!until()) {
      if (error) throw error;
      assert(child.exitCode === null, "Child process exited during test");
      assert(now() < end, "Timed out waiting for PTY output");
      await Bun.sleep(2);
    }
    if (error) throw error;
  }
  try {
    await wait(() => ready);
  } catch (e) {
    await close();
    throw e;
  }
  return {
    socket: {
      backpressureLimit: 4 * 1024 * 1024,
      open(ws) {
        client = ws;
        input("!");
      },
      message(_, key) {
        input(key);
      },
    },
    complete: (id) => wait(() => completed.length > id && (!ask || acknowledgements.length > id)),
    pulse: () => input("m"),
    load: (name, i, deadline) => {
      const message = fixtures[name === "busy" ? "background" : "neighbors"][i];
      background.push([name, i, now(), message.length, sizes.length, deadline]);
      send(message);
    },
    stream: (i) => send(fixtures.neighbors[i]),
    finish(incoming) {
      if (error) throw error;
      assert.equal(completed.length, commands.length);
      assert.equal(started.length, commands.length);
      assert.equal(responses.length, ask ? commands.length : 0);
      assert.equal(acknowledgements.length, responses.length);
      assert.deepEqual(
        incoming.map((row) => row[0]),
        sizes,
        "WebSocket message sizes differ",
      );
      for (const [index, buffer] of received.entries())
        assert(buffer.equals(expected[index]), "Wrong PTY output " + index);
      return {
        started,
        arrivals,
        completed,
        responses,
        answers,
        acknowledgements,
        background,
        peak,
        packets: sizes.length,
      };
    },
    close,
  };
}
