// bun scripts/bench-observation.mjs
// Compare the same PTY writes on one engine. Construction, scrollback seeding and assertions are untimed.
import { strict as assert } from "node:assert";
import { loadEngine } from "../packages/ghostty-vt-js/src/headless/index.ts";
import { TerminalSessionHost } from "../packages/ghostty-vt-js/src/server/index.ts";

const engine = await loadEngine();
const grid = { cols: 120, rows: 32 };
const command = "\x1b]133;A\x07$ \x1b]133;B\x07test\r\n\x1b]133;C\x07ok\r\n\x1b]133;D;0\x07";
const iterations = 1000;
const elapsed = (count, step) => {
  const start = performance.now();
  for (let n = 0; n < count; n++) step(n);
  return (performance.now() - start) * 1000 / count;
};

function commands(mode) {
  const terminal = engine.createTerminal({ columns: grid.cols, rows: grid.rows, scrollback: 1000 });
  try {
    const history = mode === "off" ? undefined : terminal.trackCommands({
      sessionId: "bench", epoch: "1", capacity: 32, maxOutputLength: mode === "text" ? 4096 : 0,
    });
    const cost = elapsed(iterations, () => terminal.write(command));
    if (history) assert.equal(history.last().exitCode, 0);
    if (mode === "text") assert.deepEqual(history.last().output, { kind: "text", text: "ok", complete: true });
    assert.ok(terminal.format().includes("ok"));
    return cost;
  } finally { terminal.dispose(); }
}

async function session(viewers) {
  let delivered = 0;
  const host = await TerminalSessionHost.create({
    sessionId: "bench", engine, initialGeometry: grid, pty: { write() {}, resize() {}, kill() {} },
  });
  try {
    for (let i = 0; i < viewers; i++) {
      host.attach({ send(frame) { if (frame.kind === "output") delivered++; } }, grid, true, undefined, { viewer: String(i) });
    }
    const cost = elapsed(iterations, () => host.ingest("build ok\r\n"));
    assert.equal(delivered, iterations * viewers);
    return cost;
  } finally { host.dispose(); }
}

function resize() {
  const terminal = engine.createTerminal({ columns: grid.cols, rows: grid.rows, scrollback: 10000 });
  try {
    terminal.write("build ok\r\n".repeat(5000));
    const cost = elapsed(20, n => terminal.resize(n % 2 ? 120 : 100, grid.rows));
    assert.ok(terminal.format().includes("build ok"));
    return cost;
  } finally { terminal.dispose(); }
}

const cases = {
  command: () => commands("off"), metadata: () => commands("metadata"), text: () => commands("text"),
  noViewer: () => session(0), twoViewers: () => session(2), resize,
};
const trials = {};
for (let trial = 0; trial <= 5; trial++) {
  const names = Object.keys(cases);
  for (const name of trial % 2 ? names.reverse() : names) {
    const cost = await cases[name]();
    if (trial) (trials[name] ??= []).push(Number(cost.toFixed(2)));
  }
}
const median = Object.fromEntries(Object.entries(trials).map(([name, costs]) => [name, [...costs].sort((a, b) => a - b)[2]]));
console.log(JSON.stringify({ bun: Bun.version, platform: process.platform, arch: process.arch, grid, iterations,
  unit: "microseconds per operation", median, trials }, null, 2));
