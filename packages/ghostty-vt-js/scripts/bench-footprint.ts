/** bun run build && bun scripts/bench-footprint.ts (Node 24 on PATH). All sizes in bytes. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { GhosttyTerminalData, type GhosttyExports } from "../src/wasm/abi.ts";
import { withMemory } from "../src/wasm/conventions.ts";
import { offsetOf, readU8, readU64, sizeOf, writeU32, type FieldName } from "../src/wasm/memory.ts";
import { check } from "../src/wasm/result.ts";
import release from "../wasm/release.json" with { type: "json" };

function sizes(bytes: Uint8Array) {
  const params = { [constants.BROTLI_PARAM_QUALITY]: 11 };
  return { raw: bytes.length, brotli: brotliCompressSync(bytes, { params }).length };
}

async function bundle(suffix: "" | "/canvas" | "/xterm") {
  const root = join(import.meta.dirname, "..");
  const entry = join(root, "embed.js");
  const build = await Bun.build({
    root, entrypoints: [entry], target: "browser", minify: true, metafile: true,
    define: { "process.env.NODE_ENV": '"production"' },
    files: {
      [entry]: `
        import { init, Terminal, setGhosttyWasmUrl } from "@gkoreli/ghostty-vt-js${suffix}";
        import url from "@gkoreli/ghostty-vt-js/wasm" with { type: "file" };
        setGhosttyWasmUrl(url);
        export { init, Terminal };
      `,
    },
  });
  if (!build.success) throw new AggregateError(build.logs, "Browser build failed");
  const inputs = Object.keys(build.metafile!.inputs);
  assert.equal(inputs.some(path => path.includes("dist/xterm/")), suffix === "/xterm");
  assert(!inputs.some(path => path.includes("@xterm/")));
  assert.equal(inputs.some(path => path.includes("dist/browser-terminal/gpu/")), suffix !== "/canvas");
  assert.equal(build.outputs.length, 2);
  const js = build.outputs.find(file => file.kind === "entry-point");
  const asset = build.outputs.find(file => file.kind === "asset" && file.path.endsWith(".wasm"));
  assert(js && asset);
  const wasm = new Uint8Array(await asset.arrayBuffer());
  assert.equal(createHash("sha256").update(wasm).digest("hex"), release.sha256);
  return { js: sizes(new Uint8Array(await js.arrayBuffer())), wasm };
}

const grid = { cols: 120, rows: 32, maxScrollback: 1000 };
const lines = 2048;

/** terminal.h: MEMORY_USAGE scans all pages. Sample only between phases, outside the write loop. */
export function terminalMemory(ex: GhosttyExports, handle: number) {
  const struct = "GhosttyTerminalMemoryUsage";
  const size = sizeOf(struct);
  return withMemory(ex, size, ptr => {
    writeU32(ex.memory, ptr + offsetOf(struct, "size"), size);
    check("ghostty_terminal_get(MEMORY_USAGE)", ex.ghostty_terminal_get(handle, GhosttyTerminalData.MEMORY_USAGE, ptr));
    const count = (field: FieldName<typeof struct>) => Number(readU64(ex.memory, ptr + offsetOf(struct, field)));
    const screen = (name: "primary" | "alternate") => ({
      pages: count(`${name}_pages`),
      residentBytes: count(`${name}_resident_bytes`),
      reservedBytes: count(`${name}_virtual_bytes`),
      compressedPages: count(`${name}_compressed_pages`),
      compressedBytes: count(`${name}_compressed_bytes`),
      imageBytes: count(`${name}_image_bytes`),
    });
    return {
      compressionSupported: readU8(ex.memory, ptr + offsetOf(struct, "compression_supported")) !== 0,
      primary: screen("primary"),
      alternate: screen("alternate"),
    };
  });
}

async function memory(count: number) {
  const { Ghostty } = await import("../src/browser-terminal/ghostty.ts");
  const { WriteBuffer } = await import("../src/browser-terminal/write-buffer.ts");
  const { instantiateEmulator } = await import("../src/terminal-screen-emulator/wasm-loader.ts");
  const engine = Ghostty.fromInstance(await instantiateEmulator());
  function sample() {
    global.gc!();
    const { rss, heapUsed } = process.memoryUsage();
    return { rss, heapUsed, wasmCapacity: engine.exports.memory.buffer.byteLength };
  }

  const loaded = sample();
  const panes = Array.from({ length: count }, () => {
    const terminal = engine.createTerminal(grid);
    const queue = new WriteBuffer<string>(text => terminal.write(text));
    return { terminal, queue };
  });
  function samplePanes() {
    const processSample = sample();
    // Every pane gets identical input. Verify each one before reporting a common value.
    const [perTerminal, ...others] = panes.map(({ terminal }) => terminalMemory(engine.exports, terminal.handle));
    for (const other of others) assert.deepEqual(other, perTerminal);
    return { ...processSample, perTerminal };
  }
  function checkRow(row: number, expected: string) {
    for (const { terminal } of panes) {
      terminal.beginFrame();
      try {
        const cells = terminal.getLine(row)!;
        assert.equal(cells.map(cell => String.fromCodePoint(cell.codepoint || 32)).join("").trimEnd(), expected);
      } finally { terminal.endFrame(); }
    }
  }
  try {
    for (const { queue } of panes) await new Promise<void>(done => queue.write("$ ", done));
    const idle = samplePanes();
    checkRow(0, "$");
    const firstFrame = samplePanes();
    for (const { queue } of panes) {
      await new Promise<void>(done => {
        for (let i = 0; i < lines; i++) {
          queue.write(`\r\x1b[32mINFO\x1b[0m request ${i}\r\n`, i === lines - 1 ? done : undefined);
        }
      });
    }
    checkRow(grid.rows - 2, `INFO request ${lines - 1}`);
    const history = panes[0].terminal.getScrollbackLength();
    assert(history > 0 && panes.every(({ terminal }) => terminal.getScrollbackLength() === history));
    return { node: process.version, count, loaded, idle, firstFrame, afterBurst: samplePanes(), history };
  } finally {
    for (const { terminal, queue } of panes) { queue.dispose(); terminal.dispose(); }
  }
}

/** A retained wrapper makes cache ownership visible even after disposal. Counts exclude caller-held rows. */
async function retainedRows() {
  const { Ghostty } = await import("../src/browser-terminal/ghostty.ts");
  const { instantiateEmulator } = await import("../src/terminal-screen-emulator/wasm-loader.ts");
  const { heapStats } = await import("bun:jsc");
  const engine = Ghostty.fromInstance(await instantiateEmulator());
  const vt = engine.createTerminal({ cols: 200, rows: 40, maxScrollback: 10000 });
  function sample() {
    Bun.gc(true);
    let cachedCells = 0;
    for (const row of vt["scrollbackRowCache"].values()) cachedCells += row?.length ?? 0;
    return { cachedCells, heapBytes: heapStats().heapSize, wasmCapacity: engine.exports.memory.buffer.byteLength };
  }
  function read() {
    for (let y = 0; y < 2000; y++) assert(vt.getScrollbackLine(y));
  }
  try {
    vt.write("row\r\n".repeat(2200));
    vt.beginFrame();
    vt.endFrame();
    const history = vt.getScrollbackLength();
    read();
    const inspected = sample();
    vt.releaseCachedRows();
    const suspended = sample();
    assert.equal(vt.getScrollbackLength(), history);
    read(); // Exercise disposal with a full cache again.
    vt.dispose();
    const disposed = sample();
    assert.equal(suspended.cachedCells, 0);
    assert.equal(disposed.cachedCells, 0);
    return { history, inspected, suspended, disposed };
  } finally {
    vt.dispose();
  }
}

async function report() {
  const native = await bundle("");
  const canvas = await bundle("/canvas");
  const adapter = await bundle("/xterm");
  const samples = [1, 10].map(count => JSON.parse(execFileSync("node", [
    "--expose-gc", import.meta.filename, "--memory", String(count),
  ], { encoding: "utf8" })));
  console.log(JSON.stringify({
    bun: Bun.version, platform: process.platform, arch: process.arch,
    js: { native: native.js, canvas: canvas.js, xtermAdapter: adapter.js },
    wasm: { version: release.version, sha256: release.sha256, ...sizes(native.wasm) },
    engine: { grid, linesPerPane: lines, samples },
    retainedRows: await retainedRows(),
  }, null, 2));
}

if (import.meta.main) {
  if (process.argv[2] === "--memory") console.log(JSON.stringify(await memory(Number(process.argv[3]))));
  else await report();
}
