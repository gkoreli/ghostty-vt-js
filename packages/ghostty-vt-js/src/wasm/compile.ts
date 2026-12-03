/**
 * @module wasm/compile
 *
 * Compiling and instantiating libghostty-vt's release module. Loading the bytes is the one step that differs between
 * environments (a file in Node and Bun, a fetch in a browser), so callers bring them.
 *
 * Instantiation checks the module before anything uses it (ADR-029): its major version is the one `abi.ts` was
 * generated for, and every function `abi.ts` declares is exported with the parameter count it declares. A module that
 * fails either check is refused with the reason, instead of failing later inside a call.
 *
 * @internal This module is not part of the public API.
 */

import { FUNCTION_ARITY, LIBRARY_VERSION, type GhosttyExports } from "./abi.js";

/** An instantiated module: its exports, checked against the generated ABI. */
export interface WasmEmulatorInstance {
  exports: GhosttyExports;
  /** `ghostty_version()`, such as "1.0.2". */
  version: string;
}

/** The compiled module, kept per realm: compiling costs tens of milliseconds, instantiating one more costs about one. */
let compiledModule: WebAssembly.Module | null = null;

/**
 * Compile the module from its bytes, once per realm. `BufferSource` accepts both an `ArrayBuffer` (a browser's
 * `response.arrayBuffer()`) and a `Uint8Array<ArrayBuffer>` (Node's `readFile`).
 */
export async function compileFromBytes(bytes: BufferSource): Promise<WebAssembly.Module> {
  if (compiledModule) return compiledModule;
  compiledModule = await WebAssembly.compile(bytes);
  return compiledModule;
}

/** Read a NUL-terminated string the module returned. */
function readCString(memory: WebAssembly.Memory, pointer: number): string {
  const bytes = new Uint8Array(memory.buffer);
  let end = pointer;
  while (bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(pointer, end));
}

/**
 * Check a module's exports against the generated ABI, and return them typed. The release module imports nothing.
 *
 * @throws {Error} If the module's major version differs from the one the bindings were generated for, or a declared
 *   function is missing or takes a different number of parameters.
 */
export function checkedExports(instance: WebAssembly.Instance): WasmEmulatorInstance {
  const raw = instance.exports as Record<string, unknown>;
  const problems: string[] = [];
  for (const [name, arity] of Object.entries(FUNCTION_ARITY)) {
    const fn = raw[name];
    if (typeof fn !== "function") problems.push(`${name} is missing`);
    else if (fn.length !== arity) problems.push(`${name} takes ${fn.length} parameters, not ${arity}`);
  }
  if (!(raw.memory instanceof WebAssembly.Memory)) problems.push("memory is not exported");
  if (!(raw.__indirect_function_table instanceof WebAssembly.Table)) problems.push("__indirect_function_table is not exported");
  if (problems.length > 0) {
    throw new Error(`This is not the libghostty-vt ${LIBRARY_VERSION} module the bindings were generated for: ${problems.join("; ")}.`);
  }
  const exports = raw as unknown as GhosttyExports;
  const version = readCString(exports.memory, exports.ghostty_version());
  if (version.split(".")[0] !== LIBRARY_VERSION.split(".")[0]) {
    throw new Error(`libghostty-vt ${version} is loaded; the bindings were generated for ${LIBRARY_VERSION}, another major version.`);
  }
  return { exports, version };
}

/**
 * Instantiate a compiled module into an independent instance with its own linear memory, checked against the ABI.
 */
export async function instantiateModule(module: WebAssembly.Module): Promise<WasmEmulatorInstance> {
  return checkedExports(await WebAssembly.instantiate(module, {}));
}

/** Forget the compiled module, so the next use compiles again (tests that swap the file use it). */
export function resetWasmCache(): void {
  compiledModule = null;
}
