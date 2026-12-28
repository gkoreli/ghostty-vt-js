// bun scripts/bench-peers.mjs <directory> [--only suite1,suite2] [--smoke] [--latest] [--candidate unpacked-package] [--include-offscreen]
// Pin all published packages by integrity. A local VT.js build has its own identity. Browser requests stay on loopback.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, firefox, webkit } from "playwright";
import { identity } from "./benchmark-packages.mjs";
import { browserAssets, prepare } from "./peers/assets.mjs";
import { assetsOf, engineFor, manifest, session, sessionSuites, suites } from "./peers/manifest.mjs";
import { schedule, seeds, studyArms } from "./peers/profiles.mjs";
import { fixturesFor, plan } from "./peers/pty.mjs";
import { directTrial, pathTrial } from "./peers/trial.mjs";
import { echoTrial } from "./peers/echo.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    only: { type: "string" },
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
const controls = manifest(candidate, { includeOffscreen });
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
  const file = join(out, suite + "-" + (cycle + 1) + ".jsonl");
  const design = schedule(seeds[cycle], studyArms(includeOffscreen));
  let browserVersion;
  for (const [index, order] of design.entries()) {
    const block = index + design.length * cycle;
    const ask = suite !== "capture";
    const groups = session(suite) ? plan(block, smoke, ask) : null;
    const fixtures = groups ? fixturesFor(groups, ask) : null;
    const browser = await engine.launch({ executablePath });
    try {
      if (!index) {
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

const root = mkdtempSync(join(tmpdir(), "stable-terminals-"));
try {
  const latest = values.latest ? await verifyStable() : null;
  await prepare(root, candidatePath, controls.packages);
  const builds = await browserAssets(root, candidate);
  const assets = assetsOf(builds);
  const file = join(out, "manifest.json");
  if (!existsSync(out)) mkdirSync(out);
  if (existsSync(file)) {
    const existing = JSON.parse(readFileSync(file));
    assert.deepEqual(
      existing,
      { controls, environment, assets, smoke, latest: existing.latest },
      "Cannot mix environments",
    );
  } else save(file, { controls, environment, assets, smoke, latest });
  for (const suite of selected) for (let i = 0; i < (smoke ? 1 : seeds.length); i++) await series(builds, suite, i);
  console.log("Completed", selected.join(", "), new Date().toISOString());
} finally {
  rmSync(root, { recursive: true, force: true });
}
