/**
 * A range of terminal content, and the engine's rules for making one: `selection.h`, `guides/selection.md`.
 *
 * A `GhosttySelection` is two cells, both included, linear or rectangular, held as grid references that are only
 * valid until the terminal next changes. This module turns it into a value that keeps: a `ScreenRange`
 * (`../domain/screen-range.ts`), in screen coordinates.
 *
 * The terminal owns its selection (`GHOSTTY_TERMINAL_OPT_SELECTION`): installed once, it is tracked state and stays on
 * its text as output scrolls and scrollback is pruned. {@link SelectionGesture} is Ghostty's pointer state machine
 * (click counts, word and line drags, the in-cell threshold, edge autoscroll), fed with cells and surface positions.
 */

import {
  GhosttyPointTag,
  GhosttyResult,
  GhosttySelectionGestureAutoscroll,
  GhosttySelectionGestureBehavior,
  GhosttySelectionGestureData,
  GhosttySelectionGestureEventOption as EventOption,
  GhosttySelectionGestureEventType as EventType,
  GhosttySelectionOrder,
  GhosttyTerminalData,
  GhosttyTerminalOption,
  type GhosttyExports,
} from "./abi.ts";
import { createHandle, type ScratchBuffer, withMemory } from "./conventions.ts";
import { offsetOf, readU16, readU32, readU8, sizeOf, writeU16, writeU32, writeU8 } from "./memory.ts";
import { check } from "./result.ts";
import type { ScreenCell, ScreenRange } from "../domain/screen-range.ts";

// ─── GhosttySelection ⇄ ScreenRange ─────────────────────────────────────────

const SELECTION_SIZE = sizeOf("GhosttySelection");

/** Write the grid reference of `cell` at `refPointer`; false when the cell is not on the screen. */
function writeRef(exports: GhosttyExports, terminal: number, cell: ScreenCell, refPointer: number): boolean {
  return withMemory(exports, sizeOf("GhosttyPoint"), (point) => {
    const memory = exports.memory;
    const coordinate = point + offsetOf("GhosttyPoint", "value");
    writeU32(memory, point + offsetOf("GhosttyPoint", "tag"), GhosttyPointTag.SCREEN);
    writeU16(memory, coordinate + offsetOf("GhosttyPointCoordinate", "x"), cell.x);
    writeU32(memory, coordinate + offsetOf("GhosttyPointCoordinate", "y"), cell.y);
    return exports.ghostty_terminal_grid_ref(terminal, point, refPointer) === GhosttyResult.SUCCESS;
  });
}

/** The screen cell of the grid reference at `refPointer`, or null when it no longer resolves. */
export function readCell(exports: GhosttyExports, terminal: number, refPointer: number, out: number): ScreenCell | null {
  if (exports.ghostty_terminal_point_from_grid_ref(terminal, refPointer, GhosttyPointTag.SCREEN, out) !== GhosttyResult.SUCCESS) return null;
  return { x: readU16(exports.memory, out + offsetOf("GhosttyPointCoordinate", "x")), y: readU32(exports.memory, out + offsetOf("GhosttyPointCoordinate", "y")) };
}

/** Read the `GhosttySelection` at `pointer`, its ends put in reading order by the engine. */
export function readRange(exports: GhosttyExports, terminal: number, pointer: number, scratch?: ScratchBuffer): ScreenRange | null {
  // Copy each coordinate into JS before reusing the same output slot for the other end.
  const size = SELECTION_SIZE + sizeOf("GhosttyPointCoordinate");
  const read = (ordered: number) => {
    if (exports.ghostty_terminal_selection_ordered(terminal, pointer, GhosttySelectionOrder.FORWARD, ordered) !== GhosttyResult.SUCCESS) return null;
    const start = readCell(exports, terminal, ordered + offsetOf("GhosttySelection", "start"), ordered + SELECTION_SIZE);
    const end = readCell(exports, terminal, ordered + offsetOf("GhosttySelection", "end"), ordered + SELECTION_SIZE);
    if (!start || !end) return null;
    return { start, end, rectangle: readU8(exports.memory, ordered + offsetOf("GhosttySelection", "rectangle")) !== 0 };
  };
  return scratch ? scratch.with(size, read) : withMemory(exports, size, read);
}

/** Write `range` as a `GhosttySelection` at `pointer`; false when an end is not on the screen. */
export function writeRange(exports: GhosttyExports, terminal: number, range: ScreenRange, pointer: number): boolean {
  if (!writeRef(exports, terminal, range.start, pointer + offsetOf("GhosttySelection", "start"))) return false;
  if (!writeRef(exports, terminal, range.end, pointer + offsetOf("GhosttySelection", "end"))) return false;
  writeU8(exports.memory, pointer + offsetOf("GhosttySelection", "rectangle"), range.rectangle ? 1 : 0);
  return true;
}

/** Call `produce` with room for a `GhosttySelection` and read what it wrote, or null when it answered NO_VALUE. */
function produceRange(exports: GhosttyExports, terminal: number, functionName: string, produce: (out: number) => number): ScreenRange | null {
  return withMemory(exports, SELECTION_SIZE, (out) => {
    const result = produce(out);
    if (result === GhosttyResult.NO_VALUE) return null;
    check(functionName, result);
    return readRange(exports, terminal, out);
  });
}

// ─── The terminal's selection ───────────────────────────────────────────────

/** The active screen's selection (`GHOSTTY_TERMINAL_DATA_SELECTION`), or null when there is none. */
export function terminalSelection(exports: GhosttyExports, terminal: number): ScreenRange | null {
  return produceRange(exports, terminal, "ghostty_terminal_get", (out) => exports.ghostty_terminal_get(terminal, GhosttyTerminalData.SELECTION, out));
}

/**
 * Make `range` the active screen's selection, or clear it with null (`GHOSTTY_TERMINAL_OPT_SELECTION`). The terminal
 * copies it into tracked state. A range with an end off the screen clears the selection.
 */
export function setTerminalSelection(exports: GhosttyExports, terminal: number, range: ScreenRange | null): void {
  if (!range) {
    check("ghostty_terminal_set", exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SELECTION, 0));
    return;
  }
  withMemory(exports, SELECTION_SIZE, (pointer) => {
    const value = writeRange(exports, terminal, range, pointer) ? pointer : 0;
    check("ghostty_terminal_set", exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SELECTION, value));
  });
}

/**
 * The output of the command a cell belongs to, as Ghostty selects it (`ghostty_terminal_select_output`, from the
 * OSC 133 marks), or null when the cell is no command's output (ADR-035 decision 3).
 */
export function selectOutput(exports: GhosttyExports, terminal: number, cell: ScreenCell): ScreenRange | null {
  return withMemory(exports, sizeOf("GhosttyGridRef"), (ref) => {
    if (!writeRef(exports, terminal, cell, ref)) return null;
    return produceRange(exports, terminal, "ghostty_terminal_select_output", (out) => exports.ghostty_terminal_select_output(terminal, ref, out));
  });
}

/** All selectable content, Ghostty's select-all (`ghostty_terminal_select_all`), or null on an empty screen. */
export function selectAll(exports: GhosttyExports, terminal: number): ScreenRange | null {
  return produceRange(exports, terminal, "ghostty_terminal_select_all", (out) => exports.ghostty_terminal_select_all(terminal, out));
}

// ─── Pointer gestures ───────────────────────────────────────────────────────

/** A pointer position in the gesture's surface units (`GhosttySurfacePosition`), (0, 0) at the grid's top left. */
export interface SurfacePoint {
  readonly x: number;
  readonly y: number;
}

/**
 * The grid in surface units (`GhosttySelectionGestureGeometry`): `columns` cells `cellWidth` wide each, and its
 * height. The engine finds the position inside a cell as `x % cellWidth`, so a cell must be a whole number of units.
 */
export interface SurfaceGeometry {
  readonly columns: number;
  readonly cellWidth: number;
  readonly height: number;
}

/** Whether a drag at the grid's edge wants the viewport scrolled, and which way. */
export type GestureAutoscroll = Lowercase<keyof typeof GhosttySelectionGestureAutoscroll>;

const autoscrollNames = new Map<number, GestureAutoscroll>(
  Object.entries(GhosttySelectionGestureAutoscroll).map(([name, value]) => [value, name.toLowerCase() as GestureAutoscroll]),
);

/**
 * What a press selects and how its drag extends (`GhosttySelectionGestureBehavior`): by cell, word, line or command
 * output. Ghostty's table is cell for a single click, word for a double and line for a triple.
 */
export type GestureBehavior = Lowercase<keyof typeof GhosttySelectionGestureBehavior>;

/** When repeat clicks count, as the Ghostty app sets them (`src/Surface.zig`). */
export interface RepeatClicks {
  /** Longest gap between clicks, in nanoseconds: Ghostty's `click-repeat-interval`, 500 ms by default. */
  readonly intervalNs: bigint;
  /** Farthest a click may be from the first, in surface units: Ghostty uses one cell width. */
  readonly distance: number;
}

/**
 * Ghostty's selection gesture: feed it a pointer's presses, drags and releases, and it answers with the selection each
 * one makes. A single press makes none; a double press selects the word, a triple press the line; a drag extends by
 * cell, word or line as the press began. What it answers is not installed anywhere; the caller decides.
 */
export class SelectionGesture {
  private readonly exports: GhosttyExports;
  private readonly handle: number;
  private readonly events: { readonly press: number; readonly drag: number; readonly release: number };

  constructor(exports: GhosttyExports) {
    this.exports = exports;
    this.handle = createHandle(exports, "ghostty_selection_gesture_new", (slot) => exports.ghostty_selection_gesture_new(0, slot));
    const event = (type: number) => createHandle(exports, "ghostty_selection_gesture_event_new", (slot) => exports.ghostty_selection_gesture_event_new(0, slot, type));
    this.events = { press: event(EventType.PRESS), drag: event(EventType.DRAG), release: event(EventType.RELEASE) };
  }

  /**
   * A primary-button press on `cell`. Returns the word or line a double or triple press selects, else null. `single`
   * is what a single press does (`GHOSTTY_SELECTION_GESTURE_EVENT_OPT_BEHAVIORS`): `'word'` selects the word under it
   * and extends its drag by word, as a touch's long press does (ADR-034 decision 4). Double and triple presses keep
   * Ghostty's word and line.
   */
  press(terminal: number, cell: ScreenCell, at: SurfacePoint, timeNs: bigint, repeat: RepeatClicks, single: GestureBehavior = 'cell'): ScreenRange | null {
    const event = this.events.press;
    this.setPosition(event, at);
    this.setScalar(event, EventOption.BEHAVIORS, sizeOf("GhosttySelectionGestureBehaviors"), (p) => {
      const memory = this.exports.memory;
      writeU32(memory, p + offsetOf("GhosttySelectionGestureBehaviors", "single_click"), GhosttySelectionGestureBehavior[single.toUpperCase() as Uppercase<GestureBehavior>]);
      writeU32(memory, p + offsetOf("GhosttySelectionGestureBehaviors", "double_click"), GhosttySelectionGestureBehavior.WORD);
      writeU32(memory, p + offsetOf("GhosttySelectionGestureBehaviors", "triple_click"), GhosttySelectionGestureBehavior.LINE);
    });
    this.setScalar(event, EventOption.TIME_NS, 8, (p) => new DataView(this.exports.memory.buffer).setBigUint64(p, timeNs, true));
    this.setScalar(event, EventOption.REPEAT_INTERVAL_NS, 8, (p) => new DataView(this.exports.memory.buffer).setBigUint64(p, repeat.intervalNs, true));
    this.setScalar(event, EventOption.REPEAT_DISTANCE, 8, (p) => new DataView(this.exports.memory.buffer).setFloat64(p, repeat.distance, true));
    return this.apply(terminal, event, cell);
  }

  /** The pointer moved to `cell` with the button held. Returns the selection from the press to here, or null. */
  drag(terminal: number, cell: ScreenCell, at: SurfacePoint, geometry: SurfaceGeometry, rectangle: boolean): ScreenRange | null {
    const event = this.events.drag;
    this.setPosition(event, at);
    this.setScalar(event, EventOption.GEOMETRY, sizeOf("GhosttySelectionGestureGeometry"), (p) => {
      const memory = this.exports.memory;
      writeU32(memory, p + offsetOf("GhosttySelectionGestureGeometry", "columns"), geometry.columns);
      writeU32(memory, p + offsetOf("GhosttySelectionGestureGeometry", "cell_width"), geometry.cellWidth);
      writeU32(memory, p + offsetOf("GhosttySelectionGestureGeometry", "padding_left"), 0);
      writeU32(memory, p + offsetOf("GhosttySelectionGestureGeometry", "screen_height"), geometry.height);
    });
    this.setScalar(event, EventOption.RECTANGLE, 1, (p) => writeU8(this.exports.memory, p, rectangle ? 1 : 0));
    return this.apply(terminal, event, cell);
  }

  /** The button was released over `cell`, or off the grid with null. Ends the drag; makes no selection. */
  release(terminal: number, cell: ScreenCell | null): void {
    this.apply(terminal, this.events.release, cell);
  }

  /** Whether the last drag reached the grid's edge and wants the viewport scrolled. */
  autoscroll(terminal: number): GestureAutoscroll {
    return autoscrollNames.get(this.read(terminal, GhosttySelectionGestureData.AUTOSCROLL, 4, readU32)) ?? "none";
  }

  /** Whether the current or last press moved off its cell, or crossed a cell's threshold. */
  dragged(terminal: number): boolean {
    return this.read(terminal, GhosttySelectionGestureData.DRAGGED, 1, readU8) !== 0;
  }

  /** Forget the click sequence, as when the program takes the mouse. */
  reset(terminal: number): void {
    this.exports.ghostty_selection_gesture_reset(this.handle, terminal);
  }

  /** Free the gesture, naming the terminal it last used, or 0 if that terminal is gone. */
  free(terminal: number): void {
    for (const event of Object.values(this.events)) this.exports.ghostty_selection_gesture_event_free(event);
    this.exports.ghostty_selection_gesture_free(this.handle, terminal);
  }

  private apply(terminal: number, event: number, cell: ScreenCell | null): ScreenRange | null {
    const exports = this.exports;
    return withMemory(exports, sizeOf("GhosttyGridRef"), (ref) => {
      const onScreen = cell !== null && writeRef(exports, terminal, cell, ref);
      check("ghostty_selection_gesture_event_set", exports.ghostty_selection_gesture_event_set(event, EventOption.REF, onScreen ? ref : 0));
      return produceRange(exports, terminal, "ghostty_selection_gesture_event", (out) => exports.ghostty_selection_gesture_event(this.handle, terminal, event, out));
    });
  }

  private setPosition(event: number, at: SurfacePoint): void {
    this.setScalar(event, EventOption.POSITION, sizeOf("GhosttySurfacePosition"), (p) => {
      const view = new DataView(this.exports.memory.buffer);
      view.setFloat64(p + offsetOf("GhosttySurfacePosition", "x"), at.x, true);
      view.setFloat64(p + offsetOf("GhosttySurfacePosition", "y"), at.y, true);
    });
  }

  private setScalar(event: number, option: number, size: number, fill: (pointer: number) => void): void {
    withMemory(this.exports, size, (pointer) => {
      fill(pointer);
      check("ghostty_selection_gesture_event_set", this.exports.ghostty_selection_gesture_event_set(event, option, pointer));
    });
  }

  private read(terminal: number, data: number, size: number, read: (memory: WebAssembly.Memory, pointer: number) => number): number {
    return withMemory(this.exports, size, (pointer) => {
      check("ghostty_selection_gesture_get", this.exports.ghostty_selection_gesture_get(this.handle, terminal, data, pointer));
      return read(this.exports.memory, pointer);
    });
  }
}
