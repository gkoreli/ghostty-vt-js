import { mkdir, rename, rm, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { BenchmarkData } from "../packages/ghostty-vt-js/demo/benchmarks.ts";
import { verifiedReport } from "./peers/summarize.mjs";

const output = resolve("dist/pages");
const demo = "packages/ghostty-vt-js/demo";
// Ship only the projection derived from the verified archive.
const benchmarkData: BenchmarkData = verifiedReport().publicData;
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const pages = ["landing", "playground", "showcase", "benchmarks"];
// The landing page also loads showcase.html in an iframe. HTML entries let Bun preload shared modules in both.
const build = await Bun.build({
  entrypoints: pages.map((page) => `${demo}/${page}.html`),
  outdir: output,
  target: "browser",
  splitting: true,
  naming: { asset: "[name].[ext]" },
  minify: true,
});
if (!build.success) throw new AggregateError(build.logs, "Pages build failed");
await rename(`${output}/landing.html`, `${output}/index.html`);
await Bun.write(`${output}/benchmarks.json`, JSON.stringify(benchmarkData));
await copyFile("packages/ghostty-vt-js/wasm/ghostty-vt.wasm", `${output}/ghostty-vt.wasm`);
for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) await copyFile(file, `${output}/${file}`);
await Bun.write(`${output}/.nojekyll`, "");
console.log(`Built GitHub Pages in ${output}`);
