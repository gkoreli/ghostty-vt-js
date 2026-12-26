/**
 * node scripts/bench-write-bursts.ts <path to @xterm/xterm/lib/xterm.js> [unpacked VT package directory]
 *
 * Run under Node 24. The xterm.js 6 browser build registers a global message listener that
 * keeps Bun 1.5.0 alive after the final sample. Supply the browser build from the host app
 * so the VT package needs no xterm.js runtime dependency. Both queues drain asynchronously.
 * Measures through the final parse callback with no DOM, layout, paint or transport.
 */
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

if (!process.argv[2]) throw new Error("Supply the path to @xterm/xterm/lib/xterm.js");
const { Terminal } = createRequire(import.meta.url)(resolve(process.argv[2]));
// Load the queue, engine and WASM from the same build, including when testing an npm tarball.
const packed = process.argv[3];
const load = (path: string) => import(packed
  ? pathToFileURL(resolve(packed, "dist", path + ".js")).href
  : new URL("../src/" + path + ".ts", import.meta.url).href);
const { Ghostty }: typeof import("../src/engine/ghostty.ts") = await load("engine/ghostty");
const { WriteBuffer }: typeof import("../src/browser-terminal/write-buffer.ts") = await load("browser-terminal/write-buffer");
const { instantiateEmulator }: typeof import("../src/terminal-screen-emulator/wasm-loader.ts") =
  await load("terminal-screen-emulator/wasm-loader");
const { GHOSTTY_MODE_LINEFEED }: typeof import("../src/wasm/abi.ts") = await load("wasm/abi");
const { setModeDefault }: typeof import("../src/wasm/terminal.ts") = await load("wasm/terminal");
const engine = Ghostty.fromInstance(await instantiateEmulator());
const cols = 120, rows = 32, scrollback = 1000;
const plain = Array.from({ length: 32768 }, (_, i) => {
  const id = String(i).padStart(6, "0");
  const status = i % 16 === 0 ? "WARN" : "INFO";
  return `${id} ${status} us-west api  GET /v1/items/${id}  200  request=${id}  elapsed=${1 + i % 37}ms\n`;
});

const styled = plain.map(line => line.replace("us-west", "東京")
  .replace(/WARN|INFO/, status => '\x1b[' + (status === "WARN" ? 33 : 32) + 'm' + status + '\x1b[0m'));

function ghostty() {
  const t = engine.createTerminal({ cols, rows, maxScrollback: scrollback });
  // BrowserTerminal installs convertEol once before accepting writes.
  setModeDefault(engine.exports, t.handle, GHOSTTY_MODE_LINEFEED, true);
  const queue = new WriteBuffer<string>(chunk => t.write(chunk));
  return {
    write: (s: string, cb?: () => void) => queue.write(s, cb),
    state() {
      t.beginFrame();
      try {
        const history = t.getScrollbackLength();
        const line = (row: NonNullable<ReturnType<typeof t.getLine>>) =>
          row.map(c => c.width === 0 ? "" : String.fromCodePoint(c.codepoint || 32)).join("").trimEnd();
        const screen = Array.from({ length: rows }, (_, i) => line(t.getLine(i)!));
        return { history, screen, first: line(t.getScrollbackLine(0)!) };
      } finally { t.endFrame(); }
    },
    dispose() { queue.dispose(); t.dispose(); },
  };
}

function xterm() {
  const t = new Terminal({ cols, rows, scrollback, allowProposedApi: true, convertEol: true, disableStdin: true });
  return {
    write: (s: string, cb?: () => void) => t.write(s, cb),
    state() {
      const b = t.buffer.active;
      const history = b.length - rows;
      const screen = Array.from({ length: rows }, (_, i) => b.getLine(history + i).translateToString(true));
      return { history, screen, first: b.getLine(0).translateToString(true) };
    },
    dispose() { t.dispose(); },
  };
}

const median = (times: number[]) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
const engines = { ghostty, xterm };
const runtime = process.versions.bun ? `Bun ${process.versions.bun}` : process.version;
const order = ["ghostty", "xterm"] as const;
for (const [group, lines] of [[1, plain], [64, plain], [64, styled], [0, plain]] as const) {
  // Zero means one write to an empty queue, waiting for completion before the next.
  const input = group === 0 ? lines.slice(0, 231) : group === 1 ? lines :
    Array.from({ length: lines.length / group }, (_, i) => lines.slice(i * group, (i + 1) * group).join(""));
  // eslint-disable-next-line no-control-regex -- Remove only the SGR escape sequences emitted by this workload.
  const expected = input.join("").replace(/\x1b\[\d+m/g, "").split("\n");
  const historyRows = { ghostty: 0, xterm: 0 };
  const samples: Record<keyof typeof engines, number[]> = { ghostty: [], xterm: [] };
  for (let trial = -2; trial < 9; trial++) {
    for (const name of trial % 2 ? order : [...order].reverse()) {
      const terminal = engines[name]();
      try {
        const elapsed: number[] = [];
        const size = group === 0 ? 1 : input.length;
        for (let start = 0; start < input.length; start += size) {
          const begin = performance.now();
          await new Promise<void>(done => {
            for (let j = start; j < start + size; j++) {
              // Container logs append CR to each incoming message.
              terminal.write(input[j] + "\r", j === start + size - 1 ? done : undefined);
            }
          });
          elapsed.push(performance.now() - begin);
        }
        const { screen, history, first } = terminal.state();
        assert.deepEqual(screen, expected.slice(-rows));
        assert.equal(first, expected.at(-rows - history));
        historyRows[name] = history;
        if (trial >= 0) samples[name].push(median(elapsed));
      } finally { terminal.dispose(); }
    }
  }
  const measurement = group ? `32768 lines, ${group} per write` : "one write into an idle queue";
  console.log(JSON.stringify({ measurement, styled: lines === styled, historyRows, runtime, ghosttyMs: median(samples.ghostty), xtermMs: median(samples.xterm), samples }));
}
