// Serve exact package artifacts in Playwright. No page needs network access.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The optional ReleaseFast sibling of the signed 1.1.0 browser control.
// Never substitute it for either package's advertised default.
export const speedHash = "9f8d64ca39a1a74391dcf3bfff0eb4f6899c51a613b499581b5566ba64120acf";
export async function artifact(id, dir, expectedName, expectedVersion) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.equal(pkg.name, expectedName);
  if (expectedVersion) assert.equal(pkg.version, expectedVersion);
  const coder = pkg.name === "ghostty-web";
  const entry = pkg.exports[coder ? "." : "./canvas"].import;
  let js, shim;
  if (coder) {
    js = readFileSync(join(dir, entry));
    shim = readFileSync(join(dir, "dist/__vite-browser-external-2447137e.js"));
  } else {
    const build = await Bun.build({ entrypoints: [join(dir, entry)], target: "browser", minify: true });
    if (!build.success) throw new AggregateError(build.logs, "Browser build failed");
    assert.equal(build.outputs.length, 1);
    js = Buffer.from(await build.outputs[0].arrayBuffer());
  }
  const wasm = readFileSync(join(dir, pkg.exports[coder ? "./ghostty-vt.wasm" : "./wasm"]));
  const metadata = { id, package: pkg.name, version: pkg.version, js: hash(js), wasm: hash(wasm) };
  return { id, coder, js, shim, wasm, metadata };
}

const fixtures = readFileSync(new URL("./canvas-workloads.mjs", import.meta.url));
export async function canvasPage(browser, sets, isolated = false, deviceScaleFactor = 1) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: Math.max(720, 320 * sets.length) },
    deviceScaleFactor,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const files = new Map([["/fixtures.js", ["text/javascript", fixtures]]]);
  for (const set of sets) {
    files.set("/" + set.id + "/term.js", ["text/javascript", set.js]);
    files.set("/" + set.id + "/term.wasm", ["application/wasm", set.wasm]);
    if (set.shim) files.set("/" + set.id + "/__vite-browser-external-2447137e.js", ["text/javascript", set.shim]);
  }
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://cadence.test") return route.abort();
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        headers: isolated
          ? { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" }
          : {},
        body:
          "<!doctype html><style>body,.terminal{width:800px;margin:0}.terminal{height:320px}</style>" +
          sets.map(({ id }) => '<div class="terminal" id="' + id + '"></div>').join(""),
      });
    const file = files.get(url.pathname);
    if (!file) return route.abort();
    return route.fulfill({ contentType: file[0], body: file[1] });
  });
  await page.goto("https://cadence.test/");
  return { page, errors };
}
