import assert from "node:assert/strict";
import { hash } from "../benchmark-canvas.mjs";
import { packagePin } from "../benchmark-packages.mjs";
import { corpora, marker, packetSize, banner, report, update } from "./fixtures.mjs";
import { paneStudyWterm, stableStudyWterm, wtermRelease } from "./wterm.mjs";
import { grid, visible } from "./profiles.mjs";

const programs = { program: "chromium", "program-firefox": "firefox", "program-webkit": "webkit" };
export const browsers = Object.values(programs);
export const directSuites = [...browsers, "alternate"];
export const programSuites = Object.keys(programs);
export const suites = [...directSuites, ...programSuites, "capture", "echo"];
export const sessionSuites = [...programSuites, "capture"];
export const session = (suite) => sessionSuites.includes(suite);
export function engineFor(suite) {
  if (browsers.includes(suite)) return suite;
  return programs[suite] ?? "chromium";
}
export const viewport = { width: 1000, height: 760 };
export const pins = ["vt118", "xterm", "webgl", "coder", "wterm", "wcore", "headless"];

export function manifest(
  candidate,
  { includeOffscreen = false, wtermVersion = includeOffscreen ? paneStudyWterm : stableStudyWterm } = {},
) {
  assert(!includeOffscreen || candidate, "--include-offscreen requires --candidate");
  if (!includeOffscreen)
    assert.equal(wtermVersion, stableStudyWterm, "Unexpected wterm version in the stable comparison");
  const inputs = {};
  for (const [name, chunks] of Object.entries(corpora())) {
    const data = Buffer.concat(chunks);
    inputs[name] = { bytes: data.length, sha256: hash(data), chunks: chunks.map((c) => c.length) };
  }
  const packages = Object.fromEntries(pins.map((id) => [id, packagePin(id)]));
  const { wterm, wcore } = wtermRelease(wtermVersion);
  Object.assign(packages, { wterm, wcore });
  // Candidate runs have one VT.js build and no registry claim for it. Stable reports require
  // the original complete set of package pins and therefore reject these records.
  if (candidate) delete packages.vt118;
  return {
    schema: 1,
    packages,
    ...(candidate ? { candidate } : {}),
    ...(includeOffscreen ? { includeOffscreen: true } : {}),
    viewport,
    grid,
    scrollback: 1000,
    dpr: 1,
    packetSize,
    inputs,
    report,
    banner: hash(banner),
    updates: hash(Array.from({ length: 256 }, (_, i) => update(i) + update(i, 10)).join("")),
    markers: hash(Buffer.concat(Array.from({ length: 256 }, (_, i) => marker(i)))),
  };
}
export const assetsOf = (builds) => Object.fromEntries(visible.map((id) => [id, builds[id].report]));
