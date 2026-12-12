/**
 * node scripts/bench-write-bursts.ts <path to @xterm/xterm/lib/xterm.js>
 *
 * Run from packages/ghostty-vt-js under Node 24. Supply the browser build from the host app
 * so the VT package needs no xterm.js runtime dependency. Both queues drain asynchronously.
 * Measures through the final parse callback with no DOM, layout, paint or transport.
 */
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { Ghostty } from "../src/browser-terminal/ghostty.ts";
import { WriteBuffer } from "../src/browser-terminal/write-buffer.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";

if (!process.argv[2]) throw new Error("Supply the path to @xterm/xterm/lib/xterm.js");
const { Terminal } = createRequire(import.meta.url)(resolve(process.argv[2]));
const engine = Ghostty.fromInstance(await instantiateEmulator());
const cols = 120, rows = 32, scrollback = 1000;
const lines = Array.from({ length: 32768 }, (_, i) => {
  const id = String(i).padStart(6, "0");
  const status = i % 16 === 0 ? "WARN" : "INFO";
  return `${id} ${status} us-west api  GET /v1/items/${id}  200  request=${id}  elapsed=${1 + i % 37}ms\n`;
});

function ghostty() {
  const t = engine.createTerminal({ cols, rows, maxScrollback: scrollback });
  const queue = new WriteBuffer<string>(chunk => t.write(chunk));
  return {
    // Mirror the browser terminal's convertEol handling at enqueue time.
    write: (s: string, cb?: () => void) => queue.write(s.replace(/\n/g, "\r\n"), cb),
    screen() {
      t.beginFrame();
      try {
        return Array.from({ length: rows }, (_, i) =>
          t.getLine(i)!.map(c => String.fromCodePoint(c.codepoint || 32)).join("").trimEnd());
      } finally { t.endFrame(); }
    },
    dispose() { queue.dispose(); t.dispose(); },
  };
}

function xterm() {
  const t = new Terminal({ cols, rows, scrollback, allowProposedApi: true, convertEol: true, disableStdin: true });
  return {
    write: (s: string, cb?: () => void) => t.write(s, cb),
    screen: () => Array.from({ length: rows }, (_, i) =>
      t.buffer.active.getLine(t.buffer.active.length - rows + i).translateToString(true)),
    dispose() { t.dispose(); },
  };
}

const median = (times: number[]) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
const engines = { ghostty, xterm };
const order = ["ghostty", "xterm"] as const;
for (const group of [1, 64, 0]) {
  // Zero means one write to an empty queue, waiting for completion before the next.
  const input = group === 0 ? lines.slice(0, 231) : group === 1 ? lines :
    Array.from({ length: lines.length / group }, (_, i) => lines.slice(i * group, (i + 1) * group).join(""));
  const expected = input.join("").split("\n").slice(-rows);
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
        assert.deepEqual(terminal.screen(), expected);
        if (trial >= 0) samples[name].push(median(elapsed));
      } finally { terminal.dispose(); }
    }
  }
  const measurement = group ? `32768 lines, ${group} per write` : "one write into an idle queue";
  console.log(JSON.stringify({ measurement, runtime: process.version, ghosttyMs: median(samples.ghostty), xtermMs: median(samples.xterm), samples }));
}
