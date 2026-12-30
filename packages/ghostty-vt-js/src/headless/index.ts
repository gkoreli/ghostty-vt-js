/**
 * @module headless
 *
 * Terminals without a screen to draw on (ADR-033): the engine, terminals made from it, and the values that go in and
 * come out of them. It needs no DOM, no Node and no renderer, and imports none.
 */

export type { ScreenMemory, TerminalMemory } from "../domain/memory.ts";
export { createHeadlessTerminal, Engine, loadEngine, type EngineSource } from "./engine.ts";
export type { CellPixels, HeadlessTerminal, HeadlessTerminalOptions } from "./terminal.ts";
export type {
  FormatOptions, ObservableTerminal, ObserveOptions, ScreenOptions, TerminalChange,
  TerminalObservation, TerminalReader, TerminalRevision, WaitOptions,
} from "../domain/reader.ts";
export type { ReplayOptions } from "../domain/replay.ts";
export type { GraphemeWidthMethod } from "../wasm/terminal.ts";

// ─── What a terminal shows ───────────────────────────────────────────────────
export { cellsOf, textOf } from "../domain/screen.ts";
export type {
  CellAttributes,
  CursorShape,
  Screen,
  ScreenCursor,
  ScreenLine,
  ScreenModes,
  ScreenSpan,
  TextCell,
  TextColor,
  TextStyle,
  Underline,
} from "../domain/screen.ts";
export type { ScreenCell, ScreenRange } from "../domain/screen-range.ts";
export type { HexColor, TerminalColors } from "../domain/color.ts";
export type { ITheme } from "../domain/theme.ts";

// ─── What a program reports ──────────────────────────────────────────────────
export type { TerminalEvent } from "../domain/events.ts";
export type { IDisposable, IEvent } from "../domain/event-emitter.ts";
export type { Command, PromptKind, ShellStep } from "../domain/shell.ts";
export type { NotificationRequest, ProgramStatus } from "../domain/program.ts";
export type { CommandHistory, CommandId, CommandIndexOptions, CommandOutput, CommandStatus, CommandUnavailableReason, IndexedCommand, RunningCommand } from "../domain/command-index.ts";
export { ProgressIndicator, type ProgressState, type TerminalProgress } from "../domain/progress.ts";
export type { ClipboardContent, ClipboardLocation, ClipboardWrite, ClipboardWriteResult } from "../domain/clipboard.ts";

// ─── What is sent to a program ───────────────────────────────────────────────
export { parseKey } from "../engine/keys.ts";
export type { FocusInput, KeyInput, Modifier, MouseButtonName, MouseInput, TerminalInput, WheelInput } from "../domain/input.ts";

// ─── Wait for a fact or a state ──────────────────────────────────────────────
export { until, TerminalTimeoutError } from "./until.ts";
export {
  anyOf, atPrompt, commandEnded, outputDrained, programBlocked, quietFor, text,
  type OutputCompletion, type WaitCondition, type WaitResult,
} from "../domain/conditions.ts";
