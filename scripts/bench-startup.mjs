// Run from the repository root with Bun or Node and Playwright Chromium. An existing
// Chrome executable can be selected with PLAYWRIGHT_CHROMIUM_EXECUTABLE.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { arch, cpus, platform } from "node:os";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { chromium } from "playwright";

const wasm = await readFile("packages/ghostty-vt-js/wasm/ghostty-vt.wasm");
const samplesMs = [];
const server = createServer((request, response) => {
  const module = request.url === "/ghostty-vt.wasm";
  response.writeHead(200, {
    "Content-Type": module ? "application/wasm" : "text/html",
    "Cache-Control": "no-store",
  });
  response.end(module ? wasm : "<!doctype html><title>WASM startup</title>");
});
let browser;
try {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const url = `http://127.0.0.1:${server.address().port}`;
  for (let i = 0; i < 9; i++) {
    const page = await browser.newPage();
    await page.goto(url);
    samplesMs.push(await page.evaluate(async () => {
      const start = performance.now();
      const module = await WebAssembly.compileStreaming(fetch("/ghostty-vt.wasm", { cache: "no-store" }));
      const compiled = performance.now();
      const instance = await WebAssembly.instantiate(module, {});
      const end = performance.now();
      if (!instance.exports.ghostty_version()) throw new Error("Missing Ghostty version");
      return { fetchAndCompile: compiled - start, instantiate: end - compiled };
    }));
    await page.close();
  }
  const median = key => samplesMs.map(sample => sample[key]).sort((a, b) => a - b)[Math.floor(samplesMs.length / 2)];
  const record = {
    measuredAt: new Date().toISOString(),
    machine: { platform: `${platform()}/${arch()}`, cpu: cpus()[0]?.model.trim(), cores: cpus().length },
    browser: `Chromium ${browser.version()}`,
    ...(process.versions.bun ? { bun: process.versions.bun } : { node: process.version }),
    wasmSha256: createHash("sha256").update(wasm).digest("hex"),
    method: "One browser, fresh page and context per run, uncompressed loopback HTTP, no-store, compileStreaming",
    bytes: {
      raw: wasm.length,
      gzip9: gzipSync(wasm, { level: 9 }).length,
      brotli11: brotliCompressSync(wasm, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
    },
    medianMs: { fetchAndCompile: median("fetchAndCompile"), instantiate: median("instantiate") },
    samplesMs,
  };
  console.log(record);
  await writeFile("docs/benchmarks/startup.json", `${JSON.stringify(record, null, 2)}\n`);
} finally {
  await browser?.close();
  server.close();
}
