import {
  CommandIndex, type CommandHistory, type CommandId, type CommandIndexOptions, type CommandOutput,
} from "../../domain/command-index.ts";
import { CommandOutputTail, outputArea, planOutput } from "../../domain/command-output.ts";
import { EventEmitter } from "../../domain/event-emitter.ts";
import type { ScreenCell } from "../../domain/screen-range.ts";
import type { Command, CommandState, ShellStep } from "../../domain/shell.ts";
import { GhosttyCellData, GhosttyCellSemanticContent, GhosttyPointTag } from "../../wasm/abi.ts";
import { getScalar } from "../../wasm/conventions.ts";
import { rangeHasText, readRangeText } from "../../wasm/formatter.ts";
import { selectOutput } from "../../wasm/selection.ts";
import { trackCell, type TrackedCell } from "../../wasm/tracked-row.ts";
import type { NativeTerminal } from "../instance.ts";

const FAILED = Object.freeze({ kind: "unavailable", reason: "capture-failed" } as const);
const REDRAWN = Object.freeze({ kind: "unavailable", reason: "redrawn" } as const);

/**
 * Capture the engine's evidence at the OSC boundary, but advance
 * history only when the ordered outbox delivers the corresponding shell step.
 * No application code or nested write runs while the input buffer is borrowed.
 */
export class CommandTracker implements CommandHistory {
  private readonly index: CommandIndex;
  private changes?: EventEmitter<void>;
  private vt?: NativeTerminal;
  private initialRow = 0;
  private marked = false;
  private start?: TrackedCell;
  private pending?: () => void;
  private unavailable: CommandOutput = FAILED;
  readonly afterOsc?: () => void;

  constructor(options: CommandIndexOptions, vt: NativeTerminal) {
    this.index = new CommandIndex(options);
    if (!this.index.maxOutputLength) return;
    this.vt = vt;
    this.afterOsc = () => {
      const read = this.pending;
      this.pending = undefined;
      if (!read) return;
      try {
        read();
      } catch {
        // Evidence is optional. A failed pin or formatter must never lose the remaining PTY bytes.
        this.release();
      }
    };
  }

  get anchored() { return !!this.start; }
  get active() { return this.index.active; }
  get running() { return this.index.running; }
  recentStatuses(limit: number) { return this.index.recentStatuses(limit); }
  last(filter?: Parameters<CommandHistory["last"]>[0]) { return this.index.last(filter); }
  get(id: CommandId) { return this.index.get(id); }
  lookup(id: CommandId) { return this.index.lookup(id); }

  /** An exact wait follows this index only. Wake it at publication, before
   * the next shell step in the same outbox can recycle the record. */
  onChange(listener: () => void) {
    return (this.changes ??= new EventEmitter<void>()).event(listener);
  }

  /** Called inside the engine. Only schedule work here. */
  stage(kind: ShellStep["kind"], state: CommandState, ended: Command | null): () => void {
    let output: CommandOutput | undefined;
    if (this.afterOsc && kind === "output") {
      this.pending = () => {
        this.release();
        const vt = this.vt!;
        const cursor = vt.outputCursor();
        this.initialRow = cursor.y;
        if (vt.isAlternateScreen() || cursor.wrap) this.unavailable = REDRAWN;
        else {
          this.marked = shellAnchor(vt, cursor);
          // Even unmarked C/D can start above old text. Check the whole candidate area once
          // at C, before writes can overwrite only part of a row or skip one entirely.
          const area = outputArea(cursor, vt.cols, vt.scrollbackRows() + vt.rows - 1);
          if (rangeHasText(vt._ghostty.exports, vt.handle, area)) {
            this.unavailable = REDRAWN;
            return;
          }
          this.start = trackCell(vt._ghostty.exports, vt.handle, cursor) ?? undefined;
        }
      };
    } else if (this.afterOsc && state.running && (kind === "prompt" || kind === "input")) {
      // Prompt redraws need not end a command. Never include subsequent input in its output.
      this.pending = () => {
        this.release();
        this.unavailable = REDRAWN;
      };
    } else if (this.afterOsc && ended) {
      output = FAILED;
      this.pending = () => {
        output = this.readOutput();
        this.release();
      };
    }
    return () => {
      this.index.observe(kind, state, ended, output);
      if (kind === "output" || ended) this.changes?.fire();
    };
  }

  /** RIS can precede another command in the very same write. Detach its old pin immediately. */
  stageInterrupt(): () => void {
    const pin = this.start;
    this.start = undefined;
    return () => {
      pin?.dispose();
      this.index.interrupt();
      this.changes?.fire();
    };
  }

  /** A lost location cannot become a later command's evidence. Its identity stays in the index. */
  beforeResize(hidden: boolean, supported: (at: ScreenCell | null) => boolean): void {
    if (!this.start || (!hidden && supported(this.start.point()))) return;
    this.invalidate();
  }

  invalidate(): void {
    this.release();
    this.unavailable = REDRAWN;
  }

  end(): void {
    this.release();
    this.index.end();
    this.changes?.fire();
  }

  dispose(): void {
    this.pending = undefined;
    this.release();
    this.vt = undefined;
    this.index.dispose();
    this.changes?.fire();
    this.changes?.dispose();
  }

  private release(): void {
    this.start?.dispose();
    this.start = undefined;
    this.unavailable = FAILED;
  }

  private readOutput(): CommandOutput {
    if (!this.start) return this.unavailable;
    const vt = this.vt!;
    const { exports } = vt._ghostty;
    if (vt.isAlternateScreen()) return REDRAWN;
    const pin = this.start.point();
    const limit = this.index.maxOutputLength;
    const cursor = vt.outputCursor();
    const selected = pin && this.marked ? selectOutput(exports, vt.handle, pin) : null;
    const plan = planOutput(pin, this.initialRow, cursor, vt.cols, vt.rows, limit, selected, vt.scrollbackRows() + vt.rows - 1);
    if (plan.kind === "redrawn") return REDRAWN;
    // A clear can erase the prompt, then print past the old pin. Coordinates alone look valid.
    if (this.marked && pin && (pin.y || pin.x) && !shellAnchor(vt, pin)) return REDRAWN;
    // Some shells draw and erase an end-of-line marker by printing a row of spaces.
    const tail = CommandOutputTail.read(plan, (range, append) => readRangeText(exports, vt.handle, range, append));
    if (!tail) return FAILED;
    if (tail.empty && (!plan.complete || !pin || !followsInput(vt, pin.x, pin.y))) return REDRAWN;
    return tail.finish(plan.complete);
  }
}

/** Sample one marked cell on the shell side of the boundary, without retaining the input itself. */
function shellAnchor(vt: NativeTerminal, { x, y }: ScreenCell): boolean {
  if (x === 0 && y === 0) return false;
  const ref = vt.gridRef({ tag: GhosttyPointTag.SCREEN, x: x ? x - 1 : 0, y: x ? y : y - 1 });
  if (!ref) return false;
  try {
    const cell = ref.rawCell();
    return cell !== null && shellCell(vt, cell);
  } finally { ref.dispose(); }
}

function shellCell(vt: NativeTerminal, cell: bigint): boolean {
  const ex = vt._ghostty.exports;
  const mark = getScalar(ex, "ghostty_cell_get", "u32", ptr => ex.ghostty_cell_get(cell, GhosttyCellData.SEMANTIC_CONTENT, ptr));
  return mark === GhosttyCellSemanticContent.INPUT || mark === GhosttyCellSemanticContent.PROMPT;
}

function followsInput(vt: NativeTerminal, x: number, y: number): boolean {
  if (x === 0) {
    if (y === 0) return false;
    y--;
    x = vt.cols;
  }
  const ex = vt._ghostty.exports;
  while (x > 0) {
    const ref = vt.gridRef({ tag: GhosttyPointTag.SCREEN, x: --x, y });
    if (!ref) return false;
    try {
      const cell = ref.rawCell();
      if (cell === null) return false;
      if (!getScalar(ex, "ghostty_cell_get", "bool", ptr => ex.ghostty_cell_get(cell, GhosttyCellData.HAS_TEXT, ptr))) continue;
      return shellCell(vt, cell);
    } finally {
      ref.dispose();
    }
  }
  return false;
}
