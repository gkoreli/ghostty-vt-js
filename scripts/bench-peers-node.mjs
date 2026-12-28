// Run with pinned Bun and Node on PATH: bun scripts/bench-peers-node.mjs <json-file>
// Reusing the same path verifies the saved run. Use a new path for fresh timings.
// Add --steady for the longer write profile. Add --smoke or --steady-smoke to verify one short block.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { published } from "./benchmark-packages.mjs";
import { summarizePeerNode, summarizeSteadyPeerNode, verifyPeerNode } from "./check-peers-node.mjs";
import {
  addProof,
  encode,
  expectedEvidence,
  getOrder,
  grid,
  jobs,
  headlessMethod,
  metrics,
  headlessPackages,
  panes,
  memoryFixtures,
  profiles,
  reuseProbe,
  runtimes,
  sha256,
  steadyEvidence,
  steadyInput,
  steadyJobs,
  steadyMethod,
  steadyOrder,
  steadyProfiles,
} from "./peers-node-fixtures.mjs";

const vt = "vt119";
const packages = headlessPackages(undefined, vt);
const method = headlessMethod(vt);
const { columns, rows, scrollback } = grid;
const trimRow = (text) => text.replace(/ +$/, "");
const dataUrl = (bytes) => "data:application/wasm;base64," + bytes.toString("base64");
const hex = (value) => "#" + value.toString(16).padStart(6, "0");
const syncWrite = (write) => (chunks) => {
  for (const chunk of chunks) write(chunk);
};

function coderLine(cells, start, grapheme) {
  let text = "";
  for (let x = 0; x < columns; x++) {
    const cell = cells[start + x];
    if (cell.width === 0) continue;
    text += cell.grapheme_len ? grapheme(x) : String.fromCodePoint(cell.codepoint || 32);
  }
  return trimRow(text);
}

function wtermLine(length, cellAt) {
  let text = "";
  for (let x = 0; x < length; x++) {
    const cell = cellAt(x);
    if (cell.width === 0) continue;
    text += cell.chars ?? String.fromCodePoint(cell.char || 32);
  }
  return trimRow(text);
}

async function factory(id, dir, shareCoderInstance = false) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json")));
  const { name, version, wasmSha256 } = packages[id];
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, version);
  const open = (path) => import(pathToFileURL(join(dir, path)));
  const readWasm = (entry) => {
    const bytes = readFileSync(join(dir, pkg.exports[entry]));
    assert.equal(sha256(bytes), wasmSha256);
    return bytes;
  };

  if (id === vt) {
    const { loadEngine } = await open(pkg.exports["./headless"].import);
    const engine = await loadEngine(readWasm("./wasm"));
    return () => {
      const t = engine.createTerminal({ columns, rows, scrollback });
      return {
        write: syncWrite((bytes) => t.write(bytes)),
        read: (all) => t.formatBytes({ scrollback: all ? Infinity : 0 }),
        state: (styled) => {
          const screen = t.screen();
          return {
            cursor: [screen.cursor?.x, screen.cursor?.y],
            depth: screen.history,
            alternate: screen.buffer === "alternate",
            foreground: styled ? screen.lines[0].spans[0]?.style.foreground : null,
          };
        },
        dispose: () => t.dispose(),
      };
    };
  }

  if (id === "headless") {
    const {
      default: { Terminal },
    } = await open(pkg.main);
    return () => {
      const t = new Terminal({ cols: columns, rows, scrollback, allowProposedApi: true });
      return {
        write: (chunks) =>
          new Promise((done) => {
            for (let i = 0; i < chunks.length; i++) t.write(chunks[i], i === chunks.length - 1 ? done : undefined);
          }),
        read: (all) => {
          const buffer = t.buffer.active;
          const lines = [];
          for (let y = all ? 0 : buffer.baseY; y < buffer.baseY + rows; y++) {
            lines.push(buffer.getLine(y).translateToString(true));
          }
          return encode(lines.join("\n"));
        },
        state: (styled) => {
          const buffer = t.buffer.active;
          const cell = styled ? buffer.getLine(buffer.baseY).getCell(0) : null;
          return {
            cursor: [buffer.cursorX, buffer.cursorY],
            depth: buffer.baseY,
            alternate: buffer.type === "alternate",
            foreground: cell?.isFgRGB() ? hex(cell.getFgColor()) : null,
          };
        },
        dispose: () => t.dispose(),
      };
    };
  }

  if (id === "coder") {
    const { Ghostty } = await open(pkg.exports["."].import);
    // The published loader accepts a URL. The data URL supplies the packaged WASM without browser globals or network I/O.
    const url = dataUrl(readWasm("./ghostty-vt.wasm"));
    const shared = shareCoderInstance ? await Ghostty.load(url) : null;
    return async () => {
      const engine = shared ?? (await Ghostty.load(url));
      const t = engine.createTerminal(columns, rows, { scrollbackLimit: scrollback });
      return {
        write: syncWrite((bytes) => t.write(bytes)),
        read: (all) => {
          t.update();
          const viewport = t.getViewport();
          const visible = [];
          for (let y = 0; y < rows; y++) {
            visible.push(coderLine(viewport, y * columns, (x) => t.getGraphemeString(y, x)));
          }
          if (!all) return encode(visible.join("\n"));
          const history = [];
          const depth = t.getScrollbackLength();
          for (let y = 0; y < depth; y++) {
            history.push(coderLine(t.getScrollbackLine(y), 0, (x) => t.getScrollbackGraphemeString(y, x)));
          }
          return encode(history.concat(visible).join("\n"));
        },
        state: (styled) => {
          const { viewportX, viewportY } = t.getCursor();
          let foreground = null;
          if (styled) {
            const { fg_r, fg_g, fg_b } = t.getViewport()[0];
            foreground = hex((fg_r << 16) + (fg_g << 8) + fg_b);
          }
          return {
            cursor: [viewportX, viewportY],
            depth: t.getScrollbackLength(),
            alternate: t.isAlternateScreen(),
            foreground,
          };
        },
        dispose: () => t.free(),
      };
    };
  }

  assert.equal(id, "wcore");
  const { WasmBridge } = await open(pkg.exports["."].import);
  const url = dataUrl(readWasm("./wasm"));
  return async () => {
    const t = await WasmBridge.load(url);
    t.init(columns, rows);
    t.setScrollbackLines(scrollback);
    return {
      write: syncWrite((bytes) => t.writeRaw(bytes)),
      read: (all) => {
        const lines = [];
        if (all) {
          // The public history offset counts back from the newest row.
          for (let y = t.getScrollbackCount() - 1; y >= 0; y--) {
            lines.push(wtermLine(t.getScrollbackLineLen(y), (x) => t.getScrollbackCell(y, x)));
          }
        }
        for (let y = 0; y < rows; y++) lines.push(wtermLine(columns, (x) => t.getCell(y, x)));
        return encode(lines.join("\n"));
      },
      state: (styled) => {
        const { row, col } = t.getCursor();
        const color = styled ? t.getCell(0, 0).fgRgb : undefined;
        return {
          cursor: [col, row],
          depth: t.getScrollbackCount(),
          alternate: t.usingAltScreen(),
          foreground: color === undefined ? null : hex(color),
        };
      },
    };
  };
}

function firstDifferentByte(bytes, expected) {
  const actual = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (actual.equals(expected)) return null;
  let byte = 0;
  while (byte < Math.min(bytes.length, expected.length) && bytes[byte] === expected[byte]) byte++;
  return byte;
}

function check(terminal, bytes, expected, evidence, label) {
  const different = firstDifferentByte(bytes, expected.bytes);
  assert.equal(
    different,
    null,
    `${label}: output differs at byte ${different} (actual ${bytes.length}, expected ${expected.bytes.length} bytes)`,
  );
  const state = terminal.state(expected.foreground !== null);
  const { bytes: _, ...expectedState } = expected;
  assert.deepEqual(state, expectedState, label);
  addProof(evidence, { bytes, ...state });
}

async function measureJob(terminal, { prepare, chunks, expected }, key, evidence) {
  if (prepare.length) await terminal.write(prepare);
  const bulk = metrics[key].scope === "bulk";
  const history = expected.depth > 0;
  const start = performance.now();
  const pending = terminal.write(chunks);
  if (pending) await pending;
  const bytes = bulk ? undefined : terminal.read(history);
  const elapsed = performance.now() - start;
  check(terminal, bytes ?? terminal.read(history), expected, evidence, key);
  return bulk ? chunks.reduce((sum, chunk) => sum + chunk.length, 0) / 2 ** 20 / (elapsed / 1000) : elapsed * 1000;
}

async function memorySample(create, runtime) {
  const gc = runtime === "bun" ? () => Bun.gc(true) : globalThis.gc;
  assert.equal(typeof gc, "function");
  const memory = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise(globalThis.setImmediate);
      gc();
    }
    const { rss, heapUsed, external, arrayBuffers } = process.memoryUsage();
    return { rss, heapUsed, external, arrayBuffers };
  };
  const open = [];
  const evidence = createHash("sha256");
  const before = await memory();
  try {
    for (const { chunks } of memoryFixtures) {
      const t = await create();
      open.push(t);
      await t.write(chunks);
    }
    const after = await memory();
    for (const [i, t] of open.entries()) {
      check(t, t.read(true), memoryFixtures[i].expected, evidence, "populated pane");
    }
    return { before, after, outputSha256: evidence.digest("hex") };
  } finally {
    for (const t of open) t.dispose?.();
    open.length = 0;
  }
}

async function checkReuse(create) {
  {
    const before = await create();
    try {
      await before.write(reuseProbe.before.chunks);
    } finally {
      before.dispose?.();
    }
  }

  const after = await create();
  try {
    const { chunks, expected } = reuseProbe.after;
    await after.write(chunks);
    const bytes = after.read(true);
    const { cursor, depth, alternate } = after.state(false);
    assert.deepEqual(
      { cursor, depth, alternate },
      { cursor: expected.cursor, depth: expected.depth, alternate: expected.alternate },
    );
    const different = firstDifferentByte(bytes, expected.bytes);
    return {
      status: different === null ? "exact" : "output-mismatch",
      outputSha256: sha256(bytes),
      firstDifferentByte: different,
      bytes: bytes.length,
      cursor,
      depth,
      alternate,
    };
  } finally {
    after.dispose?.();
  }
}

async function worker(id, dir, profile) {
  const runtime = process.versions.bun ? "bun" : "node";
  const version = process.versions[runtime];
  assert.equal(version, runtimes[runtime]);
  const create = await factory(id, dir);
  const results = {};
  for (const [key, list] of Object.entries(jobs(profile))) {
    const evidence = createHash("sha256");
    const samples = [];
    const bulk = metrics[key].scope === "bulk";
    const shared = bulk ? null : await create();
    try {
      for (const [i, job] of list.entries()) {
        const terminal = shared ?? (await create());
        try {
          const value = await measureJob(terminal, job, key, evidence);
          if (i >= profiles[profile].warmups) samples.push(value);
        } finally {
          if (bulk) terminal.dispose?.();
        }
      }
    } finally {
      shared?.dispose?.();
    }
    results[key] = { samples, outputSha256: evidence.digest("hex") };
  }
  // Give the memory sample and the lifecycle probe separately loaded Coder engines.
  const createForMemory = id === "coder" ? await factory(id, dir, true) : create;
  const memory = await memorySample(createForMemory, runtime);
  const createForReuse = id === "coder" ? await factory(id, dir, true) : create;
  return { id, runtime, version, results, memory, reuse: await checkReuse(createForReuse) };
}

function reuse(profile, output) {
  assert(output, "Supply a result file");
  if (!existsSync(output)) return false;
  const saved = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(saved.profile, profile, "Existing result uses a different profile");
  assert.deepEqual(saved.packages, packages, "Existing result uses different releases");
  verifyPeerNode(saved);
  console.log("Verified existing", profile, "observations, no workers started");
  return true;
}

async function run(profile, output) {
  if (reuse(profile, output)) return;
  assert.equal(process.versions.bun, runtimes.bun);
  const scratch = mkdtempSync(join(tmpdir(), "peer-node-benchmark-"));
  try {
    const dirs = {};
    for (const id of Object.keys(packages)) dirs[id] = await published(scratch, id, packages[id].version);
    const blocks = [];
    for (let i = 0; i < profiles[profile].blockCount; i++) {
      const observations = [];
      for (const { id, runtime } of getOrder(i, packages)) {
        const exe = runtime === "bun" ? process.execPath : "node";
        const flags = runtime === "node" ? ["--expose-gc"] : [];
        const child = spawnSync(exe, [...flags, fileURLToPath(import.meta.url), "--worker", id, dirs[id], profile], {
          encoding: "utf8",
          timeout: 120_000,
        });
        if (child.error) throw child.error;
        assert.equal(child.status, 0, `${id} on ${runtime}: ${child.stderr}`);
        observations.push(JSON.parse(child.stdout));
      }
      blocks.push({ index: i, observations });
      console.log(profile, "block", i + 1, "of", profiles[profile].blockCount);
    }
    const data = {
      schema: 1,
      profile,
      sampling: profiles[profile],
      environment: { os: process.platform, release: release(), arch: process.arch, cpu: cpus()[0].model },
      packages,
      runtimes,
      grid,
      panes,
      method,
      fixtures: expectedEvidence(profile),
      blocks,
      summary: summarizePeerNode(blocks, packages),
    };
    verifyPeerNode(data);
    writeFileSync(resolve(output), JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function steadyTrial(create, { prepare, chunks, expected }, label) {
  const terminal = await create();
  try {
    await terminal.write(prepare);
    const start = performance.now();
    const pending = terminal.write(chunks);
    if (pending) await pending;
    const elapsedMs = performance.now() - start;
    const proof = createHash("sha256");
    check(terminal, terminal.read(false), expected, proof, label);
    await terminal.write([encode("\x1b[?1049l")]);
    const primary = terminal.state(false);
    assert.equal(primary.alternate, false, label);
    assert.equal(primary.depth, 0, label);
    const input = steadyInput(chunks);
    return {
      ...input,
      elapsedMs,
      throughputMiBs: input.inputBytes / 2 ** 20 / (elapsedMs / 1000),
      outputSha256: proof.digest("hex"),
      primaryDepth: primary.depth,
    };
  } finally {
    terminal.dispose?.();
  }
}

async function steadyWorker(id, dir, profile, block, memoryOnly) {
  const runtime = process.versions.bun ? "bun" : "node";
  const version = process.versions[runtime];
  assert.equal(version, runtimes[runtime]);
  const identity = { id, runtime, version };
  if (memoryOnly) {
    const create = await factory(id, dir, id === "coder");
    return { ...identity, memory: await memorySample(create, runtime) };
  }

  const create = await factory(id, dir);
  const results = {};
  for (const kind of steadyOrder(Number(block))) {
    const cases = steadyJobs(profile, kind);
    await steadyTrial(create, cases.short, `${kind} warmup`);
    const order = Number(block) % 2 ? ["long", "short"] : ["short", "long"];
    results[kind] = {};
    for (const size of order) {
      results[kind][size] = await steadyTrial(create, cases[size], `${kind} ${size}`);
    }
  }
  return { ...identity, results };
}

function steadyChild({ id, runtime }, dirs, profile, index, memoryOnly) {
  const exe = runtime === "bun" ? process.execPath : "node";
  const flags = runtime === "node" && memoryOnly ? ["--expose-gc"] : [];
  const mode = memoryOnly ? "--steady-memory-worker" : "--steady-worker";
  const child = spawnSync(exe, [...flags, fileURLToPath(import.meta.url), mode, id, dirs[id], profile, String(index)], {
    encoding: "utf8",
    timeout: 120_000,
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, `${id} on ${runtime}: ${child.stderr}`);
  return JSON.parse(child.stdout);
}

async function runSteady(profile, output) {
  if (reuse(profile, output)) return;
  assert.equal(process.versions.bun, runtimes.bun);
  const scratch = mkdtempSync(join(tmpdir(), "peer-node-steady-"));
  try {
    const dirs = {};
    for (const id of Object.keys(packages)) dirs[id] = await published(scratch, id, packages[id].version);
    const sampling = steadyProfiles[profile];
    const runBlocks = (memoryOnly) =>
      Array.from({ length: sampling.blockCount }, (_, index) => {
        const observations = getOrder(index, packages).map((entry) =>
          steadyChild(entry, dirs, profile, index, memoryOnly),
        );
        console.log(profile, memoryOnly ? "RSS" : "timing", "block", index + 1, "of", sampling.blockCount);
        return { index, observations };
      });
    const timingBlocks = runBlocks(false);
    const memoryBlocks = runBlocks(true);
    const data = {
      schema: 2,
      profile,
      sampling,
      environment: { os: process.platform, release: release(), arch: process.arch, cpu: cpus()[0].model },
      packages,
      runtimes,
      grid,
      panes,
      method: steadyMethod,
      fixtures: steadyEvidence(profile),
      timingBlocks,
      memoryBlocks,
      summary: summarizeSteadyPeerNode(timingBlocks, memoryBlocks, packages),
    };
    verifyPeerNode(data);
    writeFileSync(resolve(output), JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const [first, ...args] = process.argv.slice(2);
if (first === "--worker") {
  console.log(JSON.stringify(await worker(...args)));
} else if (first === "--steady-worker" || first === "--steady-memory-worker") {
  console.log(JSON.stringify(await steadyWorker(...args, first === "--steady-memory-worker")));
} else if (first === "--steady" || first === "--steady-smoke") {
  await runSteady(first.slice(2), args[0]);
} else if (first === "--smoke") {
  await run("smoke", args[0]);
} else {
  await run("full", first);
}
