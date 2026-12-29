import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEngine } from "../src/headless/index.ts";
import { instantiateModule } from "../src/wasm/compile.ts";

type Loader = typeof import("../src/init/index.ts") & {
  browser(): Promise<typeof import("../src/browser-terminal/index.ts")>;
  canvas(): Promise<typeof import("../src/canvas/index.ts")>;
};

test("a split application initializes once and keeps the renderer in the lazy import", async () => {
  // A single-entry tree shaking check misses code a bundler puts in an eager shared chunk.
  // Execute this consumer's own module graph so initialization in another test cannot satisfy it.
  const outdir = mkdtempSync(join(tmpdir(), "vt-init-"));
  try {
    const app = join(import.meta.dir, "../src/app.ts");
    const build = await Bun.build({
      root: dirname(app),
      entrypoints: [app],
      outdir,
      target: "browser",
      splitting: true,
      minify: true,
      metafile: true,
      files: {
        [app]: `
        export { init, isInitialized, setGhosttyWasmUrl } from "./init/index.ts";
        export const browser = () => import("./browser-terminal/index.ts");
        export const canvas = () => import("./canvas/index.ts");
      `,
      },
    });
    if (!build.success) throw new AggregateError(build.logs);
    const outputs = build.metafile!.outputs;
    const early = new Set(["./app.js"]);
    for (const path of early) {
      const out = outputs[path]!;
      for (const dependency of out.imports) {
        if (dependency.kind !== "dynamic-import") early.add(dependency.path);
      }
      for (const [file, content] of Object.entries(out.inputs)) {
        if (!content.bytesInOutput) continue;
        expect(file).not.toMatch(/\/(?:engine|headless)\/|\/browser-terminal\/(?:gpu\/|renderer\.ts|terminal\.ts)/);
        expect(file).not.toMatch(/\/wasm\/(?:abi\.ts|manifest\.ts|abi\/Ghostty)/);
      }
    }
    expect(early.size).toBeLessThan(Object.keys(outputs).length);
    const { init, isInitialized, setGhosttyWasmUrl, browser, canvas }: Loader = await import(
      pathToFileURL(join(outdir, "app.js")).href
    );
    // Any fallback fetch would fail. A structurally valid empty module must fail the ABI check.
    setGhosttyWasmUrl("data:application/wasm,");
    const wrong = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    expect(isInitialized()).toBe(false);
    const failed = init(wrong);
    expect(isInitialized()).toBe(false);
    expect(init()).toBe(failed);
    await expect(failed).rejects.toThrow(/ghostty_terminal_vt_write is missing/);
    expect(isInitialized()).toBe(false);

    const { module } = await loadEngine();
    expect(isInitialized()).toBe(false);
    const loading = init(module);
    expect(isInitialized()).toBe(false);
    expect(init()).toBe(loading);
    expect(init(module)).toBe(loading);
    await expect(init(wrong)).rejects.toThrow(/different engine/);
    await loading;
    expect(isInitialized()).toBe(true);
    const [full, fixed, other] = await Promise.all([browser(), canvas(), instantiateModule(module)]);
    expect(full.init).toBe(init);
    expect(fixed.init).toBe(init);
    expect(full.isInitialized).toBe(isInitialized);
    expect(fixed.isInitialized).toBe(isInitialized);
    expect(fixed.init()).toBe(loading);
    await expect(full.init(wrong)).rejects.toThrow(/different engine/);
    expect(isInitialized()).toBe(true);
    const engine = full.getGhostty();
    expect(full.getGhostty()).toBe(engine);
    expect(engine.exports.memory).not.toBe(other.exports.memory);
    expect(engine.exports.__indirect_function_table).not.toBe(other.exports.__indirect_function_table);
    for (const Terminal of [full.Terminal, fixed.Terminal]) {
      const term = new Terminal();
      try {
        expect(term.engineVersion).toBe(other.version);
      } finally {
        term.dispose();
      }
    }
    expect(isInitialized()).toBe(true);
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});
