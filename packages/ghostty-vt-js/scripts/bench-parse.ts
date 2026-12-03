/**
 * How long terminal output takes to parse, in milliseconds (lower is better): ghostty-vt-js (libghostty-vt in
 * WebAssembly) and @xterm/headless (xterm.js's engine), on the same output, the same grid and the same chunks, each in a
 * fresh process.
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
  /** Each corpus's size in bytes. */
  bytes: Record<string, number>;
  /** Wall-clock milliseconds to parse a corpus: what a user waits. A busy machine raises it. */
  wallMs: Record<string, number>;
  /** This process's CPU milliseconds (user + system, JIT and GC threads included): what a busy machine does not raise. */
  cpuMs: Record<string, number>;
  screens: Record<string, string[]>;
}

const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

async function runEngine(engine: string): Promise<EngineResult> {
  const { version, create } = await engineTerminals(engine);
  const result: EngineResult = { version, bytes: {}, wallMs: {}, cpuMs: {}, screens: {} };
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
    result.bytes[name] = data.length;
    result.wallMs[name] = median(wall);
    result.cpuMs[name] = median(cpu);
  }
  return result;
}

const engineArgument = process.argv.indexOf("--engine");
if (engineArgument !== -1) {
  console.log(JSON.stringify({ ...(await runEngine(process.argv[engineArgument + 1])), runtime: UNDER_BUN ? `Bun ${Bun.version}` : `Node ${process.version}` }));
} else {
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
    const names = Object.keys(rounds.ghostty[0].wallMs);
    for (const name of names) {
      const differing = rounds.ghostty[0].screens[name].filter((row, y) => row !== rounds.xterm[0].screens[name][y]).length;
      if (differing > 0) throw new Error(`${name}: the engines' final screens differ in ${differing} rows; speeds of different output are not compared.`);
    }
    engines = { ghostty: rounds.ghostty[0].version, xterm: rounds.xterm[0].version };
    results.push({
      runtime: rounds.ghostty[0].runtime,
      summary: names.map((name) => {
        const bytes = rounds.ghostty[0].bytes[name];
        const side = (engine: string) => {
          const wall = rounds[engine].map((r) => r.wallMs[name]);
          const cpu = rounds[engine].map((r) => r.cpuMs[name]);
          return {
            wallMs: { median: median(wall), range: [Math.min(...wall), Math.max(...wall)] },
            cpuMs: { median: median(cpu), range: [Math.min(...cpu), Math.max(...cpu)] },
            mbPerSecond: bytes / 1e6 / (median(wall) / 1000),
          };
        };
        const ghostty = side("ghostty");
        const xterm = side("xterm");
        return {
          output: name,
          bytes,
          ghostty,
          xterm,
          fasterBy: { wall: xterm.wallMs.median / ghostty.wallMs.median, cpu: xterm.cpuMs.median / ghostty.cpuMs.median },
        };
      }),
      rounds: Object.fromEntries(Object.entries(rounds).map(([engine, list]) => [engine, list.map((r) => ({ wallMs: r.wallMs, cpuMs: r.cpuMs }))])),
    });
  }
  const record = {
    measuredAt: new Date().toISOString(),
    machine: { platform: `${platform()}/${arch()}`, cpu: cpus()[0]?.model.trim(), cores: cpus().length, loadAverageAtStart: loadAtStart, loadAverageAtEnd: loadavg()[0] },
    engines,
    method: { grid: `${COLUMNS}x${ROWS}`, scrollback: SCROLLBACK, chunkBytes: CHUNK, corpusBytes: TARGET_BYTES, runsPerProcess: RUNS, warmUpRuns: 1, rounds: ROUNDS, order: "alternating, a fresh process per engine per round", correctness: "final screens equal, cell by cell, on every corpus", times: "milliseconds, lower is better: the median of a process's runs, then the median and range over rounds" },
    results,
  };
  writeFileSync(join(PACKAGE, "../../docs/benchmarks/parse.json"), `${JSON.stringify(record, null, 2)}\n`);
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
