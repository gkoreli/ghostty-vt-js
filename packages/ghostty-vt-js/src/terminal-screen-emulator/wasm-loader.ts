/**
 * @module terminal-screen-emulator/wasm-loader
 *
 * The packaged engine for {@link createTerminalScreen} (`../wasm/packaged.ts`), and the way to supply it when the
 * package's own file is out of reach.
 *
 * @internal Only {@link preloadEmulatorWasm} is part of the public API.
 */

import { instantiatePackaged, type WasmEmulatorInstance } from "../wasm/compile.ts";
import { preloadPackaged, readPackaged } from "../wasm/packaged.ts";

export type { GhosttyExports } from "../wasm/abi.ts";
export type { WasmEmulatorInstance } from "../wasm/compile.ts";
export { resetWasmCache } from "../wasm/compile.ts";

/**
 * Supply the engine's bytes, so that nothing looks for the package's file. Call it once, before the first terminal.
 *
 * For a program compiled into one file, such as Bun's `--compile` executables: the package is not there at run time, so
 * the file is not either. Embed it with your own bundler and hand it over. It also serves `loadEngine()` without a
 * source.
 *
 * @param bytes - `ghostty-vt.wasm`, in a real `ArrayBuffer` rather than a `SharedArrayBuffer`.
 *
 * @example Bun standalone executable
 * ```ts
 * import wasmPath from "@gkoreli/ghostty-vt-js/wasm" with { type: "file" };
 * import { preloadEmulatorWasm } from "@gkoreli/ghostty-vt-js/terminal-screen-emulator";
 *
 * const bytes = new Uint8Array(await Bun.file(wasmPath).arrayBuffer());
 * preloadEmulatorWasm(bytes);
 * ```
 */
export function preloadEmulatorWasm(bytes: Uint8Array<ArrayBuffer>): void {
  preloadPackaged(bytes);
}

/** An instance of the packaged engine with memory of its own. The module is compiled once and shared. */
export async function instantiateEmulator(): Promise<WasmEmulatorInstance> {
  return instantiatePackaged(readPackaged);
}
