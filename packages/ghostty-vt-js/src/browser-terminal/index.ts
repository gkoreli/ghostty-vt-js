// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/index.ts
// Substantially rewritten since; this file is ours and does not track that project.
// Modified: rewired init() and exports against the new Ghostty/Terminal split. Public surface
// now matches the C ABI structure (Ghostty = WASM module, Terminal = per-instance handle).

/**
 * Public API for the local browser-terminal package.
 *
 * Await `init()` once before constructing a `Terminal`. It validates a supplied
 * compiled module or loads `ghostty-vt.wasm`.
 * The terminals in this browser module share one initialized engine.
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

import { BrowserTerminal } from './terminal.ts';
import { createTerminalRenderer } from './gpu/create-renderer.ts';
import type { ITerminalOptions } from './interfaces.ts';

export type { ScreenMemory, TerminalMemory } from "../domain/memory.ts";
export { init, isInitialized, setGhosttyWasmUrl } from './init.ts';
export { getGhostty } from './ghostty.ts';
export type { LineText } from './line-text.ts';
export type { PtyData } from './terminal.ts';

/** GPU-first terminal with synchronous Canvas fallback (ADR-028). */
export class Terminal extends BrowserTerminal {
  constructor(options: ITerminalOptions = {}) {
    super(options, createTerminalRenderer);
  }
}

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
} from '../engine/ghostty.ts';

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
} from '../engine/types.ts';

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
} from '../engine/types.ts';
export type { ILink, ILinkProvider, IBufferCellPosition } from './links.ts';

export type { ProgressState, TerminalProgress } from '../domain/progress.ts';
export type { AllowClipboardWrite, ClipboardWriteRequest } from './clipboard.ts';
export type { ScreenCell, ScreenRange } from '../domain/screen-range.ts';
export type { Command, PromptKind, ShellStep } from '../domain/shell.ts';
export type { NotificationRequest, ProgramStatus } from "../domain/program.ts";
export type { CommandHistory, CommandId, CommandIndexOptions, CommandOutput, CommandStatus, IndexedCommand, RunningCommand } from '../domain/command-index.ts';
export { PROGRAMMING_LIGATURES } from '../domain/ligatures.ts';
export type { ClipboardContent } from '../domain/clipboard.ts';

// ─── Opt-in themes (library defaults remain engine-neutral) ──────────────────
export { ggTheme, ggThemeLight } from '../themes/index.ts';

// ─── Low-level browser pieces (renderer, input handler, event emitter) ───────
export { CanvasRenderer, DEFAULT_FONT_FAMILY } from './renderer.ts';
export type { RendererOptions, FontMetrics, IRenderable } from './renderer.ts';
export { InputHandler } from './input-handler.ts';
export type { InputSource } from './input-handler.ts';
export { EventEmitter } from '../domain/event-emitter.ts';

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
