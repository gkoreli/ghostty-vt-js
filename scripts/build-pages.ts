import { mkdir, rm, copyFile } from "node:fs/promises";
import { resolve } from "node:path";

const output = resolve("dist/pages");
const demo = "packages/ghostty-vt-js/demo";
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const pages = ["landing", "playground", "showcase"];
const build = await Bun.build({
  entrypoints: pages.map(page => `${demo}/${page}.ts`),
  outdir: output, target: "browser", minify: true,
  plugins: [{
    // Pages has no filesystem. Run the real session host with an independent browser WASM instance.
    name: "session-in-browser",
    setup(build) {
      build.onLoad({ filter: /terminal-screen-emulator\/wasm-loader\.ts$/ }, () => ({
        loader: "ts",
        contents: 'export { loadGhosttyWasm as instantiateEmulator } from "../browser-terminal/wasm-loader.ts";',
      }));
    },
  }],
});
if (!build.success) throw new AggregateError(build.logs, "Pages build failed");
for (const page of pages) {
  const html = await Bun.file(`${demo}/${page}.html`).text();
  await Bun.write(`${output}/${page === "landing" ? "index" : page}.html`, html.replace(`./${page}.ts`, `./${page}.js`));
}
await copyFile(`${demo}/landing.css`, `${output}/landing.css`);
await copyFile("packages/ghostty-vt-js/wasm/ghostty-vt.wasm", `${output}/ghostty-vt.wasm`);
for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) await copyFile(file, `${output}/${file}`);
await Bun.write(`${output}/.nojekyll`, "");
console.log(`Built GitHub Pages in ${output}`);
