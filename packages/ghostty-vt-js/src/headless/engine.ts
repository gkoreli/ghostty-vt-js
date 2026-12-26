import { NativeEngine } from "../engine/instance.ts";
import { compileResponse, instantiateModuleSync } from "../wasm/compile.ts";
import { packagedModule, readModule } from "../wasm/packaged.ts";
import { HeadlessTerminal, type HeadlessTerminalOptions } from "./terminal.ts";

/**
 * The engine, compiled: what terminals are made from. Compiling takes the time and happens once; a terminal then takes
 * well under a millisecond and needs no waiting for.
 *
 * ```ts
 * const engine = await loadEngine();
 * const terminal = engine.createTerminal({ columns: 120, rows: 40 });
 * ```
 *
 * A program that cannot wait at all makes one of the file's bytes, which compiles them on the spot:
 *
 * ```ts
 * const engine = new Engine(readFileSync(new URL(import.meta.resolve("@gkoreli/ghostty-vt-js/wasm"))));
 * ```
 */
export class Engine {
  /** The compiled module. It can be posted to a worker, which makes an engine of it in turn. */
  readonly module: WebAssembly.Module;

  constructor(source: WebAssembly.Module | BufferSource) {
    this.module = source instanceof WebAssembly.Module ? source : new WebAssembly.Module(source);
  }

  /**
   * A terminal in memory of its own: nothing it is sent reaches another one, and its memory goes when it does.
   *
   * @throws {Error} When the module is not the libghostty-vt version this package was made for.
   */
  createTerminal(options?: HeadlessTerminalOptions): HeadlessTerminal {
    return new HeadlessTerminal(NativeEngine.fromInstance(instantiateModuleSync(this.module)), options);
  }
}

/** Where to get the engine: its URL, a response or bytes with the module, or the compiled module. */
export type EngineSource = URL | string | Response | BufferSource | WebAssembly.Module;

/**
 * Load the engine. Without a source, it is the one in this package, compiled once however often this is called. That
 * works where the package's files are: Node, Bun, Deno, and pages that load modules unbundled. A bundle names the
 * source; the package exports the module as `@gkoreli/ghostty-vt-js/wasm`.
 *
 * ```ts
 * import url from "@gkoreli/ghostty-vt-js/wasm?url";          // Vite
 * const engine = await loadEngine(url);
 *
 * import module from "@gkoreli/ghostty-vt-js/wasm";           // Cloudflare Workers
 * const engine = await loadEngine(module);
 * ```
 */
export async function loadEngine(source?: EngineSource): Promise<Engine> {
  return new Engine(source === undefined ? await packagedModule() : await compile(source));
}

async function compile(source: EngineSource): Promise<WebAssembly.Module> {
  if (source instanceof WebAssembly.Module) return source;
  if (typeof source === "string" || source instanceof URL) return readModule(source);
  if (source instanceof Response) return compileResponse(source, source.url);
  return WebAssembly.compile(source);
}

/** A terminal from the packaged engine: {@link loadEngine} and {@link Engine.createTerminal} in one. */
export async function createHeadlessTerminal(options?: HeadlessTerminalOptions): Promise<HeadlessTerminal> {
  return (await loadEngine()).createTerminal(options);
}
