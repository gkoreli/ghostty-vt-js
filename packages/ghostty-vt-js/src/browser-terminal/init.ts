// Shared by every browser entry point. An application can initialize before importing a renderer.
import { instantiateModule, type WasmEmulatorInstance } from '../wasm/compile.ts';
import { loadGhosttyWasm, setGhosttyWasmUrl } from './wasm-loader.ts';

export { setGhosttyWasmUrl };

let initializing: Promise<void> | undefined;
let source: WebAssembly.Module | undefined;
let ready: WasmEmulatorInstance | undefined;

/**
 * Load and validate the engine once. Pass a compiled module, such as `engine.module`
 * from `/headless`, to reuse its code with independent browser memory and callbacks.
 * Calls without a module join the first initialization. A different explicit module
 * is rejected once loading has started. A failed load can be retried.
 */
export function init(module?: WebAssembly.Module): Promise<void> {
  if (initializing) {
    if (module !== undefined && module !== source) {
      return Promise.reject(new Error('Browser initialization already started with a different engine.'));
    }
    return initializing;
  }
  source = module;
  const instance = module === undefined ? loadGhosttyWasm() : instantiateModule(module);
  initializing = instance.then(
    value => { ready = value; },
    error => {
      initializing = undefined;
      source = undefined;
      throw error;
    },
  );
  return initializing;
}

/**
 * Can a browser terminal use the shared engine immediately? This never starts a load.
 * It stays false while init() is pending or after a failed attempt. An engine supplied
 * to an individual terminal does not initialize the shared one.
 */
export function isInitialized(): boolean {
  return ready !== undefined;
}

/** The validated instance shared by the browser entries. */
export function initializedInstance(): WasmEmulatorInstance {
  if (!ready) throw new Error('Browser terminal not initialized. Await init() before constructing a Terminal.');
  return ready;
}
