// bun scripts/bench-wheel.mjs > wheel.json
// Compare building the same byte batch with repeated native encodes and with reuse.
// Encoder setup and event dispatch are outside the timer in both cases.
import assert from "node:assert/strict";
import { arch, cpus, platform } from "node:os";
import { Ghostty } from "../packages/ghostty-vt-js/src/engine/ghostty.ts";
import { MouseAction, MouseButton } from "../packages/ghostty-vt-js/src/engine/vt/mouse.ts";
import { instantiateEmulator } from "../packages/ghostty-vt-js/src/terminal-screen-emulator/wasm-loader.ts";

const instance = await instantiateEmulator();
const ghostty = Ghostty.fromInstance(instance);
const term = ghostty.createTerminal({ cols: 160, rows: 48 });
const encoder = ghostty.createMouseEncoder();
const at = { x: 241, y: 200, mods: 0 };
const press = { ...at, action: MouseAction.PRESS, button: MouseButton.FIVE };
const results = [];
let checksum = 0;

function repeated(count) {
  const first = encoder.encode(press);
  if (count === 1) return first;
  const bytes = new Uint8Array(first.length * count);
  bytes.set(first);
  for (let i = 1; i < count; i++) bytes.set(encoder.encode(press), i * first.length);
  return bytes;
}

function measure(fn, iterations) {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    const bytes = fn();
    checksum += bytes.length + bytes[bytes.length - 1];
  }
  return (performance.now() - start) * 1000 / iterations;
}

const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
try {
  for (const [format, mode] of [["legacy", ""], ["SGR", ";1006"], ["SGR pixels", ";1016"]]) {
    term.write("\x1bc\x1b[?1000" + mode + "h");
    encoder.syncFromTerminal(term.handle);
    encoder.setSize({ cellWidth: 8, cellHeight: 16, screenWidth: 1280, screenHeight: 768 });
    encoder.setAnyButtonPressed(false);
    for (const steps of [1, 3, 12, 48]) {
      const baseline = () => repeated(steps);
      const reuse = () => encoder.encodeWheel(at, steps, 0);
      assert.deepEqual(reuse(), baseline());
      const iterations = Math.max(1000, Math.ceil(20000 / steps));
      measure(baseline, iterations);
      measure(reuse, iterations);
      const samples = { baseline: [], reuse: [] };
      for (let round = 0; round < 9; round++) {
        const order = round % 2 ? ["reuse", "baseline"] : ["baseline", "reuse"];
        for (const name of order) samples[name].push(measure(name === "reuse" ? reuse : baseline, iterations));
      }
      const before = median(samples.baseline), after = median(samples.reuse);
      results.push({ format, steps, iterations, bytes: reuse().length, before, after, speedup: before / after, samples });
    }
  }
} finally {
  encoder.dispose();
  term.dispose();
}
console.log(JSON.stringify({ bun: Bun.version, cpu: cpus()[0].model, arch: arch(), os: platform(),
  engine: ghostty.version, unit: "microseconds per event", checksum, results }, null, 2));
