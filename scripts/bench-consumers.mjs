// node scripts/bench-consumers.mjs <unpacked VT directory> <optional tools directory>
// Keep esbuild, Rollup and its Node resolver outside both SDKs. See docs/benchmarks/1.17.0.md.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { published, vtControl } from "./benchmark-packages.mjs";

const base = pathToFileURL(resolve(process.argv[3] ?? ".", "package.json"));
const tools = createRequire(base);
const esbuild = tools("esbuild");
const { VERSION: rollupVersion, rollup } = tools("rollup");
const { nodeResolve } = tools("@rollup/plugin-node-resolve");
const scratch = mkdtempSync(join(tmpdir(), "vt-consumers-"));

async function compile(input, builder) {
  if (builder === "esbuild") {
    const run = await esbuild.build({
      entryPoints: [input],
      platform: "browser",
      format: "esm",
      bundle: true,
      minify: true,
      legalComments: "none",
      write: false,
      metafile: true,
    });
    assert.equal(run.outputFiles.length, 1);
    assert.deepEqual(run.warnings, []);
    const inputs = Object.values(run.metafile.outputs)[0].inputs;
    return {
      code: run.outputFiles[0].contents,
      warnings: [],
      files: Object.keys(inputs).filter((key) => inputs[key].bytesInOutput),
    };
  }
  const warnings = [];
  const build = await rollup({
    input,
    plugins: [nodeResolve({ browser: true })],
    onwarn(warning) {
      // TypeScript's dynamic import helper probes top-level this in both packages.
      if (warning.code !== "THIS_IS_UNDEFINED" || !warning.id?.endsWith("/wasm/packaged.js")) throw warning;
      warnings.push(warning.code);
    },
  });
  try {
    const { output } = await build.generate({ format: "es" });
    assert.equal(output.length, 1);
    const { modules, code } = output[0];
    // Rollup does the bundling and tree shaking. Use the same minifier for the final ESM.
    const min = await esbuild.transform(code, { minify: true, format: "esm", legalComments: "none" });
    return {
      code: min.code,
      warnings,
      files: Object.keys(modules).filter((key) => modules[key].renderedLength),
    };
  } finally {
    await build.close();
  }
}

async function measure(dir, candidate) {
  const { name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.equal(name, "@gkoreli/ghostty-vt-js");
  const root = join(scratch, candidate ? "candidate" : "control");
  mkdirSync(join(root, "node_modules/@gkoreli"), { recursive: true });
  symlinkSync(dir, join(root, "node_modules", name), "dir");
  symlinkSync(join(dir, "wasm/ghostty-vt.wasm"), join(root, "ghostty-vt.wasm"));
  const input = join(root, "entry.mjs");
  const matrix = [
    ["browser", "", "Terminal, init"],
    ["canvas", "/canvas", "Terminal, init"],
    ["headless", "/headless", "createHeadlessTerminal"],
    ["client", "/client", "attachTerminal"],
    ["url", "", "setGhosttyWasmUrl"],
    ["cells", "/headless", "cellsOf"],
    ...(candidate || version !== "1.16.0" ? [["text", "/headless", "textOf"]] : []),
  ];
  const results = {};
  for (const [key, path, imports] of matrix) {
    writeFileSync(input, "export { " + imports + ' } from "' + name + path + '";');
    const sizes = {};
    for (const builder of ["esbuild", "rollup"]) {
      const { code, files, warnings } = await compile(input, builder);
      const bytes = Buffer.byteLength(code);
      const included = files.map((file) => file.replaceAll("\\", "/"));
      const has = (pattern) => included.some((file) => pattern.test(file));
      const engine = has(/\/dist\/(?:engine|wasm)\//);
      assert(bytes > 0 && has(/\/dist\//), builder + " failed to resolve " + key);
      assert(!has(/\/dist\/xterm\//));
      if (key === "canvas") assert(!has(/\/gpu\//));
      if (key === "headless") assert(!has(/\/browser-terminal\//));
      if (key === "headless" && candidate)
        assert(!has(/\/(?:engine\/ghostty|vt\/(?:history-row|row-cells|render-state))\.js$/));
      if (candidate && ["url", "cells", "text", "client"].includes(key))
        assert(!engine, builder + " included the engine in " + key);
      if (candidate && ["canvas", "browser"].includes(key)) assert(!has(/\/vt\/(?:screen-lines|replay)\.js$/));
      const file = join(root, key + "-" + builder + ".mjs");
      writeFileSync(file, code);
      const api = await import(pathToFileURL(file).href);
      assert.deepEqual(Object.keys(api).sort(), imports.split(", ").sort());
      if (key === "headless") {
        const terminal = await api.createHeadlessTerminal();
        try {
          terminal.write("ready 漢字");
          assert.equal(terminal.screen().lines[0].text, "ready 漢字");
        } finally {
          terminal.dispose();
        }
      }
      sizes[builder] = { bytes, engine, warnings };
    }
    results[key] = sizes;
  }
  return { version, results };
}

try {
  const pkg = resolve(process.argv[2] ?? "packages/ghostty-vt-js");
  const control = await measure(await published(scratch, vtControl(pkg).id), false);
  const candidate = await measure(pkg, true);
  const versions = {
    node: process.version,
    esbuild: esbuild.version,
    rollup: rollupVersion,
    nodeResolve: tools(findPackageJSON("@rollup/plugin-node-resolve", base)).version,
  };
  console.log(JSON.stringify({ versions, control, candidate }, null, 2));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
