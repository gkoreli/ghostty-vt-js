// bun scripts/bench-canvas-suite.mjs <unpacked candidate> <new output directory> [--all-browsers]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { verifyCanvas } from "./check-canvas-paired.mjs";

const allBrowsers = process.argv[4] === "--all-browsers";
assert(process.argv.length === (allBrowsers ? 5 : 4), "Provide an unpacked VT package and a new output directory");
const pkg = resolve(process.argv[2]);
const output = resolve(process.argv[3]);
assert(existsSync(join(pkg, "dist")) && !existsSync(join(pkg, "src")), "Use the unpacked tarball");
mkdirSync(output);

// Serial runs keep the readback, instrumentation and scrollback controls
// separate. Each script verifies its published archives before opening Chrome.
function run(file, script, env = {}, args = []) {
  console.error("Measuring", file);
  const data = execFileSync(process.execPath, [join(import.meta.dirname, script), pkg, ...args], {
    env: { ...process.env, ...env },
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  writeFileSync(join(output, file), data, { flag: "wx" });
}
run("bitmaps.json", "check-canvas-pixels.mjs");
if (allBrowsers) {
  for (const engine of ["firefox", "webkit"])
    run("bitmaps-" + engine + ".json", "check-canvas-pixels.mjs", {}, [engine]);
}
for (const mode of ["draw", "pixel", "trace", "match"]) {
  run(mode + ".jsonl", "bench-canvas-paired.mjs", {
    CANVAS_MODE: mode === "match" ? "trace" : mode,
    CANVAS_MATCH: mode === "match" ? "1" : "0",
    CANVAS_ROUNDS: "6",
  });
}
const fast = process.env.VT_FAST_WASM;
for (const variant of ["cadence", "probe-first", "native", ...(fast ? ["fast"] : []), "callback", "parsed"]) {
  run(variant + ".jsonl", "bench-cadence.mjs", {
    CADENCE_BASE: "1.17.0",
    CADENCE_NEXT: "1",
    CADENCE_ROUNDS: "6",
    CADENCE_TRACE: "0",
    CADENCE_NATIVE: variant === "native" ? "1" : "0",
    CADENCE_DELIVERY: variant === "callback" || variant === "parsed" ? variant : "default",
    CADENCE_FAST_WASM: variant === "fast" ? fast : "",
    CADENCE_PROBE_FIRST: variant === "probe-first" ? "1" : "0",
  });
}
run("storage.jsonl", "bench-queue-storage.mjs");
run("cells.json", "check-canvas-cells.mjs");
run("bundles.json", "bench-bundles.mjs");
const report = await verifyCanvas(output, pkg);
console.log("Verified", report.pixels, "pixels and all four workloads in", output);
