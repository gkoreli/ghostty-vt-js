// Shared by every browser entry point. Keep renderer imports out of this module.
import { Ghostty } from '../engine/ghostty.ts';
import { loadGhosttyWasm, setGhosttyWasmUrl } from './wasm-loader.ts';

export { setGhosttyWasmUrl };

// Module-level Ghostty instance, populated by `init()`.
let ghosttyInstance: Ghostty | null = null;
let initializing: Promise<void> | undefined;

/**
 * Initialize the library — loads `ghostty-vt.wasm` and caches a {@link Ghostty}.
 *
 * Concurrent panes share one load. A failure allows another attempt, including after changing the WASM URL.
 */
export function init(): Promise<void> {
  return initializing ??= loadGhosttyWasm()
    .then(({ exports }) => { ghosttyInstance = Ghostty.fromInstance({ exports }); })
    .catch((error) => {
      initializing = undefined;
      throw error;
    });
}

/**
 * Get the initialized Ghostty instance. Throws if `init()` hasn't been called.
 * @internal
 */
export function getGhostty(): Ghostty {
  if (!ghosttyInstance) {
    throw new Error(
      'browser-terminal not initialized. Call init() before constructing Terminal instances.\n' +
        'Example:\n  import { init, Terminal } from "@gkoreli/ghostty-vt-js/browser-terminal";\n  await init();\n  const term = new Terminal();',
    );
  }
  return ghosttyInstance;
}
