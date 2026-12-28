import assert from "node:assert/strict";
import { hash } from "../benchmark-canvas.mjs";
import { packagePin } from "../benchmark-packages.mjs";
import { corpora, marker, packetSize, banner, report, update } from "./fixtures.mjs";
import { wtermRelease } from "./wterm.mjs";
import { grid, studyArms, visible } from "./profiles.mjs";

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

// When a single peer changes, use a new balanced block for its two renderer
// choices and both VT.js surfaces. Do not pool these blocks with an older study.
export function comparisonArms({ includeOffscreen, peer }) {
  if (peer === undefined) return studyArms(includeOffscreen);
  assert(includeOffscreen && (peer === "wterm" || peer === "xterm"), "Select wterm or xterm with --include-offscreen");
  return ["vt", "offscreen", peer, peer === "wterm" ? "wgpu" : "addon"];
}

export function manifest(candidate, { includeOffscreen = false, wtermVersion, peer } = {}) {
  comparisonArms({ includeOffscreen, peer });
  assert(!includeOffscreen || candidate, "--include-offscreen requires --candidate");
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
    ...(peer ? { peer } : {}),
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
