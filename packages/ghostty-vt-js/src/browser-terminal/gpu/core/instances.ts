/**
 * Instance data for the GPU's quads, in the layout the vertex attributes read: 32-bit words, floats and packed integers
 * side by side. A list keeps its storage when it is cleared, so a row that is rebuilt every frame allocates nothing.
 */

import type { AtlasGlyph } from './glyph-atlas.ts';

/** x, y, width, height, color. */
export const RECT_WORDS = 5;
/** Signed surface position, two pairs of atlas texels, color and page metadata. */
export const GLYPH_WORDS = 6;

export class InstanceList {
  /** Words in use. */
  length = 0;
  words: Uint32Array<ArrayBuffer>;
  private floats: Float32Array<ArrayBuffer>;

  constructor(capacity: number = 64) {
    this.words = new Uint32Array(capacity);
    this.floats = new Float32Array(this.words.buffer);
  }

  clear(): void {
    this.length = 0;
  }

  rect(x: number, y: number, width: number, height: number, color: number): void {
    const at = this.extend(RECT_WORDS);
    const { floats } = this;
    floats[at] = x;
    floats[at + 1] = y;
    floats[at + 2] = width;
    floats[at + 3] = height;
    this.words[at + 4] = color;
  }

  glyph(x: number, y: number, glyph: AtlasGlyph, color: number): void {
    const at = this.extend(GLYPH_WORDS);
    const { floats, words } = this;
    // Bearings can be negative. Only the source rectangle is bounded by the 4096-texel page.
    floats[at] = x + glyph.offsetX;
    floats[at + 1] = y + glyph.offsetY;
    words[at + 2] = glyph.x | (glyph.y << 16);
    words[at + 3] = glyph.width | (glyph.height << 16);
    words[at + 4] = color;
    words[at + 5] = glyph.page | (glyph.colored ? 0x10000 : 0);
  }

  /** Room for `count` more words, and where they start. */
  private extend(count: number): number {
    const at = this.length;
    this.length = at + count;
    if (this.length > this.words.length) {
      const words = new Uint32Array(Math.max(this.length, this.words.length * 2));
      words.set(this.words);
      this.words = words;
      this.floats = new Float32Array(words.buffer);
    }
    return at;
  }
}

/** What one row adds to each of the frame's draw calls, kept until something it shows changes. */
export class RowInstances {
  readonly backgrounds = new InstanceList();
  readonly glyphs = new InstanceList();
  readonly foregrounds = new InstanceList();
  /** The atlas pages its glyphs are on. They must stay while the row is drawn from here. */
  readonly pages: number[] = [];

  // What it was built with besides its cells: the columns of the cursor (for the paint, and for ligatures) and of the
  // selection, -1 for none.
  private cursor = -1;
  private joinCursor = -1;
  private selectedFrom = -1;
  private selectedTo = -1;

  shows(cursor: number, joinCursor: number, selectedFrom: number, selectedTo: number): boolean {
    return this.cursor === cursor && this.joinCursor === joinCursor
      && this.selectedFrom === selectedFrom && this.selectedTo === selectedTo;
  }

  restart(cursor: number, joinCursor: number, selectedFrom: number, selectedTo: number): void {
    this.backgrounds.clear();
    this.glyphs.clear();
    this.foregrounds.clear();
    this.pages.length = 0;
    this.cursor = cursor;
    this.joinCursor = joinCursor;
    this.selectedFrom = selectedFrom;
    this.selectedTo = selectedTo;
  }
}
