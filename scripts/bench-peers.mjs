// bun scripts/bench-peers.mjs <directory> [--only suite1,suite2] [--plan] [--smoke] [--latest] [--candidate unpacked-package] [--include-offscreen] [--peer xterm|wterm]
// Pin all published packages by integrity. A local VT.js build has its own identity. Browser requests stay on loopback.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, firefox, webkit } from "playwright";
import { identity } from "./benchmark-packages.mjs";
import { browserAssets, prepare, verifyCandidate } from "./peers/assets.mjs";
import { assetsOf, comparisonArms, engineFor, manifest, session, sessionSuites, suites } from "./peers/manifest.mjs";
import { schedule, seeds } from "./peers/profiles.mjs";
import { fixturesFor, plan } from "./peers/pty.mjs";
import { directTrial, pathTrial } from "./peers/trial.mjs";
import { cyclePath, planCycles, readStudy } from "./peers/verify.mjs";
import { echoTrial } from "./peers/echo.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    only: { type: "string" },
    plan: { type: "boolean" },
    peer: { type: "string" },
    smoke: { type: "boolean" },
    latest: { type: "boolean" },
    candidate: { type: "string" },
    "include-offscreen": { type: "boolean" },
  },
});
assert.equal(positionals.length, 1, "Provide an output directory");
assert.equal(Bun.version, "1.5.0", "Use the pinned Bun toolchain");
const out = resolve(positionals[0]);
const includeOffscreen = values["include-offscreen"] ?? false;
const selected = values.only?.split(",") ?? (includeOffscreen ? sessionSuites : suites);
const smoke = values.smoke ?? false;
assert(selected.every((s) => suites.includes(s)) && new Set(selected).size === selected.length);
assert(!includeOffscreen || selected.every(session), "--include-offscreen is only supported for PTY sessions");
const candidatePath = values.candidate && resolve(values.candidate);
const candidate = candidatePath ? identity(candidatePath) : undefined;
const peer = values.peer;
const controls = manifest(candidate, { includeOffscreen, peer });
const arms = comparisonArms(controls);
const environment = {
  cpu: cpus()[0].model,
  os: platform(),
  release: release(),
  arch: arch(),
  bun: Bun.version,
  playwright: JSON.parse(readFileSync("node_modules/playwright/package.json")).version,
};
const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });

async function verifyStable() {
  for (const { name, version, integrity } of Object.values(controls.packages)) {
    const r = await fetch("https://registry.npmjs.org/" + name.replace("/", "%2f") + "/latest");
    assert(r.ok);
    const current = await r.json();
    assert.equal(current.version, version, name + " latest changed. Review the benchmark controls.");
    assert.equal(current.dist.integrity, integrity);
  }
  return new Date().toISOString();
}

async function series(builds, suite, cycle) {
  const browserName = engineFor(suite);
  const engine = { chromium, firefox, webkit }[browserName];
  const executablePath = process.env["PLAYWRIGHT_" + browserName.toUpperCase() + "_EXECUTABLE"];
  const file = cyclePath(out, suite, cycle);
  const design = schedule(seeds[cycle], arms);
  let browserVersion;
  for (const [index, order] of design.entries()) {
    const block = index + design.length * cycle;
    const ask = suite !== "capture";
    const groups = session(suite) ? plan(block, smoke, ask) : null;
    const fixtures = groups ? fixturesFor(groups, ask) : null;
    const browser = await engine.launch({ executablePath });
    try {
      if (!index) {
        versions[browserName] ??= browser.version();
        assert.equal(browser.version(), versions[browserName], "Browser version differs from saved recordings");
        browserVersion = browser.version();
        writeFileSync(
          file,
          JSON.stringify({
            suite,
            cycle,
            seed: seeds[cycle],
            smoke,
            ...(includeOffscreen ? { includeOffscreen: true } : {}),
            browser: browserVersion,
            started: new Date().toISOString(),
          }) + "\n",
          { flag: "wx" },
        );
      }
      assert.equal(browser.version(), browserVersion);
      for (const arm of order) {
        const start = new Date().toISOString();
        console.log(start, suite, block, arm);
        const result =
          suite === "echo"
            ? await echoTrial(browser, builds, arm, block, smoke)
            : session(suite)
              ? await pathTrial(browser, builds, arm, groups, fixtures)
              : await directTrial(browser, builds, arm, block, smoke, suite === "alternate");
        appendFileSync(file, JSON.stringify({ block, start, ...result }) + "\n");
      }
    } finally {
      await browser.close();
    }
    if (smoke) break;
  }
}

const file = join(out, "manifest.json");
const recorded = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
const timed = candidate && recorded?.controls?.candidate;
const existing = recorded
  ? readStudy(out, { only: [], candidate: timed ?? candidate, smoke, includeOffscreen, peer }).info
  : null;
if (existing) {
  const requested = timed ? { ...controls, candidate: timed } : controls;
  assert.deepEqual(existing.controls, requested, "Different packages or workloads. Keep separate recordings.");
  if (timed) await verifyCandidate(candidatePath, existing);
}
const { pending, reused, versions } = planCycles(out, selected, existing ?? { smoke, controls });
assert(existing || !reused.length, "Missing manifest for saved cycles");
const pages = arms.length ** (smoke ? 1 : 2);
for (const { suite, cycle } of reused) console.log("Verified saved cycle", suite, cycle + 1);
for (const { suite, cycle } of pending) console.log("Missing cycle", suite, cycle + 1, pages, "visits");
console.log(reused.length * pages, "saved visits,", pending.length * pages, "new visits required");
if (timed && timed.version !== candidate.version)
  console.log(
    "Verified the same browser assets in",
    candidate.version,
    "and the recorded candidate, whose manifest said",
    timed.version,
  );
if (values.plan) process.exit(0);
const latest = values.latest ? await verifyStable() : null;
if (!pending.length) process.exit(0);
if (existing) {
  assert.deepEqual(existing.environment, environment, "Cannot mix environments");
  assert.deepEqual(
    existing.controls,
    controls,
    "Keep new observations in a separate directory when the package version changes",
  );
}

const root = mkdtempSync(join(tmpdir(), "stable-terminals-"));
try {
  await prepare(root, candidatePath, controls.packages);
  const builds = await browserAssets(root, candidate);
  const assets = assetsOf(builds);
  if (!existsSync(out)) mkdirSync(out);
  if (existing) {
    assert.deepEqual(
      existing,
      { controls, environment, assets, smoke, latest: existing.latest },
      "Cannot mix environments",
    );
  } else save(file, { controls, environment, assets, smoke, latest });
  for (const { suite, cycle } of pending) await series(builds, suite, cycle);
  console.log("Completed", selected.join(", "), new Date().toISOString());
} finally {
  rmSync(root, { recursive: true, force: true });
}
