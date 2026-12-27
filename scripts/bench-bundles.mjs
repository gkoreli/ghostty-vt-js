// bun scripts/bench-bundles.mjs [unpacked candidate package directory]
// Count all bytes of minified browser ESM imports. Count a separate WASM once, never twice.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { published, vtControl } from "./benchmark-packages.mjs";

const scratch = mkdtempSync(join(tmpdir(), "vt-imports-"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sizes = (bytes) => ({
  raw: bytes.length,
  gzip: gzipSync(bytes, { level: 9 }).length,
  brotli: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
});

async function build(root, path, names, embedded, candidate = false) {
  const entry = join(root, "consumer.js");
  const result = await Bun.build({
    root,
    entrypoints: [entry],
    target: "browser",
    minify: true,
    metafile: true,
    files: { [entry]: `export { ${names} } from "${path}";` },
  });
  if (!result.success) throw new AggregateError(result.logs);
  assert.equal(result.outputs.length, 1);
  const js = Buffer.from(await result.outputs[0].arrayBuffer());
  if (embedded) {
    const match = /data:application\/wasm;base64,([A-Za-z0-9+/=]+)/.exec(js.toString());
    assert(match, "expected the default ghostty-web WASM data URL");
    assert.equal(digest(Buffer.from(match[1], "base64")), digest(embedded));
  }
  const included = Object.values(result.metafile.outputs).flatMap((output) =>
    Object.entries(output.inputs)
      .filter(([, input]) => input.bytesInOutput)
      .map(([file]) => file),
  );
  if (path.includes("/canvas/")) assert(!included.some((file) => file.includes("/gpu/")));
  if (path.includes("/headless/")) assert(!included.some((file) => file.includes("/browser-terminal/")));
  if (candidate && path.includes("/headless/"))
    assert(
      !included.some((file) => /\/(?:engine\/ghostty|vt\/(?:row-cells|render-state|history-row))\.js$/.test(file)),
    );
  if (!path.includes("/xterm/")) assert(!included.some((file) => file.includes("/xterm/adapter.")));
  if (["cellsOf", "textOf"].includes(names)) assert(!included.some((file) => /\b(wasm|engine)\//.test(file)));
  return { ...sizes(js), sha256: digest(js), engineCode: included.some((file) => /\b(wasm|engine)\//.test(file)) };
}

async function measure(root, candidate = false) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const { name, version } = pkg;
  const entry = async (path, names) => build(root, pkg.exports[path].import, names, undefined, candidate);
  if (name === "@xterm/xterm") {
    const terminal = await build(root, "./" + pkg.module, "Terminal");
    const css = await Bun.build({ entrypoints: [join(root, pkg.style)], target: "browser", minify: true });
    assert.equal(css.outputs.length, 1);
    return { name, version, terminal, css: sizes(Buffer.from(await css.outputs[0].arrayBuffer())) };
  }
  if (name === "ghostty-web") {
    const embedded = readFileSync(join(root, pkg.exports["./ghostty-vt.wasm"]));
    const terminal = await build(root, pkg.exports["."].import, "Terminal, init", embedded);
    return { name, version, terminal, embeddedWasm: { raw: embedded.length, sha256: digest(embedded) } };
  }
  assert.equal(name, "@gkoreli/ghostty-vt-js");
  const wasm = readFileSync(join(root, pkg.exports["./wasm"]));
  const signed = JSON.parse(readFileSync(join(root, "wasm/release.json"), "utf8"));
  assert.equal(digest(wasm), signed.sha256);
  return {
    name,
    version,
    terminal: await entry(".", "Terminal, init"),
    canvas: await entry("./canvas", "Terminal, init"),
    adapter: await entry("./xterm", "Terminal, FitAddon"),
    headless: await entry("./headless", "createHeadlessTerminal"),
    client: await entry("./client", "attachTerminal"),
    setGhosttyWasmUrl: await entry(".", "setGhosttyWasmUrl"),
    cellsOf: await entry("./headless", "cellsOf"),
    ...(candidate || version !== "1.16.0" ? { textOf: await entry("./headless", "textOf") } : {}),
    wasm: { version: signed.version, sha256: signed.sha256, ...sizes(wasm) },
  };
}

try {
  const results = [];
  const pkg = resolve(process.argv[2] ?? "packages/ghostty-vt-js");
  for (const id of [vtControl(pkg).id, "coder", "next", "xterm"])
    results.push(await measure(await published(scratch, id)));
  const candidate = await measure(pkg, true);
  assert.equal(candidate.setGhosttyWasmUrl.engineCode, false);
  assert.equal(results[2].embeddedWasm.sha256, candidate.wasm.sha256);
  results.push(candidate);
  console.log(JSON.stringify({ bun: Bun.version, gzipLevel: 9, brotliQuality: 11, results }, null, 2));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
