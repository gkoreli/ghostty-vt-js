// node scripts/bench-sdk.mjs [unpacked VT package directory]
// Public operations use the built /headless entry. Only diagnostics inspect private ownership.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { orders, published, vtControl } from "./benchmark-packages.mjs";

const hash = (data) => createHash("sha256").update(data).digest("hex");
const grid = { columns: 120, rows: 32 };
const trials = 7;
const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

// Time only the OSC 133 D write that captures the rendered tail. Ghostty can
// identify a semantic extent when the shell also marks its prompt and input.
function capture(engine, { columns, rows, lines, repeats, limit, prompt }) {
  const t = engine.createTerminal({ columns, rows, scrollback: 12000 });
  const memory = t.vt._ghostty.exports.memory;
  const marks = prompt ? "\x1b]133;A\x07$ \x1b]133;B\x07build\r\n" : "";
  const start = "\x1b[H\x1b[2J\x1b[3J" + marks + "\x1b]133;C\x07";
  const end = "\x1b]133;D;0\x07";
  const line = "abcde".repeat(repeats) + "e\u0301漢😀";
  const block = new TextEncoder().encode((line + "\r\n").repeat(lines));
  const output = Array(lines).fill(line).join("\n");
  const expected = output.slice(-limit).replace(/^[\udc00-\udfff]/, "");
  const history = t.trackCommands({ sessionId: "bench", epoch: "1", capacity: 3, maxOutputLength: limit });
  const ms = [],
    capacityGrowth = [];
  try {
    for (let i = -2; i < trials; i++) {
      t.write(start);
      for (let at = 0; at < block.length; at += 32768) t.write(block.subarray(at, at + 32768));
      const baseline = memory.buffer.byteLength;
      const tick = performance.now();
      t.write(end);
      const duration = performance.now() - tick;
      capacityGrowth.push(memory.buffer.byteLength - baseline);
      if (i >= 0) ms.push(duration);
      const command = history.last();
      assert.equal(command.id.ordinal, i + 3);
      assert.equal(command.exitCode, 0);
      assert.deepEqual(command.output, { kind: "text", text: expected, complete: output.length <= limit });
    }
    assert.equal(history.get({ sessionId: "bench", epoch: "1", ordinal: 1 }), undefined);
    return {
      columns,
      rows,
      lines,
      limit,
      prompt,
      bytes: block.length,
      inputSha256: hash(block),
      outputSha256: hash(expected),
      ms,
      median: median(ms),
      capacityGrowth,
    };
  } finally {
    t.dispose();
  }
}

async function sample(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const { loadEngine, cellsOf } = await import(pathToFileURL(join(dir, manifest.exports["./headless"].import)));
  const engine = await loadEngine();
  const create = (scrollback = 0) => engine.createTerminal({ ...grid, scrollback });
  const observations = {};
  const checks = {};
  const measure = (name, n, operation) => {
    const ms = [];
    let value;
    for (let run = -2; run < trials; run++) {
      const start = performance.now();
      for (let i = 0; i < n; i++) value = operation(i);
      if (run >= 0) ms.push((performance.now() - start) / n);
    }
    observations[name] = { iterations: n, ms, median: median(ms) };
    return value;
  };

  const row = "INFO worker " + "x".repeat(50) + "\r\n";
  const bulk = row.repeat(131072);
  assert.equal(bulk.length, 8 * 1024 * 1024);
  const input = create();
  // Inspect actual capacity before and after the first write, outside any timer.
  const memory = input.vt._ghostty.exports.memory;
  const before = memory.buffer.byteLength;
  input.write(bulk);
  const growth = memory.buffer.byteLength - before;
  measure("write8MiB", 1, () => input.write(bulk));
  checks.write = hash(input.format());
  assert.equal(input.screen().lines.at(-2).text, row.trimEnd());
  input.dispose();

  const start = measure("createWriteReadDispose", 20, () => {
    const t = create();
    t.write("ready");
    const result = t.screen().lines[0].text;
    t.dispose();
    return result;
  });
  assert.equal(start, "ready");

  const log = "\x1b[37mINFO\x1b[0m worker ready \x1b[31mWARN\x1b[0m " + "example ".repeat(6) + "\r\n";
  const t = create(12000);
  for (let n = 0; n < 10000; n++) t.write(log);
  const view = measure("unchangedScreen", 10000, () => t.screen());
  checks.screen = hash(JSON.stringify(view));
  assert.equal(view.history, 9969);
  const changed = measure("oneCellAndScreen", 300, (i) => {
    t.write("\x1b[3;1H" + (i % 10));
    return t.screen();
  });
  assert.equal(changed.lines[2].text[0], "9");
  checks.changed = hash(JSON.stringify(changed));
  const cells = measure("expandVisibleCells", 20, () => changed.lines.map(cellsOf));
  checks.cells = hash(JSON.stringify(cells));
  const formatted = measure("formatHistory", 1, () => t.format({ scrollback: Infinity }));
  checks.format = hash(formatted);
  const snapshot = measure("snapshotHistory", 1, () => t.snapshot());
  checks.snapshot = hash(snapshot);
  const peer = create(12000);
  const peerMemory = peer.vt._ghostty.exports.memory;
  const beforeRestore = peerMemory.buffer.byteLength;
  peer.restore(snapshot);
  const restoreGrowthBytes = peerMemory.buffer.byteLength - beforeRestore;
  measure("restoreHistory", 1, () => peer.restore(snapshot));
  const replies = [];
  for (const terminal of [t, peer]) {
    const seen = [];
    terminal.onReply((bytes) => seen.push(Buffer.from(bytes).toString("hex")));
    terminal.write("continued\x1b[6n");
    assert.equal(seen.length, 1);
    replies.push(seen[0]);
  }
  assert.equal(replies[0], replies[1]);
  checks.reply = replies[0];
  assert.deepEqual(t.screen(), peer.screen());
  assert.equal(peer.format({ scrollback: Infinity }), t.format({ scrollback: Infinity }));
  t.dispose();
  peer.dispose();

  // Each wrapper stays reachable. Weak references do not extend the life of the engine.
  const wrappers = [],
    refs = [];
  const sampleHeap = async () => {
    for (let n = 0; n < 6; n++) {
      await new Promise(globalThis.setImmediate);
      globalThis.gc();
    }
    return {
      heapUsed: process.memoryUsage().heapUsed,
      reachableMemories: refs.filter((ref) => ref.deref()).length,
    };
  };
  const idle = await sampleHeap();
  for (let i = 0; i < 20; i++) {
    const terminal = create(1000);
    terminal.write("example\r\n".repeat(2000));
    terminal.screen();
    terminal.encode({ type: "key", code: "KeyA" });
    terminal.trackCommands({ sessionId: "bench", epoch: String(i), capacity: 3, maxOutputLength: 4 });
    refs.push(new WeakRef(terminal.vt._ghostty.exports.memory));
    wrappers.push(terminal);
  }
  const open = await sampleHeap();
  assert.equal(open.reachableMemories, 20);
  wrappers.forEach((terminal) => terminal.dispose());
  const disposed = await sampleHeap();
  assert(wrappers.every((terminal) => terminal.commands === undefined));

  // The low-level browser terminal is the owner of the display cache. No canvas or DOM.
  const { Ghostty } = await import(pathToFileURL(join(dir, manifest.exports["."].import)));
  const display = Ghostty.fromInstance(new WebAssembly.Instance(engine.module, {}));
  const vt = display.createTerminal({ cols: 200, rows: 40, maxScrollback: 10000 });
  vt.write("row\r\n".repeat(2200));
  const history = vt.getScrollbackLength();
  for (let i = 0; i < 2000; i++) assert.equal(vt.getScrollbackLine(i)[0].codepoint, 114);
  const cachedCells = [...vt.scrollbackRowCache.values()].reduce((sum, cells) => sum + cells.length, 0);
  const inspected = await sampleHeap();
  vt.releaseCachedRows();
  const suspended = await sampleHeap();
  assert.equal(vt.getScrollbackLength(), history);
  assert.equal(vt.scrollbackRowCache.size, 0);
  vt.dispose();
  const commands = [];
  for (const spec of [
    { columns: 120, rows: 32, lines: 10000, repeats: 18, limit: 4096 },
    { columns: 512, rows: 32, lines: 10000, repeats: 80, limit: 4096 },
    { columns: 8192, rows: 32, lines: 256, repeats: 1360, limit: 256 },
  ]) {
    for (const prompt of [false, true]) commands.push(capture(engine, { ...spec, prompt }));
  }
  return {
    version: manifest.version,
    wasm: hash(readFileSync(join(dir, manifest.exports["./wasm"]))),
    checks,
    snapshotBytes: snapshot.byteLength,
    observations,
    commands,
    wasmGrowthBytes: growth,
    restoreGrowthBytes,
    wrappers: { count: wrappers.length, idle, open, disposed },
    cache: { history, cachedCells, inspected, suspended },
  };
}

if (process.argv[2] === "--sample") {
  console.log(JSON.stringify(await sample(process.argv[3])));
} else {
  const scratch = mkdtempSync(join(tmpdir(), "vt-sdk-"));
  try {
    const pkg = resolve(process.argv[2] ?? "packages/ghostty-vt-js");
    const controls = [await published(scratch, vtControl(pkg).id), pkg];
    const rounds = [];
    for (const order of orders(controls)) {
      for (const dir of order) {
        const result = JSON.parse(
          execFileSync(process.execPath, ["--expose-gc", import.meta.filename, "--sample", dir], { encoding: "utf8" }),
        );
        if (rounds.length) {
          assert.deepEqual(result.checks, rounds[0].checks);
          assert.equal(result.wasm, rounds[0].wasm);
          assert.equal(result.cache.history, rounds[0].cache.history);
          for (const [i, observation] of result.commands.entries()) {
            for (const field of ["columns", "rows", "lines", "limit", "prompt", "bytes", "inputSha256", "outputSha256"])
              assert.equal(observation[field], rounds[0].commands[i][field]);
          }
        }
        rounds.push(result);
      }
    }
    console.log(
      JSON.stringify(
        {
          runtime: process.version,
          cpu: cpus()[0].model,
          os: process.platform,
          arch: process.arch,
          grid,
          trials,
          warmups: 2,
          unit: "ms per operation",
          rounds,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
