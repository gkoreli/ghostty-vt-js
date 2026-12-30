import { expect, test } from "bun:test";
import { engine, program } from "./session-network.ts";

const start = "\x1b]133;C;cmdline_url=private_command\x07";
const end = (code: string) => "\x1b]133;D;" + code + "\x07";
const config = { sessionId: "local", epoch: "one", capacity: 2, maxTextLength: 64, maxOutputLength: 64 };

test("bounded statuses follow the index in order and exclude command text, errors and captured output", () => {
  const t = engine.createTerminal({ now: () => 12 });
  try {
    const history = t.trackCommands(config);
    expect(history.recentStatuses(4)).toEqual([]);
    t.write(start + "private_output" + end("0") + start + end("1") + start);
    const statuses = history.recentStatuses(16);
    expect(statuses.map((record) => [record.id.ordinal, record.outcome])).toEqual([
      [1, "succeeded"],
      [2, "failed"],
      [3, "running"],
    ]);
    const active = statuses[2]!;
    expect(active).toEqual({
      id: history.running!.id,
      startedAt: 12,
      endedAt: null,
      exitCode: null,
      outcome: "running",
    });
    expect(history.running!.commandLine).toBe("private_command");
    for (const s of statuses) {
      expect(Object.keys(s).sort()).toEqual(["endedAt", "exitCode", "id", "outcome", "startedAt"]);
      expect(Object.isFrozen(s.id)).toBe(true);
    }
    expect(JSON.stringify(statuses)).not.toContain("private");
    expect(history.recentStatuses(2)).toEqual(statuses.slice(1));
    expect(history.recentStatuses(1)).toEqual([active]);
    expect(history.recentStatuses(0)).toEqual([]);
    t.write(end("0"));
    expect(history.recentStatuses(Number.MAX_SAFE_INTEGER).map((s) => s.id.ordinal)).toEqual([2, 3]);
    expect(active.outcome).toBe("running");
    expect(history.get(active.id)?.outcome).toBe("succeeded");
    t.write(start + start);
    expect(history.recentStatuses(3).map((s) => s.outcome)).toEqual(["succeeded", "interrupted", "running"]);
    t.endProgram();
    expect(history.recentStatuses(8).map((s) => s.outcome)).toEqual(["interrupted", "interrupted"]);
    t.reset();
    expect(history.recentStatuses(3)).toEqual([]);
  } finally {
    t.dispose();
  }
});

test("an expired slot cannot surface again, even for a limit larger than capacity", () => {
  const t = engine.createTerminal();
  try {
    const h = t.trackCommands({ ...config, capacity: 1 });
    for (const n of [NaN, Infinity, 1.5, -1, Number.MAX_SAFE_INTEGER + 1])
      expect(() => h.recentStatuses(n)).toThrow(RangeError);
    for (let i = 1; i < 41; i++) {
      t.write(start);
      expect(h.recentStatuses(1)[0]!.id.ordinal).toBe(i);
      t.write(end(""));
      expect(h.recentStatuses(32).map((s) => [s.id.ordinal, s.outcome])).toEqual([[i, "unknown"]]);
    }
    h.dispose();
    expect(h.recentStatuses(1)).toEqual([]);
  } finally {
    t.dispose();
  }
});

test("a hosted command timeline follows the same scope as exact lookup", async () => {
  const { host } = await program(false);
  try {
    const history = host.trackCommands({ epoch: "run", capacity: 3 });
    host.ingest(start + end("7") + start);
    expect(history.recentStatuses(2).map((s) => s.id)).toEqual([history.last()!.id, history.running!.id]);
    host.notifyExit(0);
    expect(history.recentStatuses(1)[0]!.outcome).toBe("interrupted");
  } finally {
    host.dispose();
  }
});
