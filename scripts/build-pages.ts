import { mkdir, rename, rm, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { BenchmarkData } from "../packages/ghostty-vt-js/demo/benchmarks.ts";

const output = resolve("dist/pages");
const demo = "packages/ghostty-vt-js/demo";
// The publication check rebuilds this projection from every raw observation.
// Page builds and local previews only need the chart values.
const benchmarkData: BenchmarkData = await Bun.file("docs/benchmarks/1.19.0/charts.json").json();
const previous: BenchmarkData = await Bun.file("docs/benchmarks/terminals/charts.json").json();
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
// A visit loads only the selected study. Raw recordings stay out of the site.
await Bun.write(`${output}/benchmarks-2026-12-27.json`, JSON.stringify(previous));
await mkdir(`${output}/webgl2-panes`, { recursive: true });
for (const asset of ["index.html", "style.css", "paired.svg", "offscreen.svg"])
  await copyFile(`docs/benchmarks/webgl2-panes/${asset}`, `${output}/webgl2-panes/${asset}`);
await copyFile("packages/ghostty-vt-js/wasm/ghostty-vt.wasm", `${output}/ghostty-vt.wasm`);
for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) await copyFile(file, `${output}/${file}`);
await Bun.write(`${output}/.nojekyll`, "");
console.log(`Built GitHub Pages in ${output}`);
