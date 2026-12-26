/**
 *   bun scripts/bench-session.ts          write docs/benchmarks/session.json
 *   bun scripts/bench-session.ts --smoke  exercise the checks without saving timings
 *
 * One live host, a counting client and a second client attaching to a running session. Time string ingest
 * separately from attach through fresh terminal reconstruction, including UTF-8 JSON in memory. No socket,
 * PTY process, engine startup, rendering or correctness checks in the timers.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform } from "node:os";
import { join, resolve } from "node:path";

import type { Terminal } from "../src/engine/ghostty.ts";
import type { TerminalServerFrame } from "../src/protocol/index.ts";
import type { TerminalClient } from "../src/server/index.ts";

const pkg = resolve(process.env.VT_PACKAGE ?? join(import.meta.dir, ".."));
const load = (path: string) => import(join(pkg, process.env.VT_PACKAGE ? "dist/" + path + ".js" : "src/" + path + ".ts"));
const { Ghostty }: typeof import("../src/engine/ghostty.ts") = await load("engine/ghostty");
const { snapshotFromWire }: typeof import("../src/protocol/index.ts") = await load("protocol/index");
const { TerminalSessionHost }: typeof import("../src/server/index.ts") = await load("server/index");
const { compileFromBytes, instantiateModule }: typeof import("../src/wasm/compile.ts") = await load("wasm/compile");
const { GhosttyFormatterFormat }: typeof import("../src/wasm/abi.ts") = await load("wasm/abi");
const { formatTerminal }: typeof import("../src/wasm/formatter.ts") = await load("wasm/formatter");

const SMOKE = process.argv.includes("--smoke");
const WARMUP = SMOKE ? 1 : 3;
const RUNS = SMOKE ? 1 : 21;
const GRID = { cols: 200, rows: 50 };
const wasm = readFileSync(join(pkg, "wasm/ghostty-vt.wasm"));
const instance = await instantiateModule(await compileFromBytes(wasm));
const ghostty = Ghostty.fromInstance({ exports: instance.exports });
const host = await TerminalSessionHost.create({
  sessionId: "bench",
  pty: { write() {}, resize() {}, kill() {} },
  initialGeometry: GRID,
  mirrorScrollback: 0,
});
const proposal = { canDeferQueries: true, cellPixels: { width: 8, height: 16 } };
let outputs = 0;
host.attach({ send(frame) { if (frame.kind === "output") outputs++; } }, GRID, false, ghostty.version, proposal);

const chunks = Array.from({ length: 128 }, (_, block) =>
  Array.from({ length: 64 }, (_, i) =>
    `\x1b[38;5;${(block + i) % 256}m[${String(block * 64 + i).padStart(5, "0")}]\x1b[0m compiling 漢字 👩‍💻 e\u0301 ${"module/".repeat(10)} \x1b[1;32mok\x1b[0m\r\n`
  ).join(""),
);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const inputBytes = chunks.reduce((sum, chunk) => sum + encoder.encode(chunk).length, 0);
const original = ghostty.createTerminal({ ...GRID, maxScrollback: 0 });
for (const chunk of chunks) original.write(chunk);

type Mode = "snapshot" | "replay";
const modes: Mode[] = ["snapshot", "replay"];
const samples: Record<Mode | "ingest", number[]> = { ingest: [], snapshot: [], replay: [] };
const frameBytes = { snapshot: 0, replay: 0 };
const screen = (terminal: Terminal) => formatTerminal(ghostty.exports, terminal.handle, { format: GhosttyFormatterFormat.VT, trim: true, unwrap: false });

function attach(mode: Mode) {
  let json = "";
  const client: TerminalClient = { send(frame) { json = JSON.stringify(frame); } };
  const start = performance.now();
  host.attach(client, GRID, false, mode === "snapshot" ? ghostty.version : undefined, proposal);
  const wire = encoder.encode(json);
  const frame: TerminalServerFrame = JSON.parse(decoder.decode(wire));
  if (frame.kind !== "attached" || frame[mode] === undefined) throw new Error(`Expected ${mode} attach`);
  let terminal: Terminal;
  if (frame.snapshot !== undefined) {
    terminal = ghostty.restoreTerminal(snapshotFromWire(frame.snapshot)).terminal;
  } else {
    terminal = ghostty.createTerminal({ ...GRID, maxScrollback: 0 });
    terminal.write(frame.replay);
  }
  const ms = performance.now() - start;
  host.detach(client);
  return { terminal, ms, bytes: wire.length };
}

// Check both paths against one uninterrupted engine, including the next write at the restored cursor.
const before = screen(original);
original.write("next");
const after = screen(original);
for (let run = -WARMUP; run < RUNS; run++) {
  outputs = 0;
  const start = performance.now();
  for (const chunk of chunks) host.ingest(chunk);
  const ms = performance.now() - start;
  if (outputs !== chunks.length) throw new Error("Lost live output");
  if (run >= 0) samples.ingest.push(ms);
  for (const mode of run % 2 === 0 ? modes : modes.toReversed()) {
    const result = attach(mode);
    if (screen(result.terminal) !== before) throw new Error(`${mode} changed the styled screen`);
    result.terminal.write("next");
    if (screen(result.terminal) !== after) throw new Error(`${mode} misplaced the next write`);
    result.terminal.dispose();
    frameBytes[mode] = result.bytes;
    if (run >= 0) samples[mode].push(result.ms);
  }
}

// A cursor move that the attach interrupts.
host.ingest("next\x1b[12;");
original.write("\x1b[12;34Hcontinued");
const matchesAfterSplitCSI = { snapshot: false, replay: false };
for (const mode of modes) {
  const { terminal } = attach(mode);
  terminal.write("34Hcontinued");
  matchesAfterSplitCSI[mode] = screen(terminal) === screen(original);
  terminal.dispose();
}
original.dispose();
host.dispose();
for (const mode of modes) if (!matchesAfterSplitCSI[mode]) throw new Error(`${mode} lost the unfinished cursor move`);

function summarize(ms: number[]) {
  const sorted = ms.toSorted((a, b) => a - b);
  return { median: sorted[Math.floor(ms.length / 2)], p95: sorted[Math.ceil(ms.length * 0.95) - 1] };
}
if (SMOKE) {
  console.log("Session checks passed. Matches after split CSI:", matchesAfterSplitCSI);
} else {
  const record = {
    measuredAt: new Date().toISOString(),
    machine: { platform: `${platform()}/${arch()}`, cpu: cpus()[0]?.model.trim(), cores: cpus().length },
    bun: Bun.version,
    packageManifestVersion: JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).version,
    engine: ghostty.version,
    wasmSha256: createHash("sha256").update(wasm).digest("hex"),
    method: {
      grid: GRID, proposal, scrollback: 0, chunks: chunks.length, inputBytes, warmup: WARMUP, runs: RUNS,
      ingest: "strings into one host with one counting client",
      attach: "host attach through UTF-8 JSON and fresh terminal reconstruction, alternating order",
      checks: "styled screen before and after the next write, separate untimed split cursor move",
    },
    frameBytes,
    matchesAfterSplitCSI,
    wallMs: { ingest: summarize(samples.ingest), snapshot: summarize(samples.snapshot), replay: summarize(samples.replay) },
    samplesMs: samples,
  };
  writeFileSync(process.env.VT_RESULT_FILE ?? join(import.meta.dir, "../../../docs/benchmarks/session.json"), `${JSON.stringify(record, null, 2)}\n`);
  console.log(record);
}
