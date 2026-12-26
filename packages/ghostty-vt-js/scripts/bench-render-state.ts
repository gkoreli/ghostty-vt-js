/**
 * How long reading a full frame from libghostty-vt's render state takes, per cell: RenderState.updateInto into a
 * GpuFrame, every row read each time (the frame reports a resize, so nothing is skipped as clean). Parsing is not
 * measured: each screen is written once, before the frames are read.
 *
 *   bun scripts/bench-render-state.ts
 */
import { createHash } from "node:crypto";
import { arch, cpus, platform } from "node:os";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Ghostty } from "../src/engine/ghostty.ts";
import { GpuFrame } from "../src/browser-terminal/gpu/core/frame.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";

const COLUMNS = 200;
const ROWS = 50;
const FRAMES = 400;
const RUNS = 7;
const WARMUP = 50;

/** A frame that reads every row each time, as after a resize. */
class FullRedrawFrame extends GpuFrame {
  override ensureSize(cols: number, rows: number): boolean {
    super.ensureSize(cols, rows);
    return true;
  }
}

const words = "the quick brown fox jumps over a lazy dog while terminals render frames".split(" ");
const SCREENS: Record<string, () => string> = {
  "plain text": () => Array.from({ length: ROWS }, (_, y) => words.join(" ").repeat(4).slice(y % 7, y % 7 + COLUMNS)).join("\r\n"),
  "styled words (a style per word)": () =>
    Array.from({ length: ROWS }, (_, y) => {
      let line = "";
      // eslint-disable-next-line no-control-regex -- Measure visible columns without the SGR escape sequences.
      for (let i = 0; line.replace(/\x1b\[[0-9;]*m/g, "").length < COLUMNS - 12; i++) {
        line += `\x1b[38;5;${(y * 7 + i) % 256}m${i % 3 === 0 ? "\x1b[1m" : ""}${words[i % words.length]}\x1b[0m `;
      }
      return line;
    }).join("\r\n"),
  "agent UI (styled, wide, graphemes, background runs)": () =>
    Array.from({ length: ROWS }, (_, y) => {
      if (y % 10 === 0) return `\x1b[48;5;236m\x1b[38;5;250m ${"status bar ".repeat(17)}\x1b[0m`;
      if (y % 5 === 0) return `\x1b[1;36m▌\x1b[0m 漢字 テスト 👩‍💻 ✅ e\u0301 ${"\x1b[32m+ added line\x1b[0m ".repeat(9)}`;
      return `\x1b[90m${String(y).padStart(4)}\x1b[0m │ const value = \x1b[33m"${words[y % words.length]}"\x1b[0m; // ${words.join(" ").slice(0, 120)}`;
    }).join("\r\n"),
};

const wasm = readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"));
const instance = await instantiateModule(await compileFromBytes(wasm));
const samplesNsPerCell: Record<string, number[]> = {};
const ghostty = Ghostty.fromInstance({ exports: instance.exports });
console.log(`libghostty-vt ${instance.version}, ${COLUMNS}x${ROWS}, ${FRAMES} full frames per run, median of ${RUNS} runs`);

for (const [name, screen] of Object.entries(SCREENS)) {
  const terminal = ghostty.createTerminal({ cols: COLUMNS, rows: ROWS, maxScrollback: 0 });
  terminal.write(`\x1b[H\x1b[2J${screen()}`);
  const state = terminal.renderState;
  const frame = new FullRedrawFrame();
  for (let i = 0; i < WARMUP; i++) state.updateInto(terminal.handle, frame);
  const perCell: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const start = Bun.nanoseconds();
    for (let i = 0; i < FRAMES; i++) state.updateInto(terminal.handle, frame);
    perCell.push((Bun.nanoseconds() - start) / FRAMES / (COLUMNS * ROWS));
  }
  samplesNsPerCell[name] = [...perCell];
  perCell.sort((a, b) => a - b);
  const median = perCell[Math.floor(RUNS / 2)];
  console.log(`${name.padEnd(54)} ${median.toFixed(1).padStart(6)} ns/cell  ${((median * COLUMNS * ROWS) / 1e6).toFixed(2).padStart(6)} ms/frame`);
  terminal.dispose();
}

if (process.argv.includes("--save")) {
  const record = {
    measuredAt: new Date().toISOString(),
    machine: { platform: `${platform()}/${arch()}`, cpu: cpus()[0]?.model.trim(), cores: cpus().length },
    bun: Bun.version,
    engine: instance.version,
    wasmSha256: createHash("sha256").update(wasm).digest("hex"),
    method: { columns: COLUMNS, rows: ROWS, framesPerRun: FRAMES, runs: RUNS, warmupFrames: WARMUP },
    samplesNsPerCell,
  };
  writeFileSync(join(import.meta.dir, "../../../docs/benchmarks/render-state.json"), `${JSON.stringify(record, null, 2)}\n`);
}
