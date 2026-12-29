// Static sizes only. Pass a built package directory to inspect an unpacked tarball.
// --wterm-ghostty also downloads three integrity-pinned npm archives. No install scripts run.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { sizes } from "./bench-bundles.mjs";
import { hash } from "./benchmark-canvas.mjs";
import { identity, packagePin, published } from "./benchmark-packages.mjs";
import { buildProfiles } from "./peers/assets.mjs";
import { profiles } from "./peers/profiles.mjs";
import { names } from "./peers/pane-setups.mjs";
import { table } from "./peers/release-sessions.mjs";
import { downloadTables } from "./peers/summarize.mjs";

const archive = JSON.parse(readFileSync("docs/benchmarks/1.19.0/manifest.json", "utf8"));
const asset = (bytes) => ({ ...sizes(bytes), sha256: hash(bytes) });

// The engine validates the entire binary first. Count the encoded section headers too.
// https://webassembly.github.io/spec/core/binary/modules.html#sections
export function sections(bytes) {
  const module = new WebAssembly.Module(bytes);
  const totals = { code: 0, data: 0, exports: 0, custom: 0, other: 8 };
  const section = { 0: "custom", 7: "exports", 10: "code", 11: "data" };
  let offset = 8;
  while (offset < bytes.length) {
    const start = offset;
    const id = bytes[offset++];
    let size = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[offset++];
      size += (byte & 127) * 2 ** shift;
      if (!(byte & 128)) break;
    }
    offset += size;
    totals[section[id] ?? "other"] += offset - start;
  }
  assert.equal(offset, bytes.length);
  return { sections: totals, exports: WebAssembly.Module.exports(module).length };
}

function link(dir, name, source) {
  const path = join(dir, "node_modules", name);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(source, path, "dir");
}

async function build(dir, app, { splitting = false, name = "terminal.js", files = {} } = {}) {
  const entry = join(dir, name);
  const result = await Bun.build({
    root: dir,
    entrypoints: [entry],
    target: "browser",
    minify: true,
    splitting,
    metafile: true,
    files: { [entry]: app, ...files },
  });
  if (!result.success) throw new AggregateError(result.logs);
  return result;
}

// Count all static dependencies of the entry, including shared chunks. A deferred chunk
// belongs to the opened terminal's cost even if it was absent during initialization.
async function splitApp(dir, name) {
  const app = `import {init} from "${name}/init";
    export const ready=init();
    export async function open(){await ready;const {Terminal}=await import("./terminal.js");return new Terminal()}`;
  const { metafile } = await build(dir, app, {
    splitting: true,
    name: "app.js",
    files: { [join(dir, "terminal.js")]: `export {Terminal} from "${name}"` },
  });
  const eager = new Set(["./app.js"]);
  for (const file of eager) {
    for (const dependency of metafile.outputs[file].imports) {
      if (dependency.kind !== "dynamic-import") eager.add(dependency.path);
    }
  }
  const bytes = { initial: 0, deferred: 0 };
  for (const [file, output] of Object.entries(metafile.outputs)) {
    bytes[eager.has(file) ? "initial" : "deferred"] += output.bytes;
  }
  return bytes;
}

async function wtermGhostty(dir) {
  const pin = packagePin("wtermGhostty");
  for (const id of ["wcore", "wterm", "wtermGhostty"]) {
    const path = await published(dir, id, pin.version);
    link(dir, packagePin(id, pin.version).name, path);
  }
  const { wterm } = await buildProfiles(dir, ["wterm"], sizes);
  assert.deepEqual(wterm.report, archive.assets.wterm, "wterm default must match the recorded study");
  const embedded = readFileSync(join(dir, "wcore/wasm/wterm.wasm"));
  const binary = readFileSync(join(dir, "wtermGhostty/wasm/ghostty-vt.wasm"));
  const source = 'export { WTerm } from "@wterm/dom";export { GhosttyCore } from "@wterm/ghostty";';
  const single = await build(dir, source);
  const split = await build(dir, source, { splitting: true });
  assert.equal(single.outputs.length, 1);
  assert.equal(split.outputs.length, 2);
  const bytes = async (file) => Buffer.from(await file.arrayBuffer());
  const inline = await bytes(single.outputs[0]);
  const entry = await bytes(split.outputs.find((file) => file.kind === "entry-point"));
  const deferred = await bytes(split.outputs.find((file) => file.kind === "chunk"));
  const builtin = embedded.toString("base64");
  assert(inline.includes(builtin) && deferred.includes(builtin) && !entry.includes(builtin));
  return {
    pin,
    builtin: { ...asset(embedded), ...sections(embedded) },
    ghostty: { ...asset(binary), ...sections(binary) },
    inline: asset(inline),
    // Bun includes path-derived chunk IDs. Raw split sizes survive a different checkout path.
    splitJS: { initial: entry.length, deferred: deferred.length },
  };
}

export async function inspect(pkg, includeWterm) {
  const dir = mkdtempSync(join(tmpdir(), "vt-download-"));
  try {
    const { name, javascript, wasm } = identity(pkg);
    link(dir, name, pkg);
    symlinkSync(pkg, join(dir, profiles.vt.pkg), "dir");
    // Reuse the exact renderer harness and compress the shared engine only once.
    const cache = new Map();
    const measure = (bytes) => {
      const key = hash(bytes);
      if (!cache.has(key)) cache.set(key, sizes(bytes));
      return cache.get(key);
    };
    const { vt, canvas } = await buildProfiles(dir, ["vt", "canvas"], measure);
    const engine = vt.files["ghostty-vt.wasm"];
    assert.equal(hash(engine), wasm.sha256);
    assert.deepEqual(vt.report.assets["ghostty-vt.wasm"], canvas.report.assets["ghostty-vt.wasm"]);
    const loader = await build(dir, `export { init } from "${name}/init";`);
    assert.equal(loader.outputs.length, 1);
    return {
      bun: Bun.version,
      javascript,
      engine: { ...vt.report.assets["ghostty-vt.wasm"], ...sections(engine) },
      browser: vt.report.assets["terminal.js"],
      canvas: canvas.report.assets["terminal.js"],
      init: asset(Buffer.from(await loader.outputs[0].arrayBuffer())),
      splitJS: await splitApp(dir, name),
      ...(includeWterm ? { wterm: await wtermGhostty(dir) } : {}),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const number = (value) => value.toLocaleString("en-US");

export function downloadRows(report) {
  const assets = { ...archive.assets };
  for (const [id, js] of [
    ["vt", report.browser],
    ["canvas", report.canvas],
  ]) {
    assets[id] = { assets: { "terminal.js": js, "ghostty-vt.wasm": report.engine } };
  }
  const { brotli, gzip, raw } = downloadTables(assets);
  return table(
    ["Renderer", "JS", "CSS", "Separate WASM", "Brotli total", "gzip total", "Raw total"],
    Object.entries(brotli).map(([id, d]) => [
      names[id],
      ...[d.js, d.css, d.wasm, d.total, gzip[id].total, raw[id].total].map(number),
    ]),
  );
}

export function engineRows({ engine, wterm }) {
  const modules = { "VT.js": engine, "wterm built-in": wterm.builtin, "wterm Ghostty": wterm.ghostty };
  return table(
    ["Engine", "Code", "Data", "Export section", "Other", "Custom", "Raw bytes", "Export count"],
    Object.entries(modules).map(([name, m]) => {
      const { code, data, exports, custom, other } = m.sections;
      assert.equal(code + data + exports + custom + other, m.raw);
      return [name, ...[code, data, exports, other, custom, m.raw, m.exports].map(number)];
    }),
  );
}

export function loadingRows({ init, splitJS, wterm }) {
  const { initial, deferred } = splitJS;
  return table(
    ["JavaScript", "Initial", "Deferred", "All emitted"],
    [
      ["VT.js init alone", number(init.raw), "0", number(init.raw)],
      ["VT.js init then Terminal", ...[initial, deferred, initial + deferred].map(number)],
      [
        "wterm with Ghostty",
        ...[wterm.splitJS.initial, wterm.splitJS.deferred, wterm.splitJS.initial + wterm.splitJS.deferred].map(number),
      ],
    ],
  );
}

const read = (ext) => readFileSync(`docs/benchmarks/browser-downloads.${ext}`, "utf8");

export function verifyDownloads() {
  const report = JSON.parse(read("json"));
  assert.equal(report.bun, archive.environment.bun);
  assert.deepEqual(report.wterm.pin, packagePin("wtermGhostty"));
  assert.equal(report.wterm.builtin.sha256, archive.assets.wterm.engine);
  for (const [field, value] of Object.entries(archive.assets.vt.assets["ghostty-vt.wasm"])) {
    assert.equal(report.engine[field], value);
  }
  const guide = read("md");
  const { brotli } = downloadTables(archive.assets);
  const js = report.browser.brotli;
  const engine = report.engine.brotli;
  const summary = [
    `With Brotli, VT.js WebGL2 needs **${number(js + engine)} bytes** for the first terminal.`,
    `JavaScript accounts for ${number(js)} bytes and the signed engine for ${number(engine)}.`,
    `The complete WebGL2 downloads are ${number(brotli.addon.total)} bytes for xterm.js and ${number(brotli.wgpu.total)} for wterm.`,
  ].join("\n");
  for (const path of ["README.md", "packages/ghostty-vt-js/README.md"]) {
    assert(readFileSync(path, "utf8").includes(summary), "Stale browser sizes in " + path);
  }
  const wasm = readFileSync("packages/ghostty-vt-js/wasm/ghostty-vt.wasm");
  if (hash(wasm) === report.engine.sha256) {
    assert.deepEqual(sections(wasm), { sections: report.engine.sections, exports: report.engine.exports });
  }
  for (const cells of [downloadRows(report), engineRows(report), loadingRows(report)]) {
    assert(guide.includes(cells), "Refresh the browser download tables from the recorded sizes");
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "wterm-ghostty": { type: "boolean" }, json: { type: "boolean" }, check: { type: "boolean" } },
  });
  assert(positionals.length <= 1, "Pass a single built VT.js package directory");
  const pkg = resolve(positionals[0] ?? "packages/ghostty-vt-js");
  const data = await inspect(pkg, values["wterm-ghostty"]);
  if (values.check) {
    const recorded = JSON.parse(read("json"));
    if (!data.wterm) delete recorded.wterm;
    assert.deepEqual(data, recorded, "The inspected package or build differs from the recorded assets");
  }
  if (values.json) console.log(JSON.stringify(data, null, 2));
  else {
    console.log(downloadRows(data));
    if (data.wterm) console.log(engineRows(data), "\n", loadingRows(data));
    console.log(data);
  }
}
