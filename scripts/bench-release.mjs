// Run from the repository root after a frozen install. The second argument must be a new directory.
// node scripts/bench-release.mjs <unpacked-package> <results> [--tools <project>] [--no-browser]
// The browser suite also accepts --all-browsers and --fast-wasm <signed ReleaseFast file>.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { identity, published, vtControl } from "./benchmark-packages.mjs";

assert(!process.versions.bun, "Run the release driver with Node so its Node-only benchmarks use the intended runtime");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    tools: { type: "string" },
    "no-browser": { type: "boolean" },
    "all-browsers": { type: "boolean" },
    "fast-wasm": { type: "string" },
  },
});
assert.equal(positionals.length, 2, "Supply an unpacked package and a new results directory");
const pkg = resolve(positionals[0]);
const out = resolve(positionals[1]);
const workspace = resolve("packages/ghostty-vt-js");
assert(!existsSync(join(pkg, "src")), "Benchmark an extracted tarball");
const artifact = identity(pkg);
const prior = vtControl(pkg);
const started = new Date().toISOString();
const bun = execFileSync("bun", ["--version"], { encoding: "utf8" }).trim();
const pin = JSON.parse(readFileSync("package.json", "utf8")).packageManager;
assert.equal("bun@" + bun, pin);
mkdirSync(out);
const file = (name) => join(out, name);
const store = (name, data) => writeFileSync(file(name), JSON.stringify(data, null, 2) + "\n");
const run = (args, env = {}) => {
  console.error(new Date().toISOString(), args[1]);
  return execFileSync(args[0], args.slice(1), {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, VT_PACKAGE: pkg, ...env },
  });
};

// The parse harness uses the workspace dev dependency. Verify it is the same control as the agent reads.
const scratch = mkdtempSync(join(tmpdir(), "vt-headless-"));
try {
  const control = await published(scratch, "headless");
  const xterm = JSON.parse(readFileSync(join(control, "package.json"), "utf8"));
  const local = createRequire(join(workspace, "package.json")).resolve(xterm.name);
  assert(readFileSync(local).equals(readFileSync(join(control, xterm.main))));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

run(["bun", join(workspace, "scripts/bench-parse.ts")], { VT_RESULT_FILE: file("parse.json") });
store("agent.json", JSON.parse(run([process.execPath, "scripts/bench-agent.mjs", pkg])));
store("sdk.json", JSON.parse(run([process.execPath, "scripts/bench-sdk.mjs", pkg])));
if (prior.id === "vt117") store("replies.json", JSON.parse(run([process.execPath, "scripts/bench-replies.mjs", pkg])));
run(["bun", join(workspace, "scripts/bench-session.ts")], { VT_RESULT_FILE: file("session.json") });
store("bundles.json", JSON.parse(run(["bun", "scripts/bench-bundles.mjs", pkg])));
if (values.tools)
  store("consumers.json", JSON.parse(run([process.execPath, "scripts/bench-consumers.mjs", pkg, values.tools])));

if (!values["no-browser"]) {
  for (const name of ["cadence.jsonl", "trace.jsonl", "same-engine.jsonl"]) {
    const trace = name === "trace.jsonl";
    const data = run(["bun", "scripts/bench-cadence.mjs", pkg], {
      CADENCE_BASE: prior.version,
      CADENCE_NATIVE: "0",
      CADENCE_DELIVERY: "default",
      CADENCE_FAST_WASM: "",
      CADENCE_PROBE_FIRST: "0",
      CADENCE_TRACE: trace ? "1" : "0",
      CADENCE_ROUNDS: trace ? "3" : "6",
      CADENCE_NEXT: name === "same-engine.jsonl" ? "1" : "0",
    });
    writeFileSync(file(name), data);
    run([process.execPath, "scripts/summarize-cadence.mjs", file(name), "--json"]);
  }
  for (const renderer of ["gpu", "canvas"])
    run([
      "bun",
      "scripts/bench-path.mjs",
      "--package",
      pkg,
      "--renderer",
      renderer,
      "--json",
      file("path-" + renderer + ".json"),
    ]);
  if (prior.id === "vt117") {
    const browsers = values["all-browsers"] ? ["--all-browsers"] : [];
    run(["bun", "scripts/bench-canvas-suite.mjs", pkg, file("canvas"), ...browsers], {
      VT_FAST_WASM: values["fast-wasm"] ? resolve(values["fast-wasm"]) : "",
    });
  }
}
assert.deepEqual(identity(pkg), artifact, "The candidate changed during measurement");
store("artifact.json", { started, finished: new Date().toISOString(), node: process.version, bun, artifact });
// The wide-screen follow-up has its own timestamps. Keep it after the main
// matrix so it does not change the order or warm-up of the recorded workloads.
if (prior.id === "vt117") store("screens.json", JSON.parse(run([process.execPath, "scripts/bench-screens.mjs", pkg])));
assert.deepEqual(identity(pkg), artifact);
console.log("Completed measurements in", out);
