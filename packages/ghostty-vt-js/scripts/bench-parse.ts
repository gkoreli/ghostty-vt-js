/**
 * How fast terminal output is parsed, MB/s: ghostty-vt-js (libghostty-vt in WebAssembly) and @xterm/headless (xterm.js's
 * engine), on the same output, the same grid and the same chunks, each in a fresh process.
 *
 *   bun scripts/bench-parse.ts     rounds of both engines under Bun (JavaScriptCore) and, when `node` is on PATH, under
 *                                  Node (V8, running dist/: build first), alternating which engine goes first; prints the
 *                                  table and writes docs/benchmarks/parse.json
 *   bun|node scripts/bench-parse.ts --engine ghostty|xterm   one engine in this process (what a round runs)
 *
 * Both engines get the output in 64 KiB writes, as a PTY delivers it, into a 200x50 terminal with 10,000 lines of
 * scrollback. A run is timed from the first write until the engine has parsed the last byte (xterm.js: the last
 * write's callback). Per process: one warm-up, then the median of 7 runs. Before any speed is compared, both engines'
 * final screens must be the same text, cell by cell.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { arch, cpus, loadavg, platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const COLUMNS = 200;
const ROWS = 50;
const SCROLLBACK = 10_000;
const CHUNK = 64 * 1024;
const RUNS = 7;
const ROUNDS = 3;
const TARGET_BYTES = 8 * 1024 * 1024;
const SCRIPT = fileURLToPath(import.meta.url);
const PACKAGE = dirname(dirname(SCRIPT));
const UNDER_BUN = typeof Bun !== "undefined";
/** Bun runs the TypeScript sources; Node runs the build, which is the same code compiled. */
const SOURCES = UNDER_BUN ? "../src" : "../dist";

/** Four kinds of output, each about TARGET_BYTES, built the same way every time. */
function corpora(): Record<string, Uint8Array> {
  const words = "the quick brown fox jumps over a lazy dog while terminals render frames of output".split(" ");
  const encoder = new TextEncoder();
  const build = (line: (i: number) => string) => {
    const parts: string[] = [];
    let size = 0;
    for (let i = 0; size < TARGET_BYTES; i++) {
      const text = line(i);
      parts.push(text);
      size += text.length;
    }
    return encoder.encode(parts.join(""));
  };
  return {
    "Plain lines (a build log)": build((i) => `[${String(i).padStart(7, "0")}] compiling module ${words[i % words.length]} ... ok ${words.slice(0, 6).join(" ")}\r\n`),
    "SGR-heavy (a color per word)": build((i) => `${words.map((w, j) => `\x1b[38;5;${(i + j) % 256}m${j % 4 === 0 ? "\x1b[1m" : ""}${w}\x1b[0m`).join(" ")}\r\n`),
    "Unicode (CJK, emoji, combining marks)": build((i) => `${i} 漢字テキスト 你好世界 👩‍💻 ✅ é ñ ü → ∞ λ ${"日本語の端末".repeat(3)} 🚀\r\n`),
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
  /** The visible screen as text: each cell's first codepoint, a wide character's spacer left out, rows trimmed. */
  screen(): string[];
  dispose(): void;
}

async function engineTerminals(engine: string): Promise<{ version: string; create: () => EngineTerminal }> {
  if (engine === "ghostty") {
    const { compileFromBytes, instantiateModule } = await import(`${SOURCES}/wasm/compile.js`);
    const { Ghostty } = await import(`${SOURCES}/browser-terminal/ghostty.js`);
    const instance = await instantiateModule(await compileFromBytes(readFileSync(join(PACKAGE, "wasm/ghostty-vt.wasm"))));
    const ghostty = Ghostty.fromInstance({ exports: instance.exports });
    const own = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")).version;
    return {
      version: `@gkoreli/ghostty-vt-js ${own}, libghostty-vt ${instance.version}`,
      create: () => {
        const terminal = ghostty.createTerminal({ cols: COLUMNS, rows: ROWS, maxScrollback: SCROLLBACK });
        return {
          write: (data) => {
            for (let at = 0; at < data.length; at += CHUNK) terminal.write(data.subarray(at, at + CHUNK));
          },
          screen: () =>
            Array.from({ length: ROWS }, (_, y) =>
              ((terminal.getLine(y) ?? []) as { width: number; codepoint: number }[])
                .filter((cell) => cell.width !== 0)
                .map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : " "))
                .join("")
                .trimEnd(),
            ),
          dispose: () => terminal.free(),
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
            let text = "";
            for (let x = 0; x < COLUMNS; x++) {
              const cell = line?.getCell(x);
              if (!cell || cell.getWidth() === 0) continue;
              const chars = cell.getChars();
              text += chars ? String.fromCodePoint(chars.codePointAt(0)!) : " ";
            }
            return text.trimEnd();
          });
        },
        dispose: () => terminal.dispose(),
      };
    },
  };
}

interface EngineResult {
  version: string;
  /** Bytes over wall-clock time: what a user waits. A busy machine lowers it. */
  mbPerSecond: Record<string, number>;
  /** Bytes over this process's CPU time (user + system, JIT and GC threads included): what a busy machine does not lower. */
  cpuMBPerSecond: Record<string, number>;
  screens: Record<string, string[]>;
}

async function runEngine(engine: string): Promise<EngineResult> {
  const { version, create } = await engineTerminals(engine);
  const result: EngineResult = { version, mbPerSecond: {}, cpuMBPerSecond: {}, screens: {} };
  const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
  for (const [name, data] of Object.entries(corpora())) {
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
      if (run === RUNS) result.screens[name] = terminal.screen();
      terminal.dispose();
    }
    result.mbPerSecond[name] = data.length / 1e6 / (median(wall) / 1000);
    result.cpuMBPerSecond[name] = data.length / 1e6 / (median(cpu) / 1000);
  }
  return result;
}

const engineArgument = process.argv.indexOf("--engine");
if (engineArgument !== -1) {
  console.log(JSON.stringify({ ...(await runEngine(process.argv[engineArgument + 1])), runtime: UNDER_BUN ? `Bun ${Bun.version}` : `Node ${process.version}` }));
} else {
  const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
  const loadAtStart = loadavg()[0];
  const runtimes: [string, string][] = [["bun", process.execPath]];
  if (spawnSync("node", ["--version"]).status === 0) {
    if (!existsSync(join(PACKAGE, "dist/browser-terminal/ghostty.js"))) throw new Error("Node runs dist/: run `bun run build` first.");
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
        const child = spawnSync(command, [SCRIPT, "--engine", engine], { cwd: PACKAGE, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });
        if (child.status !== 0) throw new Error(`${engine} under ${command} exited ${child.status}`);
        rounds[engine].push(JSON.parse(child.stdout));
      }
    }
    const names = Object.keys(rounds.ghostty[0].mbPerSecond);
    for (const name of names) {
      const differing = rounds.ghostty[0].screens[name].filter((row, y) => row !== rounds.xterm[0].screens[name][y]).length;
      if (differing > 0) throw new Error(`${name}: the engines' final screens differ in ${differing} rows; speeds of different output are not compared.`);
    }
    engines = { ghostty: rounds.ghostty[0].version, xterm: rounds.xterm[0].version };
    results.push({
      runtime: rounds.ghostty[0].runtime,
      summary: names.map((name) => {
        const of = (engine: string, key: "mbPerSecond" | "cpuMBPerSecond") => rounds[engine].map((r) => r[key][name]);
        const stats = (values: number[]) => ({ median: median(values), range: [Math.min(...values), Math.max(...values)] });
        return { output: name, ghostty: { wall: stats(of("ghostty", "mbPerSecond")), cpu: stats(of("ghostty", "cpuMBPerSecond")) }, xterm: { wall: stats(of("xterm", "mbPerSecond")), cpu: stats(of("xterm", "cpuMBPerSecond")) } };
      }),
      rounds: Object.fromEntries(Object.entries(rounds).map(([engine, list]) => [engine, list.map((r) => ({ wall: r.mbPerSecond, cpu: r.cpuMBPerSecond }))])),
    });
  }
  const record = {
    measuredAt: new Date().toISOString(),
    machine: { platform: `${platform()}/${arch()}`, cpu: cpus()[0]?.model.trim(), cores: cpus().length, loadAverageAtStart: loadAtStart, loadAverageAtEnd: loadavg()[0] },
    engines,
    method: { grid: `${COLUMNS}x${ROWS}`, scrollback: SCROLLBACK, chunkBytes: CHUNK, corpusBytes: TARGET_BYTES, runsPerProcess: RUNS, warmUpRuns: 1, rounds: ROUNDS, order: "alternating, a fresh process per engine per round", correctness: "final screens equal, cell by cell, on every corpus" },
    results,
  };
  writeFileSync(join(PACKAGE, "../../docs/benchmarks/parse.json"), `${JSON.stringify(record, null, 2)}\n`);
  console.log(`${engines.ghostty} vs ${engines.xterm}; ${record.machine.platform}, ${record.machine.cpu}`);
  for (const result of results) {
    console.log(`\n${result.runtime} (MB/s over wall-clock time; over CPU time in brackets)\n| Output | ghostty-vt-js | xterm.js | |\n|---|---|---|---|`);
    for (const row of result.summary) {
      const cell = (side: (typeof row)["ghostty"]) => `${side.wall.median.toFixed(0)} (${side.cpu.median.toFixed(0)})`;
      console.log(`| ${row.output} | ${cell(row.ghostty)} | ${cell(row.xterm)} | ${(row.ghostty.wall.median / row.xterm.wall.median).toFixed(1)}× (${(row.ghostty.cpu.median / row.xterm.cpu.median).toFixed(1)}×) |`);
    }
  }
}
