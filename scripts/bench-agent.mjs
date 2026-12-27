// node scripts/bench-agent.mjs [unpacked VT directory]
// Read the same output after the corresponding write completes. No paint or PTY.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { orders, published, vtControl } from "./benchmark-packages.mjs";

const columns = 120,
  rows = 32,
  scrollback = 10000;
const lines = 2000,
  panes = 16;
const trials = 9,
  warmups = 2;
const encoder = new TextEncoder();
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const number = (i) => String(i).padStart(5, "0");
const body = " compiled module/src/terminal.ts 漢字 e\u0301  " + "ok ".repeat(10).trimEnd();
const row = (i) => number(i) + body;
const decorated = (i) => "\x1b[1;32m" + number(i) + "\x1b[0m" + body;
const seed = encoder.encode(Array.from({ length: lines }, (_, i) => decorated(i)).join("\r\n"));
const history = Array.from({ length: lines }, (_, i) => row(i)).join("\n");
const visible = Array.from({ length: rows }, (_, i) => row(lines - rows + i));

async function factory(dir, pkg) {
  if (pkg.name === "@xterm/headless") {
    const {
      default: { Terminal },
    } = await import(pathToFileURL(join(dir, pkg.main)));
    return () => {
      const t = new Terminal({ cols: columns, rows, scrollback, allowProposedApi: true });
      const read = (all) => {
        // Every line in this corpus is shorter than the grid and ends with nonblank text.
        const view = t.buffer.active;
        const parts = [];
        for (let y = all ? 0 : view.viewportY; y < view.length; y++)
          parts.push(view.getLine(y).translateToString(true));
        return parts.join("\n");
      };
      return {
        write: (bytes) => new Promise((done) => t.write(bytes, done)),
        read: () => read(false),
        format: () => read(false),
        history: () => read(true),
        depth: () => t.buffer.active.baseY,
        dispose: () => t.dispose(),
      };
    };
  }
  assert.equal(pkg.name, "@gkoreli/ghostty-vt-js");
  const { loadEngine, textOf } = await import(pathToFileURL(join(dir, pkg.exports["./headless"].import)));
  const engine = await loadEngine();
  // 1.16 predates textOf. This input has no soft wraps.
  const text = textOf ?? ((screen) => screen.lines.map((line) => line.text).join("\n"));
  return () => {
    const t = engine.createTerminal({ columns, rows, scrollback });
    return {
      write: (bytes) => t.write(bytes),
      read: () => text(t.screen()),
      format: () => (t.formatBytes ? t.formatBytes() : t.format()),
      history: () => (t.formatBytes ? t.formatBytes({ scrollback: Infinity }) : t.format({ scrollback: Infinity })),
      depth: () => t.screen().history,
      dispose: () => t.dispose(),
    };
  };
}

async function memory() {
  for (let i = 0; i < 4; i++) {
    await new Promise(globalThis.setImmediate);
    globalThis.gc();
  }
  const { rss, heapUsed, external, arrayBuffers } = process.memoryUsage();
  return { rss, heapUsed, external, arrayBuffers };
}

async function occupancy(create) {
  const open = [];
  try {
    const before = await memory();
    for (let i = 0; i < panes; i++) {
      const t = create();
      open.push(t);
      await t.write(seed);
      assert.equal(t.read(), visible.join("\n"));
      assert.equal(t.depth(), lines - rows);
    }
    const after = await memory();
    for (const t of open) assert.equal(t.read(), visible.join("\n"));
    return { before, after };
  } finally {
    for (const t of open) t.dispose();
  }
}

async function sample(dir) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json")));
  const create = await factory(dir, pkg);
  const t = create();
  const results = {};
  const digest = createHash("sha256");
  try {
    await t.write(seed);
    assert.equal(t.depth(), lines - rows);
    assert.equal(t.read(), visible.join("\n"));
    const full = t.history();
    assert.equal(typeof full === "string" ? full : Buffer.from(full).toString("utf8"), history);
    const time = async (name, n, read, update, expected) => {
      const us = [];
      for (let trial = -warmups; trial < trials; trial++) {
        let elapsed = 0;
        for (let i = 0; i < n; i++) {
          const index = (trial + warmups) * n + i;
          if (update) await t.write(encoder.encode(update(index)));
          const start = performance.now();
          const output = read();
          const value = typeof output === "string" ? encoder.encode(output) : output;
          elapsed += performance.now() - start;
          // Compare every read, including all warmups, outside the timer.
          assert(
            Buffer.from(value.buffer, value.byteOffset, value.byteLength).equals(encoder.encode(expected(index))),
            name + " at " + index,
          );
          digest.update(value);
        }
        if (trial >= 0) us.push((elapsed * 1000) / n);
      }
      results[name] = { n, us, median: us.toSorted((a, b) => a - b)[trials >> 1] };
    };
    await time("unchanged", 100, t.read, null, () => visible.join("\n"));
    await time("history", 3, t.history, null, () => history);
    await time(
      "oneCell",
      20,
      t.read,
      (i) => "\x1b[1;1H" + ((1 + i) % 10),
      (i) => ((1 + i) % 10) + visible.join("\n").slice(1),
    );
    for (const [name, read] of [
      ["redraw", t.read],
      ["redrawText", t.format],
    ]) {
      await time(
        name,
        20,
        read,
        (i) => "\x1b[H" + Array.from({ length: rows }, (_, y) => decorated(i * rows + y)).join("\r\n"),
        (i) => Array.from({ length: rows }, (_, y) => row(i * rows + y)).join("\n"),
      );
    }
  } finally {
    t.dispose();
  }
  return {
    name: pkg.name,
    version: pkg.version,
    outputSha256: digest.digest("hex"),
    results,
    memory: await occupancy(create),
  };
}

if (process.argv[2] === "--sample") {
  console.log(JSON.stringify(await sample(process.argv[3])));
} else {
  const scratch = mkdtempSync(join(tmpdir(), "vt-agent-"));
  try {
    const pkg = resolve(process.argv[2] ?? "packages/ghostty-vt-js");
    const dirs = [await published(scratch, "headless"), await published(scratch, vtControl(pkg).id), pkg];
    const rounds = [];
    for (const order of orders(dirs)) {
      for (const dir of order) {
        const result = JSON.parse(
          execFileSync(process.execPath, ["--expose-gc", import.meta.filename, "--sample", dir], { encoding: "utf8" }),
        );
        if (rounds.length) assert.equal(result.outputSha256, rounds[0].outputSha256);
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
          columns,
          rows,
          scrollback,
          lines,
          seedBytes: seed.length,
          seedSha256: sha256(seed),
          panes,
          trials,
          warmups,
          unit: "microseconds per read including UTF-8 encoding, excluding the write and result check",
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
