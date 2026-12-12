// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/index.ts
// Substantially rewritten since; this file is ours and does not track that project.
// Modified: rewired init() and exports against the new Ghostty/Terminal split. Public surface
// now matches the C ABI structure (Ghostty = WASM module, Terminal = per-instance handle).

/**
 * Public API for the local browser-terminal package.
 *
 * Entry point convention follows xterm.js: call `init()` once before constructing
 * any `Terminal`. This loads the local `ghostty-vt.wasm` (browser fetch) and
 * caches a singleton `Ghostty` for the rest of the session.
 *
 * @example
 * ```ts
 * import { init, Terminal } from "@gkoreli/ghostty-vt-js/browser-terminal";
 *
 * await init();
 * const term = new Terminal();
 * term.open(document.getElementById("terminal")!);
 * ```
 */

import { Ghostty } from './ghostty.ts';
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

// ─── High-level Terminal class (xterm.js-style) ──────────────────────────────
export { Terminal, type PtyData } from './terminal.ts';

// ─── xterm.js-compatible interfaces ──────────────────────────────────────────
export type {
  ITerminalOptions,
  ITheme,
  ITerminalAddon,
  ITerminalCore,
  IDisposable,
  IEvent,
  IBufferRange,
  SearchResults,
  IKeyEvent,
  IUnicodeVersionProvider,
} from './interfaces.ts';

// ─── Ghostty-native primitives (advanced usage / direct WASM access) ─────────
export {
  Ghostty,
  // Terminal here is the *handle* class from ghostty.ts. Aliased for clarity
  // (the high-level `Terminal` class above is a different thing).
  Terminal as VtTerminal,
  GhosttyTerminal,
  RenderState,
  GridRef,
  KeyEncoder,
} from './ghostty.ts';

export {
  CellFlags,
  CellWide,
  CursorVisualStyle,
  GhosttyResult,
  Key,
  KeyAction,
  KeyEncoderOption,
  KittyKeyFlags,
  Mods,
  PointTag,
  RenderStateDirty,
  StyleColorTag,
  VtModes,
  vtMode,
} from './types.ts';

export type {
  GhosttyCell,
  KeyEvent,
  Point,
  RGB,
  RenderCell,
  RenderStateColors,
  RenderStateCursor,
  Style,
  StyleColor,
  VtMode,
  ILink,
  ILinkProvider,
  IBufferCellPosition,
} from './types.ts';

export type { ProgressState, TerminalProgress } from './vt/progress.ts';
export type { AllowClipboardWrite, ClipboardWriteRequest } from './clipboard.ts';
export type { ScreenCell, ScreenRange } from '../domain/screen-range.ts';
export type { Command, PromptKind, ShellStep } from '../domain/shell.ts';
export type { CommandHistory, CommandId, CommandIndexOptions, IndexedCommand, RunningCommand } from '../domain/command-index.ts';
export { PROGRAMMING_LIGATURES } from '../domain/ligatures.ts';
export type { ClipboardContent } from './vt/clipboard.ts';

// ─── Opt-in themes (library defaults remain engine-neutral) ──────────────────
export { ggTheme, ggThemeLight } from '../themes/index.ts';

// ─── Low-level browser pieces (renderer, input handler, event emitter) ───────
export { CanvasRenderer, DEFAULT_FONT_FAMILY } from './renderer.ts';
export type { RendererOptions, FontMetrics, IRenderable } from './renderer.ts';
export { InputHandler } from './input-handler.ts';
export type { InputSource } from './input-handler.ts';
export { EventEmitter } from './event-emitter.ts';

// ─── Addons ──────────────────────────────────────────────────────────────────
// The old FitAddon is gone (the geometry-authority design): it was a second geometry authority that
// measured the host and called terminal.resize() itself. Measurement now lives
// in TerminalGeometry and the host is observed by Terminal, which emits
// `onProposal`. Hosted terminals apply `applyGeometry(decision)`; standalone
// ones can self-adopt: term.onProposal(p => term.applyGeometry(p)).
export {
  TerminalGeometry,
  measureCellWithCanvas,
  readHostContentBox,
  type CanvasBox,
  type CellMetrics,
  type CellRect,
  type GridSize,
} from './geometry.ts';

// ─── Link providers ──────────────────────────────────────────────────────────
export { OSC8LinkProvider } from './providers/osc8-link-provider.ts';
export { UrlRegexProvider } from './providers/url-regex-provider.ts';
export { LinkDetector } from './link-detector.ts';
export { linkOpens } from './link-policy.ts';
