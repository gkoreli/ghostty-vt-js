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

import type { GhosttyExports } from "./abi.ts";
import { FUNCTIONS_BY_ARITY, LIBRARY_VERSION } from "./abi/functions.ts";
import { readCString } from "./c-string.ts";

/** An instantiated module: its exports, checked against the generated ABI. */
export interface WasmEmulatorInstance {
  exports: GhosttyExports;
  /** `ghostty_version()`, such as "1.0.2". */
  version: string;
}

/**
 * One compiled module per loader. Share work from the first byte read, even on a concurrent cold start.
 * Never share instances, linear memory or effect tables. An older rejection cannot evict a replacement.
 */
export class ModuleCache {
  private entry?: { key: string; pending: Promise<WebAssembly.Module> };

  compile(key: string, load: () => Promise<WebAssembly.Module>): Promise<WebAssembly.Module> {
    if (this.entry?.key === key) return this.entry.pending;
    const pending = load().catch(error => {
      if (this.entry?.pending === pending) this.reset();
      throw error;
    });
    this.entry = { key, pending };
    return pending;
  }

  async instantiate(key: string, load: () => Promise<WebAssembly.Module>): Promise<WasmEmulatorInstance> {
    const pending = this.compile(key, load);
    const module = await pending;
    try {
      return await instantiateModule(module);
    } catch (error) {
      // A well-formed module can still have the wrong ABI. Allow a corrected source at the same URL.
      if (this.entry?.pending === pending) this.reset();
      throw error;
    }
  }

  reset(): void {
    this.entry = undefined;
  }
}

/** Compile a browser response without forcing a second copy of a streaming body. */
export async function compileResponse(response: Response, url: string): Promise<WebAssembly.Module> {
  // Streaming requires exactly application/wasm (no parameters). A data URL is already buffered.
  // Choose before consuming the response. A bad binary must fail without a second fetch or a cloned body.
  if (response.headers.get("content-length") === "0") throw new Error(`ghostty-vt.wasm at ${url} is empty (0 bytes).`);
  if (typeof WebAssembly.compileStreaming === "function" && !url.startsWith("data:") &&
      response.headers.get("content-type")?.toLowerCase() === "application/wasm") {
    return WebAssembly.compileStreaming(response);
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error(`ghostty-vt.wasm at ${url} is empty (0 bytes).`);
  }

  return WebAssembly.compile(buffer);
}

// Keep the packaged loader out of consumers that only need the module identity.
const packaged = /* @__PURE__ */ new ModuleCache();

/** Compile the packaged bytes directly, e.g. in a benchmark. */
export function compileFromBytes(bytes: BufferSource): Promise<WebAssembly.Module> {
  return packaged.compile("package", () => WebAssembly.compile(bytes));
}

/** The packaged module, loaded only on a cache miss. */
export function compilePackaged(load: () => Promise<WebAssembly.Module>): Promise<WebAssembly.Module> {
  return packaged.compile("package", load);
}

/** An instance of the packaged module, loaded only on a cache miss. */
export function instantiatePackaged(load: () => Promise<WebAssembly.Module>): Promise<WasmEmulatorInstance> {
  return packaged.instantiate("package", load);
}

// An immutable module determines the cell layout. Keep layout parsing off the loader path.
const modules = new WeakMap<WebAssembly.Memory, WebAssembly.Module>();

export function moduleFor(memory: WebAssembly.Memory): WebAssembly.Module | undefined {
  return modules.get(memory);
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
  for (let arity = 0; arity < FUNCTIONS_BY_ARITY.length; arity++) {
    for (const name of FUNCTIONS_BY_ARITY[arity]) {
      const fn = raw[name];
      if (typeof fn !== "function") problems.push(`${name} is missing`);
      else if (fn.length !== arity) problems.push(`${name} takes ${fn.length} parameters, not ${arity}`);
    }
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
  return fromModule(module, await WebAssembly.instantiate(module, {}));
}

/** {@link instantiateModule} without waiting. */
export function instantiateModuleSync(module: WebAssembly.Module): WasmEmulatorInstance {
  return fromModule(module, new WebAssembly.Instance(module, {}));
}

function fromModule(module: WebAssembly.Module, instance: WebAssembly.Instance): WasmEmulatorInstance {
  const result = checkedExports(instance);
  modules.set(result.exports.memory, module);
  return result;
}

/** Forget the compiled module, so the next use compiles again (tests that swap the file use it). */
export function resetWasmCache(): void {
  packaged.reset();
}
