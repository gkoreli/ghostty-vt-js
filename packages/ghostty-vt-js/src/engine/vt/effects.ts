/**
 * VT effect callbacks — `GHOSTTY_TERMINAL_OPT_*` (terminal.h:60-95, 399-595).
 *
 * Effects are how libghostty-vt delivers everything that is not pure grid
 * state: query responses (DSR / DA / XTVERSION / XTWINOPS), BEL, title
 * changes, and more. Without effects installed, the engine *generates* query
 * responses and silently drops them — which is why shells and TUIs that probe
 * the terminal (e.g. `ESC[6n` cursor position) hang against an effect-less
 * embedder.
 *
 * Installation uses the synthetic-module function-table trick — see
 * `../../wasm/fn-table.ts` for the mechanism and its rules. No fork of
 * `vendor/ghostty`, no `WebAssembly.Function`, works in stable Chrome / Node /
 * Bun today (verified 2026-07-24 on Node 22.22 and Bun 1.3.14).
 *
 * # Effect callback contract (from `terminal.h`, enforced by convention here)
 *
 * These are the rules every handler passed to {@link installEffects} MUST
 * follow. They are load-bearing; violations produce hangs, traps, or corrupted
 * parses, not error messages.
 *
 * 1. **Callbacks fire synchronously *inside* `ghostty_terminal_vt_write`.**
 *    The engine is mid-parse when your handler runs.
 * 2. **Never re-enter the terminal.** A handler must not call `vt_write` (or
 *    anything that leads to it — `Terminal.write()` included) on the same
 *    terminal. `terminal.h`: "Callbacks must not call ghostty_terminal_vt_write
 *    on the same terminal (no reentrancy)." `HeadlessTerminal`
 *    (`../../headless/core.ts`) installs these, keeps what they report and
 *    calls its listeners once the engine has returned, so a listener may use
 *    the terminal and a handler never does.
 * 3. **Be cheap.** Callbacks block further IO processing (`terminal.h`).
 *    Copying what arrived is fine. Doing layout, awaiting, or heavy
 *    allocation is not. An exception must not leave a handler: it would cross
 *    the engine's frames.
 * 4. **Callback arguments are borrowed.** The `data` pointer passed to
 *    `write_pty` points into WASM scratch memory that is only valid for the
 *    duration of the call. This module copies the bytes out *before*
 *    dispatching to your handler — handlers receive an owned copy.
 * 5. **Responses flow to the PTY, not back into the parser.** `write_pty`
 *    bytes are the terminal answering a query; they belong to the *process*
 *    side (for example: `onData` → WebSocket → server-side PTY). This mirrors
 *    Ghostty's own reference embedder (`vendor/ghostty/example/c-vt-effects`),
 *    which forwards them straight to the pty fd.
 *
 * # Value-producing effects
 *
 * `SIZE` and `COLOR_SCHEME` fill an out-struct and return `bool`, and the engine encodes the answer
 * ({@link EffectHandlers.reportSize}, {@link EffectHandlers.reportColorScheme}). The rest need no callback: with
 * none set, libghostty-vt 1.0 answers DA1/DA2/DA3 as a VT220 with ANSI color (`CSI ? 62 ; 22 c`), XTVERSION as
 * `libghostty`, DECRQM, XTGETTCAP and the kitty keyboard query itself, and sends nothing for ENQ (`terminal.h`).
 * `DEVICE_ATTRIBUTES` is ours while clipboard writes can be allowed: DA1 then adds the clipboard feature, 52
 * ({@link EffectHandlers.reportDeviceFeatures}).
 * Plain DSR (`ESC[6n` / `ESC[5n`) arrives fully encoded through `WRITE_PTY`.
 */

import { fnTableFor, type InstalledFn } from "../../wasm/fn-table.ts";
import * as GhosttyTerminalOption from "../../wasm/abi/GhosttyTerminalOption.ts";
import { GhosttyColorScheme, type GhosttyExports } from "../../wasm/abi.ts";
import { writeI32 } from "../../wasm/memory.ts";
import { resultName } from "../../wasm/result.ts";
import { readClipboardWrite, replyClipboardWrite } from "./clipboard.ts";
import type { NotificationRequest, ProgramStatus } from "../../domain/program.ts";
import { readNotification, readProgramStatus } from "./program.ts";
import { readProgressReport } from "./progress.ts";
import { readShellStep } from "./shell.ts";
import type { ShellStep } from "../../domain/shell.ts";
import type { ClipboardWrite, ClipboardWriteResult } from "../../domain/clipboard.ts";
import type { ColorScheme } from "../../domain/color.ts";
import type { TerminalProgress } from "../../domain/progress.ts";
import { writeDeviceAttributes, writeSizeReportSize, type TerminalSizeReport } from "./reports.ts";

/**
 * Handlers for the supported effects. All optional — only the effects you
 * provide are registered; the rest stay disabled (engine default).
 */
export interface EffectHandlers {
  /** Record an error for delivery after the native call. This sink must never throw. */
  onError?(error: unknown): void;
  /**
   * Query responses to forward to the PTY (rule 5). `data` is an owned copy
   * (rule 4). Typical wiring: decode and fire the terminal's `onData` event.
   */
  onWritePty?(data: Uint8Array): void;
  /** BEL (0x07) processed by the parser — real bells only, no byte-sniffing. */
  onBell?(): void;
  /** Synchronized output transitions, including release on reset or resize (terminal.h). */
  onRenderHold?(held: boolean): void;
  /**
   * Title changed via OSC 0 / OSC 2. The new title is NOT passed by the
   * engine — read it with `ghostty_terminal_get(TITLE)` (borrowed string;
   * copy before the next write). `ghostty_terminal_get` is a read, not a
   * parse — safe to call from inside the callback (Ghostty's own effects
   * example does exactly this).
   */
  onTitleChanged?(): void;
  /**
   * Pwd changed via OSC 7 / OSC 9;9 / OSC 1337. Same read-on-signal shape as
   * {@link onTitleChanged}: the engine passes nothing — read the new value
   * with `ghostty_terminal_get(PWD)`. Also fires when the shell *clears* the
   * pwd (empty OSC 7), in which case the getter returns "". The value is a
   * raw `file://` URI per `terminal.h` — decode scheme/host if you care.
   * Available since vendor/ghostty@002fd4142 (our 2026-07 submodule bump).
   */
  onPwdChanged?(): void;
  /**
   * The terminal's size, for XTWINOPS queries (`CSI 14/16/18/19 t`) and the report a program gets when it sets mode
   * 2048. The engine encodes the answer. `null` answers nothing.
   */
  reportSize?(): TerminalSizeReport | null;
  /** The terminal's color scheme, for `CSI ? 996 n`. The engine encodes the answer. `null` answers nothing. */
  reportColorScheme?(): ColorScheme | null;
  /** OSC 9;4 progress, as the program sent it (`domain/progress.ts`). */
  onProgressReport?(progress: TerminalProgress): void;
  onProgramStatus?(status: ProgramStatus): void;
  onNotification?(request: NotificationRequest): void;
  onReset?(): void;
  /**
   * A program's clipboard write (`domain/clipboard.ts`), answered by the result: decide now, since the engine waits for it.
   * A location this module doesn't know is answered `unsupported` without asking.
   */
  onClipboardWrite?(write: ClipboardWrite): ClipboardWriteResult;
  /**
   * The `GHOSTTY_DA_FEATURE_*` list DA1 reports, as a VT220. `null` keeps the engine's own answer (`CSI ? 62 ; 22 c`).
   */
  reportDeviceFeatures?(): readonly number[] | null;
  /** A step of a command the shell reports with OSC 133 (`vt/shell.ts`), after the engine marked the screen. */
  onShellStep?(step: ShellStep): void;
}

/** Handle to installed effects. Dispose BEFORE freeing the terminal. */
export interface InstalledEffects {
  /**
   * Unregister the callbacks (`ghostty_terminal_set(term, OPT, 0)`) and
   * recycle their table slots. Idempotent. Must run before
   * `ghostty_terminal_free` — a freed terminal handle must never be passed
   * back to `terminal_set` (fn-table.ts rule 3 covers the slot side).
   */
  dispose(): void;
}


/**
 * Install effect callbacks on a terminal.
 *
 * Mirrors `ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_<EFFECT>, fn)` for
 * each provided handler. The `void* value` of `terminal_set` for callback
 * options IS the function pointer itself (verified against
 * `vendor/ghostty/src/terminal/c/terminal.zig` `setTyped`), i.e. our table
 * index.
 *
 * @param exports - The WASM instance the terminal lives in.
 * @param terminalHandle - The `GhosttyTerminal` handle (`Terminal.handle`).
 * @param handlers - Effect handlers. See {@link EffectHandlers} and the
 *   contract in the file header.
 */
export function installEffects(
  exports: GhosttyExports,
  terminalHandle: number,
  handlers: EffectHandlers,
): InstalledEffects {
  const slots: EffectSlot[] = [];
  let bound = 0;
  function dispose() {
    for (let i = 0; i < bound; i++) exports.ghostty_terminal_set(terminalHandle, slots[i]!.option, 0);
    for (const { fn } of slots) fn.release();
    slots.length = bound = 0;
  }
  try {
    // Table growth can fail even before the first callback reaches the terminal.
    allocateCallbacks(exports, handlers, slots);
    for (const { option, fn } of slots) {
      const result = exports.ghostty_terminal_set(terminalHandle, option, fn.index);
      if (result !== 0) throw new Error(`ghostty_terminal_set(option=${option}) failed: ${resultName(result)}`);
      bound++;
    }
    return { dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

interface EffectSlot { option: number; fn: InstalledFn }

function allocateCallbacks(exports: GhosttyExports, handlers: EffectHandlers, installed: EffectSlot[]): void {
  const fnTable = fnTableFor(exports);
  const report = handlers.onError;
  // An exception escaping a native callback would abandon the rest of this write.
  // For queries that return bool, zero leaves the default answer to the engine.
  const install: typeof fnTable.installCallback = (type, effect) =>
    fnTable.installCallback(type, !report ? effect : (...args) => {
      try { return effect(...args); }
      catch (error) { report(error); return 0; }
    });
  // Each callback takes the signature the release's manifest gives its typedef (wasm/abi.ts CALLBACKS).
  if (handlers.onWritePty) {
    const onWritePty = handlers.onWritePty;
    const fn = install("GhosttyTerminalWritePtyFn", (_term, _userdata, dataPtr, len) => {
      // Rule 4: the view lasts only for this call. The typed-array
      // constructor copies exactly its range into independent storage.
      const borrowed = new Uint8Array(exports.memory.buffer, dataPtr as number, len as number);
      onWritePty(new Uint8Array(borrowed));
    });
    installed.push({ option: GhosttyTerminalOption.WRITE_PTY, fn });
  }

  if (handlers.onRenderHold) {
    const onRenderHold = handlers.onRenderHold;
    const fn = install("GhosttyTerminalRenderHoldFn", (_term, _userdata, held) => onRenderHold(held !== 0));
    installed.push({ option: GhosttyTerminalOption.RENDER_HOLD, fn });
  }

  if (handlers.onBell) {
    const onBell = handlers.onBell;
    installed.push({ option: GhosttyTerminalOption.BELL, fn: install("GhosttyTerminalBellFn", () => onBell()) });
  }

  if (handlers.onTitleChanged) {
    const onTitleChanged = handlers.onTitleChanged;
    installed.push({ option: GhosttyTerminalOption.TITLE_CHANGED, fn: install("GhosttyTerminalTitleChangedFn", () => onTitleChanged()) });
  }

  if (handlers.onPwdChanged) {
    const onPwdChanged = handlers.onPwdChanged;
    installed.push({ option: GhosttyTerminalOption.PWD_CHANGED, fn: install("GhosttyTerminalPwdChangedFn", () => onPwdChanged()) });
  }

  if (handlers.reportSize) {
    const reportSize = handlers.reportSize;
    const fn = install("GhosttyTerminalSizeFn", (_term, _userdata, outSize) => {
      const size = reportSize();
      if (!size) return 0;
      writeSizeReportSize(exports.memory, outSize as number, size);
      return 1;
    });
    installed.push({ option: GhosttyTerminalOption.SIZE, fn });
  }

  if (handlers.reportColorScheme) {
    const reportColorScheme = handlers.reportColorScheme;
    const fn = install("GhosttyTerminalColorSchemeFn", (_term, _userdata, outScheme) => {
      const scheme = reportColorScheme();
      if (!scheme) return 0;
      writeI32(exports.memory, outScheme as number, scheme === "dark" ? GhosttyColorScheme.DARK : GhosttyColorScheme.LIGHT);
      return 1;
    });
    installed.push({ option: GhosttyTerminalOption.COLOR_SCHEME, fn });
  }

  if (handlers.onProgramStatus) {
    const notify = handlers.onProgramStatus;
    const fn = install("GhosttyTerminalProgramStatusFn", (_, __, ptr) => {
      const status = readProgramStatus(exports.memory, ptr);
      if (status) notify(status);
    });
    installed.push({ option: GhosttyTerminalOption.PROGRAM_STATUS, fn });
  }
  if (handlers.onNotification) {
    const notify = handlers.onNotification;
    const fn = install("GhosttyTerminalDesktopNotificationFn", (_, __, ptr) => {
      notify(readNotification(exports.memory, ptr));
    });
    installed.push({ option: GhosttyTerminalOption.DESKTOP_NOTIFICATION, fn });
  }
  if (handlers.onReset) {
    const reset = handlers.onReset;
    installed.push({ option: GhosttyTerminalOption.RESET, fn: install("GhosttyTerminalResetFn", () => reset()) });
  }

  if (handlers.onProgressReport) {
    const onProgressReport = handlers.onProgressReport;
    const fn = install("GhosttyTerminalProgressReportFn", (_term, _userdata, reportPtr) => {
      // Rule 4: the report is borrowed; readProgressReport copies its two fields out.
      const progress = readProgressReport(exports.memory, reportPtr as number);
      if (progress) onProgressReport(progress);
    });
    installed.push({ option: GhosttyTerminalOption.PROGRESS_REPORT, fn });
  }

  if (handlers.onClipboardWrite) {
    const onClipboardWrite = handlers.onClipboardWrite;
    const fn = install("GhosttyTerminalClipboardWriteFn", (_term, _userdata, writePtr) => {
      // Rule 4: readClipboardWrite copies the borrowed request; the reply must still happen before we return.
      const write = readClipboardWrite(exports.memory, writePtr as number);
      replyClipboardWrite(exports, writePtr as number, write ? onClipboardWrite(write) : "unsupported");
    });
    installed.push({ option: GhosttyTerminalOption.CLIPBOARD_WRITE, fn });
  }

  if (handlers.reportDeviceFeatures) {
    const reportDeviceFeatures = handlers.reportDeviceFeatures;
    const fn = install("GhosttyTerminalDeviceAttributesFn", (_term, _userdata, outAttrs) => {
      const features = reportDeviceFeatures();
      if (!features) return 0;
      writeDeviceAttributes(exports.memory, outAttrs as number, features);
      return 1;
    });
    installed.push({ option: GhosttyTerminalOption.DEVICE_ATTRIBUTES, fn });
  }

  if (handlers.onShellStep) {
    const onShellStep = handlers.onShellStep;
    const fn = install("GhosttyTerminalSemanticPromptFn", (_term, _userdata, eventPtr) => {
      // Rule 4: readShellStep copies the event's strings out before the handler runs.
      const step = readShellStep(exports.memory, eventPtr as number);
      if (step) onShellStep(step);
    });
    installed.push({ option: GhosttyTerminalOption.SEMANTIC_PROMPT, fn });
  }
}
