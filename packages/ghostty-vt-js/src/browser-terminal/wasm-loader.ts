/**
 * @module browser-terminal/wasm-loader
 *
 * Browser fetch and streaming compilation of the signed module. The HTTP stack decodes any
 * Content-Encoding. Keep the compiled module for this URL and give each independent engine its own memory.
 */

import {
  compileResponse,
  ModuleCache,
  type WasmEmulatorInstance,
} from "../wasm/compile.ts";

// ─── Re-exports ───────────────────────────────────────────────────────────────

export type { GhosttyExports } from "../wasm/abi.ts";
export type { WasmEmulatorInstance } from "../wasm/compile.ts";

// ─── Browser loader ──────────────────────────────────────────────────────────

/**
 * Default URL where browser code expects to fetch `ghostty-vt.wasm`.
 *
 * Bundlers vary in how they resolve `new URL(..., import.meta.url)` for assets:
 * Bun's HTML/fullstack bundler currently emits a raw `file://` URL that the
 * browser can't fetch. To stay bundler-agnostic, we don't try to be clever —
 * we publish a single conventional path (`/ghostty-vt.wasm`) and ask consumers
 * to either:
 *  - Serve the WASM at that path (one-line `Bun.serve({ routes })` entry,
 *    or any static-file middleware).
 *  - Override the URL via `setGhosttyWasmUrl(...)` before calling `init()`
 *    if the WASM lives elsewhere (e.g. behind a CDN with a hashed filename).
 *
 * The WASM file itself ships in the package at `wasm/ghostty-vt.wasm`, so a
 * server can point its static route at:
 *   `node_modules/@gkoreli/ghostty-vt-js/wasm/ghostty-vt.wasm`
 */
let browser: ModuleCache | undefined;
let wasmUrlOverride: string | URL | null = null;
const DEFAULT_WASM_URL = "/ghostty-vt.wasm";

/**
 * Override the URL the browser loader will fetch the WASM from.
 *
 * Call once before `init()`. Pass `null` to revert to the default
 * `/ghostty-vt.wasm`.
 */
export function setGhosttyWasmUrl(url: string | URL | null): void {
  wasmUrlOverride = url;
}

/**
 * Fetch + compile + instantiate the Ghostty WASM in a browser context.
 *
 * Returns a fresh instance with its own linear memory; multiple calls produce
 * independent instances (the compiled module is cached, but instantiation is
 * not).
 *
 * @throws Error if the fetch fails or the bytes are not a valid WASM.
 */
export async function loadGhosttyWasm(): Promise<WasmEmulatorInstance> {
  const url = String(wasmUrlOverride ?? DEFAULT_WASM_URL);
  return (browser ??= new ModuleCache()).instantiate(url, () => fetchAndCompile(url));
}

async function fetchAndCompile(url: string): Promise<WebAssembly.Module> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ghostty-vt.wasm from ${url}: ${response.status} ${response.statusText}\n\n` +
        `Make sure the server serves the WASM at ${DEFAULT_WASM_URL}, or call setGhosttyWasmUrl() ` +
        `with a custom URL before init(). The WASM file ships at ` +
        `node_modules/@gkoreli/ghostty-vt-js/wasm/ghostty-vt.wasm.`,
    );
  }

  return compileResponse(response, url);
}
