/**
 * How long terminal output takes to parse, in milliseconds (lower is better): ghostty-vt-js (libghostty-vt in
 * WebAssembly) and @xterm/headless (xterm.js's engine), on the same output, the same grid and the same chunks, each in a
 * fresh process.
 *
 *   bun run build && bun scripts/bench-parse.ts     rounds of both engines under Bun (JavaScriptCore) and, when `node` is on PATH, under
 *                                  Node (V8; it runs the same TypeScript sources), alternating which engine goes first; prints the
 *                                  table and writes docs/benchmarks/parse-public.json. Set VT_PACKAGE to an unpacked tarball directory.
 *   bun scripts/bench-parse.ts --smoke   short correctness check, leaves the saved measurements alone
 *   bun|node scripts/bench-parse.ts --engine ghostty|xterm   one engine in this process (what a round runs)
 *
 * Both engines get the output in 64 KiB writes, as a PTY delivers it, into a 200x50 terminal with 10,000 lines of
 * scrollback. A run is timed from the first write until the engine has parsed the last byte (xterm.js: the last
 * write's callback). Per process: one warm-up, then the median of 7 runs. Before any speed is compared, both engines'
 * final screens on every run must have identical text in each column, including wide spacers.
 * This measures public write APIs including their scheduling. It does not compare styles, scrollback or rendering.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { arch, cpus, loadavg, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const COLUMNS = 200;
const ROWS = 50;
const SCROLLBACK = 10_000;
const CHUNK = 64 * 1024;
const SMOKE = process.argv.includes("--smoke");
const RUNS = SMOKE ? 1 : 7;
const ROUNDS = SMOKE ? 1 : 3;
const TARGET_BYTES = SMOKE ? 256 * 1024 : 8 * 1024 * 1024;
const SCRIPT = fileURLToPath(import.meta.url);
const PACKAGE = dirname(dirname(SCRIPT));
const VT = process.env.VT_PACKAGE ? resolve(process.env.VT_PACKAGE) : PACKAGE;
const UNDER_BUN = typeof Bun !== "undefined";

/** Four kinds of output, each TARGET_BYTES of UTF-8 rounded up to a whole line, built the same way every time. */
function corpora(): Record<string, Uint8Array> {
  const words = "the quick brown fox jumps over a lazy dog while terminals render frames of output".split(" ");
  const encoder = new TextEncoder();
  const build = (line: (i: number) => string) => {
    const parts: string[] = [];
    let size = 0;
    for (let i = 0; size < TARGET_BYTES; i++) {
      const text = line(i);
      parts.push(text);
      size += encoder.encode(text).length;
    }
    return encoder.encode(parts.join(""));
  };
  return {
    "Plain lines (a build log)": build((i) => `[${String(i).padStart(7, "0")}] compiling module ${words[i % words.length]} ... ok ${words.slice(0, 6).join(" ")}\r\n`),
    "SGR-heavy (a color per word)": build((i) => `${words.map((w, j) => `\x1b[38;5;${(i + j) % 256}m${j % 4 === 0 ? "\x1b[1m" : ""}${w}\x1b[0m`).join(" ")}\r\n`),
    // The default width tables differ on emoji. Use text both engines put in the same columns.
    "Unicode (CJK and combining marks)": build((i) => `${i} 漢字テキスト 你好世界 e\u0301 n\u0303 u\u0308 → ∞ λ ${"日本語の端末".repeat(3)}\r\n`),
    "Full-screen redraws (a TUI's frames)": build((i) => {
      let frame = "\x1b[?2026h\x1b[H";
      for (let y = 1; y <= ROWS; y++) {
        frame += `\x1b[${y};1H\x1b[48;5;${(i + y) % 256}m\x1b[38;5;${(y * 3) % 256}m ${String(y).padStart(2)} ${"█".repeat((i + y) % 60)}\x1b[0m\x1b[K`;
      }
      return `${frame}\x1b[?2026l`;
    }),
  };
}

interface EngineTerminal {
  write(data: Uint8Array): Promise<void> | void;
  /** Each row as JSON. A column holds its full grapheme, a space for a blank, or null for a wide spacer. */
  screen(): string[];
  dispose(): void;
}

async function engineTerminals(engine: string): Promise<{ version: string; create: () => EngineTerminal }> {
  if (engine === "ghostty") {
    // Use the same ESM, effect callbacks and parser continuation tracking as an application.
    const pkg = JSON.parse(readFileSync(join(VT, "package.json"), "utf8"));
    const { loadEngine, cellsOf } = await import(join(VT, pkg.exports["./headless"].import)) as typeof import("../src/headless/index.ts");
    const module = await loadEngine();
    return {
      version: `@gkoreli/ghostty-vt-js ${pkg.version}, libghostty-vt ${JSON.parse(readFileSync(join(VT, "wasm/release.json"), "utf8")).version}`,
      create: () => {
        const terminal = module.createTerminal({ columns: COLUMNS, rows: ROWS, scrollback: SCROLLBACK });
        return {
          write: (data) => {
            for (let at = 0; at < data.length; at += CHUNK) terminal.write(data.subarray(at, at + CHUNK));
          },
          screen: () => terminal.screen().lines.map(line => {
            const columns = new Array<string | null>(COLUMNS).fill(" ");
            for (const cell of cellsOf(line)) {
              columns[cell.x] = cell.text;
              if (cell.width === 2) columns[cell.x + 1] = null;
            }
            return JSON.stringify(columns);
          }),
          dispose: () => terminal.dispose(),
        };
      },
    };
  }
  const xterm = await import("@xterm/headless");
  const Terminal: typeof import("@xterm/headless").Terminal = xterm.Terminal ?? (xterm as unknown as { default: typeof xterm }).default.Terminal;
  // The package's own manifest, found from its entry point.
  let root = dirname(createRequire(join(PACKAGE, "package.json")).resolve("@xterm/headless"));
  while (!existsSync(join(root, "package.json")) || JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name !== "@xterm/headless") root = dirname(root);
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  return {
    version: `@xterm/headless ${version}`,
    create: () => {
      const terminal = new Terminal({ cols: COLUMNS, rows: ROWS, scrollback: SCROLLBACK, allowProposedApi: true });
      return {
        write: (data) =>
          new Promise<void>((resolve) => {
            for (let at = 0; at < data.length; at += CHUNK) terminal.write(data.subarray(at, at + CHUNK), at + CHUNK >= data.length ? resolve : undefined);
          }),
        screen: () => {
          const buffer = terminal.buffer.active;
          return Array.from({ length: ROWS }, (_, y) => {
            const line = buffer.getLine(buffer.viewportY + y);
            return JSON.stringify(Array.from({ length: COLUMNS }, (_, x) => {
              const cell = line?.getCell(x);
              if (!cell) throw new Error(`Missing xterm cell (${x}, ${y})`);
              return cell.getWidth() === 0 ? null : cell.getChars() || " ";
            }));
          });
        },
        dispose: () => terminal.dispose(),
      };
    },
  };
}

interface EngineResult {
  version: string;
  /** Each corpus's size in bytes. */
  bytes: Record<string, number>;
  /** Wall-clock milliseconds to parse a corpus: what a user waits. A busy machine raises it. */
  wallMs: Record<string, number>;
  wallSamplesMs: Record<string, number[]>;
  /** This process's CPU milliseconds including user and system time across JIT and GC threads. */
  cpuMs: Record<string, number>;
  inputs: Record<string, string>;
  screens: Record<string, string[]>;
}

const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

async function runEngine(engine: string): Promise<EngineResult> {
  const { version, create } = await engineTerminals(engine);
  const result: EngineResult = { version, bytes: {}, wallMs: {}, wallSamplesMs: {}, cpuMs: {}, inputs: {}, screens: {} };
  for (const [name, data] of Object.entries(corpora())) {
    result.inputs[name] = createHash("sha256").update(data).digest("hex");
    const wall: number[] = [];
    const cpu: number[] = [];
    for (let run = 0; run <= RUNS; run++) {
      const terminal = create();
      const cpuStart = process.cpuUsage();
      const start = performance.now();
      await terminal.write(data);
      const elapsed = performance.now() - start;
      const used = process.cpuUsage(cpuStart);
      if (run > 0) {
        wall.push(elapsed);
        cpu.push((used.user + used.system) / 1000);
      }
      const rows = terminal.screen();
      terminal.dispose();
      if (rows.length !== ROWS || rows.some(row => JSON.parse(row).length !== COLUMNS)) throw new Error(`${name}: incomplete screen`);
      if (run && rows.some((row, y) => result.screens[name][y] !== row)) throw new Error(`${name}: screen changed between runs`);
      result.screens[name] = rows;
    }
    result.bytes[name] = data.length;
    result.wallMs[name] = median(wall);
    result.wallSamplesMs[name] = wall;
    result.cpuMs[name] = median(cpu);
  }
  return result;
}

const engineArgument = process.argv.indexOf("--engine");
if (engineArgument !== -1) {
  console.log(JSON.stringify({ ...(await runEngine(process.argv[engineArgument + 1])), runtime: UNDER_BUN ? `Bun ${Bun.version}` : `Node ${process.version}` }));
} else {
  process.env.VT_PACKAGE = VT; // Keep a relative override stable across the child processes.
  const loadAtStart = loadavg()[0];
  const runtimes: [string, string][] = [["bun", process.execPath]];
  if (spawnSync("node", ["--version"]).status === 0) {
    runtimes.push(["node", "node"]);
  } else {
    console.log("node is not on PATH: measuring under Bun only.");
  }
  const results = [];
  let engines: Record<string, string> = {};
  for (const [, command] of runtimes) {
    const rounds: Record<string, (EngineResult & { runtime: string })[]> = { ghostty: [], xterm: [] };
    for (let round = 0; round < ROUNDS; round++) {
      for (const engine of round % 2 === 0 ? ["xterm", "ghostty"] : ["ghostty", "xterm"]) {
        const child = spawnSync(command, [SCRIPT, "--engine", engine, ...(SMOKE ? ["--smoke"] : [])], { cwd: PACKAGE, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });
        if (child.status !== 0) throw new Error(`${engine} under ${command} exited ${child.status}`);
        rounds[engine].push(JSON.parse(child.stdout));
      }
    }
    const names = Object.keys(rounds.ghostty[0].wallMs);
    for (const name of names) {
      const expected = rounds.ghostty[0];
      for (const run of [...rounds.ghostty, ...rounds.xterm]) {
        if (run.bytes[name] !== expected.bytes[name] || run.inputs[name] !== expected.inputs[name]) throw new Error(`${name}: input bytes differ`);
        const y = expected.screens[name].findIndex((row, y) => row !== run.screens[name][y]);
        if (y !== -1) throw new Error(`${name}: ${run.version} differs from the first Ghostty round at row ${y + 1}`);
      }
    }
    engines = { ghostty: rounds.ghostty[0].version, xterm: rounds.xterm[0].version };
    results.push({
      runtime: rounds.ghostty[0].runtime,
      summary: names.map((name) => {
        const bytes = rounds.ghostty[0].bytes[name];
        const side = (engine: string) => {
          const wall = rounds[engine].map((r) => r.wallMs[name]);
          const cpu = rounds[engine].map((r) => r.cpuMs[name]);
          const samples = rounds[engine].flatMap((r) => r.wallSamplesMs[name]).sort((a, b) => a - b);
          return {
            wallMs: { median: median(wall), p95: samples[Math.ceil(0.95 * samples.length) - 1], range: [Math.min(...wall), Math.max(...wall)] },
            cpuMs: { median: median(cpu), range: [Math.min(...cpu), Math.max(...cpu)] },
            mbPerSecond: bytes / 1e6 / (median(wall) / 1000),
          };
        };
        const ghostty = side("ghostty");
        const xterm = side("xterm");
        return {
          output: name,
          inputSha256: rounds.ghostty[0].inputs[name],
          screenSha256: createHash("sha256").update(JSON.stringify(rounds.ghostty[0].screens[name])).digest("hex"),
          bytes,
          ghostty,
          xterm,
          fasterBy: { wall: xterm.wallMs.median / ghostty.wallMs.median, cpu: xterm.cpuMs.median / ghostty.cpuMs.median },
        };
      }),
      rounds: Object.fromEntries(Object.entries(rounds).map(([engine, list]) => [engine, list.map((r) => ({ wallMs: r.wallMs, cpuMs: r.cpuMs, wallSamplesMs: r.wallSamplesMs }))])),
    });
  }
  const record = {
    measuredAt: new Date().toISOString(),
    machine: { platform: `${platform()}/${arch()}`, cpu: cpus()[0]?.model.trim(), cores: cpus().length, loadAverageAtStart: loadAtStart, loadAverageAtEnd: loadavg()[0] },
    engines,
    entry: "packed ESM /headless via loadEngine().createTerminal(), @xterm/headless via new Terminal()",
    wasmSha256: createHash("sha256").update(readFileSync(join(VT, "wasm/ghostty-vt.wasm"))).digest("hex"),
    method: {
      grid: `${COLUMNS}x${ROWS}`, scrollback: SCROLLBACK, chunkBytes: CHUNK, corpusBytes: TARGET_BYTES,
      runsPerProcess: RUNS, warmUpRuns: 1, rounds: ROUNDS,
      order: "alternating, a fresh process per engine per round",
      correctness: "identical input digests per process, visible grapheme text and spacer columns on every run",
      times: "write through completion in ms, median and range of round medians, wall p95 by nearest rank over all measured runs",
    },
    results,
  };
  if (SMOKE) {
    console.log(`Parser checks passed for ${results.map((result) => result.runtime).join(" and ")}.`);
    process.exit(0);
  }
  writeFileSync(join(PACKAGE, "../../docs/benchmarks/parse-public.json"), `${JSON.stringify(record, null, 2)}\n`);
  console.log(`${engines.ghostty} vs ${engines.xterm}; ${record.machine.platform}, ${record.machine.cpu}`);
  const range = (stats: { range: number[] }) => `${stats.range[0].toFixed(0)}–${stats.range[1].toFixed(0)}`;
  for (const result of results) {
    console.log(`\n${result.runtime}: milliseconds to parse, lower is better (median, range over rounds; CPU time in brackets)`);
    console.log("| Output | ghostty-vt-js | xterm.js | Faster by |\n|---|---|---|---|");
    for (const row of result.summary) {
      const cell = (side: (typeof row)["ghostty"]) => `${side.wallMs.median.toFixed(0)} (${range(side.wallMs)}) [${side.cpuMs.median.toFixed(0)}]`;
      console.log(`| ${row.output}, ${(row.bytes / 2 ** 20).toFixed(2)} MiB | ${cell(row.ghostty)} | ${cell(row.xterm)} | ${row.fasterBy.wall.toFixed(1)}× [${row.fasterBy.cpu.toFixed(1)}×] |`);
    }
  }
}
