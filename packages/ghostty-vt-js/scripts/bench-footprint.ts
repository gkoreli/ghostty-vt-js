/** bun run build && bun scripts/bench-footprint.ts (Node 24 on PATH). All sizes in bytes. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import release from "../wasm/release.json" with { type: "json" };

function sizes(bytes: Uint8Array) {
  const params = { [constants.BROTLI_PARAM_QUALITY]: 11 };
  return { raw: bytes.length, brotli: brotliCompressSync(bytes, { params }).length };
}

async function bundle(suffix: "" | "/xterm") {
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
    const idle = sample();
    checkRow(0, "$");
    const firstFrame = sample();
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
    return { node: process.version, count, loaded, idle, firstFrame, afterBurst: sample(), history };
  } finally {
    for (const { terminal, queue } of panes) { queue.dispose(); terminal.dispose(); }
  }
}

if (process.argv[2] === "--memory") {
  console.log(JSON.stringify(await memory(Number(process.argv[3]))));
} else {
  const native = await bundle("");
  const adapter = await bundle("/xterm");
  const samples = [1, 10].map(count => JSON.parse(execFileSync("node", [
    "--expose-gc", import.meta.filename, "--memory", String(count),
  ], { encoding: "utf8" })));
  console.log(JSON.stringify({
    bun: Bun.version, platform: process.platform, arch: process.arch,
    js: { native: native.js, xtermAdapter: adapter.js },
    wasm: { version: release.version, sha256: release.sha256, ...sizes(native.wasm) },
    engine: { grid, linesPerPane: lines, samples },
  }, null, 2));
}
