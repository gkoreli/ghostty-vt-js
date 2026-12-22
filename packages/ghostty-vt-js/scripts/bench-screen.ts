// What reading a screen costs, `HeadlessTerminal.screen()`: again after nothing or little changed, after a scroll, and with
// history. Run in packages/ghostty-vt-js: bun scripts/bench-screen.ts [--json <file>] [<another checkout of it> ...]
// Packages take turns in one process, so a busy machine slows them alike.
import { resolve } from "node:path";
import { arch, cpus, loadavg, platform } from "node:os";
import { parseArgs } from "node:util";
import type { HeadlessTerminal } from "../src/headless/index.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: "string" }, seconds: { type: "string", default: "12" } } });
const COLUMNS = 160;
const ROWS = 48;

/** Lines of a log with a style on two words of five, always the same ones. */
function log(): () => string {
  const words = "error warn const return import function agent terminal screen the of and session 0x1f 12345 path/to/file.ts".split(" ");
  let state = 7;
  const random = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  return () => {
    let line = "";
    for (let width = 0; width < 130;) {
      const word = words[Math.floor(random() * words.length)]!;
      line += random() < 0.4 ? `\x1b[${random() < 0.5 ? 1 : 0};3${Math.floor(random() * 8)}m${word}\x1b[0m ` : `${word} `;
      width += word.length + 1;
    }
    return `${line}\r\n`;
  };
}

interface Task { readonly name: string; readonly batch: number; run(i: number): void }
interface Workload extends Task { readonly samples: number[] }

async function workloads(directory: string): Promise<Workload[]> {
  const { loadEngine } = await import(resolve(directory, "src/headless/index.ts")) as typeof import("../src/headless/index.ts");
  const engine = await loadEngine();
  const make = (lines: number) => {
    const terminal: HeadlessTerminal = engine.createTerminal({ columns: COLUMNS, rows: ROWS, scrollback: 20_000 });
    const line = log();
    for (let i = 0; i < lines; i++) terminal.write(line());
    return { terminal, line };
  };
  const still = make(ROWS).terminal;
  const typed = make(ROWS).terminal;
  const redrawn = make(ROWS).terminal;
  const scrolled = make(1_100);
  const history = make(1_100).terminal;
  const tasks: Task[] = [
    { name: "nothing changed", batch: 20, run: () => still.screen() },
    { name: "one character changed", batch: 20, run: (i) => { typed.write(`\x1b[10;5H${i % 10}`); typed.screen(); } },
    { name: "a six-row footer redrawn", batch: 20, run: (i) => {
      for (let row = 40; row < 46; row++) redrawn.write(`\x1b[${row};1H\x1b[2K\x1b[3${i % 8}mstep ${i}\x1b[0m of a redrawn footer, row ${row}`);
      redrawn.screen();
    } },
    { name: "scrolled by a line", batch: 20, run: () => { scrolled.terminal.write(scrolled.line()); scrolled.terminal.screen(); } },
    { name: "with 1,000 rows of history", batch: 1, run: () => history.screen({ scrollback: 1_000 }) },
  ];
  return tasks.map((task) => ({ ...task, samples: [] }));
}

const packages = ["src/..", ...positionals];
const all = await Promise.all(packages.map(workloads));
const until = performance.now() + Number(values.seconds) * 1_000;
for (let i = 0; performance.now() < until;) {
  for (const workload of all.flat()) {
    const start = performance.now();
    for (let k = 0; k < workload.batch; k++) workload.run(i++);
    workload.samples.push((performance.now() - start) / workload.batch);
  }
}

const results = packages.map((_, p) => ({
  package: p === 0 ? "this checkout" : `checkout given, ${p} of ${positionals.length}`,
  milliseconds: Object.fromEntries(all[p]!.map(({ name, samples }) => {
    // The first quarter is warm-up.
    const sorted = samples.slice(samples.length >> 2).sort((a, b) => a - b);
    const at = (part: number) => Number(sorted[Math.floor((sorted.length - 1) * part)]!.toFixed(4));
    return [name, { fastest: at(0), median: at(0.5), p95: at(0.95), samples: sorted.length }];
  })),
}));
console.log(JSON.stringify(results, null, 2));
if (values.json) {
  const machine = { platform: `${platform()}/${arch()}`, cpu: cpus()[0]?.model.trim(), load: loadavg() };
  await Bun.write(values.json, `${JSON.stringify({ measuredAt: new Date().toISOString(), machine, bun: Bun.version, grid: { columns: COLUMNS, rows: ROWS }, results }, null, 2)}\n`);
}
process.exit();
