/**
 * The engine this package ships, `wasm/ghostty-vt.wasm`, read from where the package is: a file in Node, Bun and Deno,
 * a request where modules come over HTTP. Nothing here imports `node:*` statically, so the headless terminal loads
 * wherever WebAssembly does (ADR-033, tenet 5).
 *
 * A program that is bundled into one file leaves the package behind, and says itself where the engine is
 * (`loadEngine(source)`, {@link preloadPackaged}). No path here is one a bundler recognizes as an asset: some would
 * then copy the module to a place this code cannot name.
 *
 * @internal This module is not part of the public API.
 */

import { compilePackaged, compileResponse, resetWasmCache } from "./compile.ts";

/** Where the module can be from this file: from `src/wasm/` or `dist/wasm/`, then next to a bundle that brought it. */
const PATHS = ["../../wasm/ghostty-vt.wasm", "../wasm/ghostty-vt.wasm", "./ghostty-vt.wasm"];

let preloaded: BufferSource | undefined;

/** Use these bytes from now on, instead of reading the package's file. */
export function preloadPackaged(bytes: BufferSource): void {
  preloaded = bytes;
  resetWasmCache();
}

/** The compiled module. One read and one compilation serve every caller, also when they come at once. */
export function packagedModule(): Promise<WebAssembly.Module> {
  return compilePackaged(readPackaged);
}

export async function readPackaged(): Promise<WebAssembly.Module> {
  if (preloaded) return WebAssembly.compile(preloaded);
  // Some bundlers leave `import.meta.url` empty.
  const urls = import.meta.url ? PATHS.map((path) => new URL(path, import.meta.url)) : [];
  for (const url of urls) {
    const module = await readModule(url).catch((error: unknown) => {
      // Only a missing file sends us to the next place. One that is there and does not compile is the answer.
      if (error instanceof WebAssembly.CompileError) throw error;
      return undefined;
    });
    if (module) return module;
  }
  throw new Error([
    "ghostty-vt.wasm not found.",
    "",
    "Searched:",
    ...urls.map((url) => `  • ${url.protocol === "file:" ? decodeURIComponent(url.pathname) : url}`),
    "",
    "The package ships it as @gkoreli/ghostty-vt-js/wasm. In a bundle, load it yourself and pass it to loadEngine()",
    "or preloadEmulatorWasm(). In a checkout of the repository, fetch it with: mise run wasm:update",
  ].join("\n"));
}

/** Read and compile the module at `url`. */
export async function readModule(url: URL | string): Promise<WebAssembly.Module> {
  if (String(url).startsWith("file:")) {
    // A computed name: a bundler for the browser must not look for the module.
    const name = "node:fs/promises";
    const { readFile } = (await import(/* @vite-ignore */ /* webpackIgnore: true */ name)) as typeof import("node:fs/promises");
    return WebAssembly.compile(await readFile(new URL(url)));
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ghostty-vt.wasm from ${url}: ${response.status} ${response.statusText}`);
  return compileResponse(response, String(url));
}
