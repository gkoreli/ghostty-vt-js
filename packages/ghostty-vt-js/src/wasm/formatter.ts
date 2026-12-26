/**
 * Ghostty's formatter over a terminal's active screen (`formatter.h`): plain text, VT sequences or HTML, of the whole
 * screen or of one range. The headless emulator renders and replays with it, and the browser terminal copies with it:
 * the text of a selection, unwrapped and trimmed, is what Ghostty puts on the clipboard (`guides/selection.md`,
 * "Copying it out").
 */

import {
  GhosttySelectionLayout,
  GHOSTTY_FORMATTER_EXTRA_PALETTE,
  GhosttyResult,
  GhosttyFormatterFormat,
  GhosttyFormatterOption,
  type GhosttyExports,
} from "./abi.ts";
import { createHandle, setScalar, withMemory } from "./conventions.ts";
import { readU32 } from "./memory.ts";
import { check } from "./result.ts";
import type { ScreenRange } from "../domain/screen-range.ts";
import { writeBytes, writeTo } from "./writer.ts";
import type { ClipboardContent } from "../domain/clipboard.ts";
import { writeRange } from "./selection.ts";

/** One format call: the `GHOSTTY_FORMATTER_OPT_*` values. */
export interface FormatRequest {
  /** `GhosttyFormatterFormat`: PLAIN, VT or HTML. */
  readonly format: (typeof GhosttyFormatterFormat)[keyof typeof GhosttyFormatterFormat];
  /** Join soft-wrapped rows into one line. */
  readonly unwrap: boolean;
  /** Drop trailing blanks. */
  readonly trim: boolean;
  /** `GHOSTTY_FORMATTER_EXTRA_*` bits: the state a VT replay carries besides the cells. 0 for none. */
  readonly extras?: number;
  /** Format only this range of the screen. */
  readonly range?: ScreenRange;
}

/** Format the whole screen or one range. A missing endpoint formats nothing. */
export function formatTerminal(exports: GhosttyExports, terminal: number, request: FormatRequest): string {
  let text = "";
  formatChunks(exports, terminal, request, chunk => { text += chunk; });
  return text;
}

/** Ghostty already emits UTF-8. Keep the bytes when a host will send or store them directly. */
export function formatTerminalBytes(ex: GhosttyExports, terminal: number, request: FormatRequest): Uint8Array {
  return withFormatter<Uint8Array | null>(ex, terminal, request, null, formatter =>
    writeBytes(ex, "ghostty_formatter_format", writer => ex.ghostty_formatter_format(formatter, writer))) ?? new Uint8Array();
}

/** Decode while Ghostty still owns the bytes. A callback can end inside a UTF-8 character. */
function formatChunks(ex: GhosttyExports, terminal: number, request: FormatRequest, append: (text: string) => void): boolean {
  return withFormatter(ex, terminal, request, false, formatter => {
    const decoder = new TextDecoder();
    writeTo(ex, "ghostty_formatter_format", writer => ex.ghostty_formatter_format(formatter, writer),
      bytes => append(decoder.decode(bytes, { stream: true })));
    const tail = decoder.decode();
    if (tail) append(tail);
    return true;
  });
}

/** Ask Ghostty whether a range would render any text, without copying the content into JS.
 * An invalid selection cannot prove a clean output area. */
export function rangeHasText(exports: GhosttyExports, terminal: number, range: ScreenRange): boolean {
  const request = { format: GhosttyFormatterFormat.PLAIN, unwrap: true, trim: true, range };
  return withFormatter(exports, terminal, request, true, formatter => withMemory(exports, 4, size => {
    const result = exports.ghostty_formatter_format_buf(formatter, 0, 0, size);
    if (result === GhosttyResult.OUT_OF_SPACE) return true;
    check("ghostty_formatter_format_buf", result);
    return readU32(exports.memory, size) !== 0;
  }));
}

function withFormatter<T>(exports: GhosttyExports, terminal: number, request: FormatRequest, invalid: T, read: (formatter: number) => T): T {
  const formatter = createHandle(exports, "ghostty_formatter_terminal_new", (slot) => exports.ghostty_formatter_terminal_new(0, slot, terminal));
  try {
    const set = (option: number, type: "u32" | "bool", value: number | boolean) =>
      setScalar(exports, "ghostty_formatter_set", type, value, (pointer) => exports.ghostty_formatter_set(formatter, option, pointer));
    set(GhosttyFormatterOption.EMIT, "u32", request.format);
    set(GhosttyFormatterOption.UNWRAP, "bool", request.unwrap);
    set(GhosttyFormatterOption.TRIM, "bool", request.trim);
    set(GhosttyFormatterOption.EXTRAS, "u32", request.extras ?? 0);
    const range = request.range;
    if (range) {
      // The formatter copies the selection; the copy holds until the terminal next changes, after this call.
      const selected = withMemory(exports, GhosttySelectionLayout.size, (pointer) => {
        if (!writeRange(exports, terminal, range, pointer)) return false;
        check("ghostty_formatter_set", exports.ghostty_formatter_set(formatter, GhosttyFormatterOption.SELECTION, pointer));
        return true;
      });
      if (!selected) return invalid;
    }
    return read(formatter);
  } finally {
    exports.ghostty_formatter_free(formatter);
  }
}

/** Read a range in formatter order. Return false when either endpoint cannot be resolved. */
export function readRangeText(ex: GhosttyExports, terminal: number, range: ScreenRange, append: (text: string) => void): boolean {
  return formatChunks(ex, terminal, { format: GhosttyFormatterFormat.PLAIN, unwrap: true, trim: true, range }, append);
}

/** A range's text as Ghostty copies it, with soft wraps joined and trailing blanks dropped. */
export function rangeText(exports: GhosttyExports, terminal: number, range: ScreenRange): string {
  let text = "";
  readRangeText(exports, terminal, range, chunk => { text += chunk; });
  return text;
}

/**
 * A range in both clipboard representations. Palette colors are CSS variables, so
 * the palette extra defines them in a `<style>` first: the HTML carries the terminal's colors wherever it is pasted,
 * as Ghostty's own copy passes its current palette to the formatter (`copySelectionToClipboards`, `src/Surface.zig`).
 */
export function selectionContents(exports: GhosttyExports, terminal: number, range: ScreenRange): ClipboardContent[] {
  const bytes = (format: FormatRequest["format"], extras = 0) =>
    formatTerminalBytes(exports, terminal, { format, unwrap: true, trim: true, extras, range });
  return [
    { mime: "text/plain", data: bytes(GhosttyFormatterFormat.PLAIN) },
    { mime: "text/html", data: bytes(GhosttyFormatterFormat.HTML, GHOSTTY_FORMATTER_EXTRA_PALETTE) },
  ];
}
