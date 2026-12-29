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
import { createHandle, withMemory } from "./conventions.ts";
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
  const formatter = new TerminalFormatter(ex, terminal, request);
  try { return formatter.stream(request.range, Infinity, append) ?? false; }
  finally { formatter.dispose(); }
}

const utf8 = new TextDecoder();

function streamText(ex: GhosttyExports, handle: number, append: (text: string, length: number) => void, limit = Infinity): boolean {
  let decoder: TextDecoder | undefined;
  let first = true;
  const complete = writeTo(ex, "ghostty_formatter_format", writer => ex.ghostty_formatter_format(handle, writer), bytes => {
    // ASCII ends a code point. A complete first chunk needs no streaming decoder.
    // Only the very beginning of the stream may consume a BOM.
    if (first && bytes[bytes.length - 1] < 128) append(utf8.decode(bytes), bytes.length);
    else {
      decoder ??= new TextDecoder("utf-8", { ignoreBOM: !first });
      append(decoder.decode(bytes, { stream: true }), bytes.length);
    }
    first = false;
  }, limit);
  if (!complete) return false;
  const tail = decoder?.decode();
  if (tail) append(tail, 0);
  return true;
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

/** formatter.h permits a configured formatter to follow its terminal across mutations.
 * A selection borrows cells and belongs to just one synchronous call. */
export class TerminalFormatter {
  private readonly ex: GhosttyExports;
  private readonly terminal: number;
  private readonly handle: number;

  constructor(ex: GhosttyExports, terminal: number, options: Omit<FormatRequest, "range">) {
    this.ex = ex;
    this.terminal = terminal;
    this.handle = createHandle(ex, "ghostty_formatter_terminal_new", slot => ex.ghostty_formatter_terminal_new(0, slot, terminal));
    try {
      // Two uint32_t values and two booleans. Stage them before a call can grow memory.
      withMemory(ex, 10, ptr => {
        const view = new DataView(ex.memory.buffer, ptr, 10);
        view.setUint32(0, options.format, true);
        view.setUint32(4, options.extras ?? 0, true);
        view.setUint8(8, +options.unwrap);
        view.setUint8(9, +options.trim);
        this.set(GhosttyFormatterOption.EMIT, ptr);
        this.set(GhosttyFormatterOption.EXTRAS, ptr + 4);
        this.set(GhosttyFormatterOption.UNWRAP, ptr + 8);
        this.set(GhosttyFormatterOption.TRIM, ptr + 9);
      });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private set(key: number, pointer: number): void {
    check("ghostty_formatter_set", this.ex.ghostty_formatter_set(this.handle, key, pointer));
  }

  read<T>(range: ScreenRange | undefined, missing: T, format: (handle: number) => T): T {
    if (!range) return format(this.handle);
    const selected = withMemory(this.ex, GhosttySelectionLayout.size, pointer => {
      if (!writeRange(this.ex, this.terminal, range, pointer)) return false;
      this.set(GhosttyFormatterOption.SELECTION, pointer);
      return true;
    });
    if (!selected) return missing;
    try { return format(this.handle); }
    finally { this.set(GhosttyFormatterOption.SELECTION, 0); }
  }

  /** Only a deliberate byte limit can end a valid selection early. */
  stream(range: ScreenRange | undefined, limit: number, append: (text: string, length: number) => void): boolean | undefined {
    return this.read<boolean | undefined>(range, undefined, handle => streamText(this.ex, handle, append, limit));
  }

  dispose(): void {
    this.ex.ghostty_formatter_free(this.handle);
  }
}

function withFormatter<T>(ex: GhosttyExports, terminal: number, request: FormatRequest, invalid: T, read: (formatter: number) => T): T {
  const formatter = new TerminalFormatter(ex, terminal, request);
  try { return formatter.read(request.range, invalid, read); }
  finally { formatter.dispose(); }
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
