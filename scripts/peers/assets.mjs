import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { hash } from "../benchmark-canvas.mjs";
import { sizes } from "../bench-bundles.mjs";
import { identity, packagePin, published } from "../benchmark-packages.mjs";
import { profiles, visible } from "./profiles.mjs";

import { pins } from "./manifest.mjs";
import { wtermRelease } from "./wterm.mjs";
const read = (dir, name) => readFileSync(join(dir, name));
const json = (dir, name) => JSON.parse(read(dir, name));
export async function prepare(dir, candidatePath, packages = {}) {
  if (packages.wterm || packages.wcore) {
    const { wterm, wcore } = wtermRelease(packages.wterm?.version);
    assert.deepEqual(packages.wterm, wterm);
    assert.deepEqual(packages.wcore, wcore);
  }
  for (const id of pins) {
    const local = candidatePath && id === "vt118";
    const { name, version } = packagePin(id, packages[id]?.version);
    const pkg = local ? candidatePath : await published(dir, id, version);
    if (local) symlinkSync(pkg, join(dir, id), "dir");
    const manifest = json(pkg, "package.json");
    assert.equal(manifest.name, name);
    if (!local) assert.equal(manifest.version, version);
    const path = join(dir, "node_modules", name);
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(pkg, path, "dir");
  }
}

// The exact files whose compressed sizes we count also serve the page.
export async function browserAssets(dir, candidate) {
  const vt = identity(join(dir, "vt118"));
  assert.deepEqual(vt, candidate ?? json("docs/benchmarks/1.18.0", "artifact.json").artifact);
  assert.equal(
    json(join(dir, "wterm"), "package.json").dependencies["@wterm/core"],
    json(join(dir, "wcore"), "package.json").version,
  );
  const builds = await buildProfiles(dir, visible, sizes);
  if (candidate) builds.offscreen = builds.vt;
  return builds;
}

// Changing just the release version does not change the executable code.
// Check resolution through the real package exports too, because a manifest
// can redirect an import without changing a single file in dist.
export async function verifyCandidate(pkg, recorded) {
  const actual = identity(pkg);
  const original = recorded.controls.candidate;
  assert(original, "Expected a local build in the recording");
  assert.deepEqual(actual, { ...original, version: actual.version }, "Different VT.js files");
  const dir = mkdtempSync(join(tmpdir(), "terminal-assets-"));
  try {
    const path = join(dir, "node_modules", actual.name);
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(resolve(pkg), path, "dir");
    symlinkSync(resolve(pkg), join(dir, profiles.vt.pkg), "dir");
    // Comparing the bytes avoids recompressing the same WASM twice for a replay.
    const builds = await buildProfiles(dir, ["vt", "canvas"], (bytes) => ({ raw: bytes.length }));
    for (const [id, build] of Object.entries(builds)) {
      const saved = recorded.assets[id];
      const assets = Object.fromEntries(
        Object.entries(saved.assets).map(([file, { raw, sha256 }]) => [file, { raw, sha256 }]),
      );
      assert.deepEqual(build.report, { assets, engine: saved.engine }, "Different browser assets for " + id);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function buildProfiles(dir, ids, measure) {
  const builds = {};
  for (const id of ids) {
    if (id === "wgpu") {
      builds[id] = builds.wterm;
      continue;
    }
    const pkg = profiles[id].pkg;
    const path = join(dir, pkg);
    const m = json(path, "package.json");
    const entry = join(dir, "terminal.js");
    const spec = m.name + (id === "canvas" ? "/canvas" : "");
    const names = pkg === "wterm" ? "WTerm" : pkg === "xterm" ? "Terminal" : "Terminal, init";
    const extra = id === "addon" ? 'export { WebglAddon } from "@xterm/addon-webgl";' : "";
    const stylesheet = pkg === "wterm" ? "src/terminal.css" : m.style;
    const js = `export { ${names} } from "${spec}";${extra}`;
    const build = await Bun.build({
      root: dir,
      entrypoints: [entry],
      files: { [entry]: js },
      minify: true,
      target: "browser",
      metafile: true,
    });
    if (!build.success) throw new AggregateError(build.logs);
    assert.equal(build.outputs.length, 1);
    const files = { "terminal.js": Buffer.from(await build.outputs[0].arrayBuffer()) };
    if (stylesheet) {
      const css = await Bun.build({ entrypoints: [join(path, stylesheet)], target: "browser", minify: true });
      assert(css.success && css.outputs.length === 1);
      files["terminal.css"] = Buffer.from(await css.outputs[0].arrayBuffer());
    }
    if (pkg === "vt118") files["ghostty-vt.wasm"] = read(path, m.exports["./wasm"]);
    const embedded =
      pkg === "coder"
        ? read(path, "ghostty-vt.wasm")
        : pkg === "wterm"
          ? read(join(dir, "wcore"), "wasm/wterm.wasm")
          : null;
    if (embedded)
      assert(files["terminal.js"].includes(embedded.toString("base64")), "Embedded engine differs from package");
    const wasm = embedded ?? files["ghostty-vt.wasm"];
    const assets = Object.fromEntries(
      Object.entries(files).map(([file, bytes]) => [file, { ...measure(bytes), sha256: hash(bytes) }]),
    );
    builds[id] = { files, report: { assets, engine: wasm ? hash(wasm) : null } };
  }
  return builds;
}
