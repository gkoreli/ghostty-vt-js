/**
 * An input method's composition on screen (ADR-032 decision 3).
 *
 * - The textarea that receives keys and composition sits on the cursor's cell, so the operating system opens its
 *   candidate window there instead of at the terminal's corner.
 * - The preedit is drawn over the cursor as Ghostty draws it (`addPreeditCell`, `src/renderer/generic.zig`): each
 *   codepoint in its cells, in the screen's foreground, underlined, covering the cells beneath. Where it goes is
 *   `domain/preedit.ts`'s rule, with the engine's widths.
 *
 * Styles are set through the CSSOM, which a `style-src 'self'` policy allows.
 */

import { placePreedit, preeditCells } from '../domain/preedit.ts';

/** What the view reads from its terminal, each time it follows the cursor. */
export interface CompositionHost {
  /** The cursor's cell on the rows shown, or null when it is scrolled out of view. */
  cursorCell(): { readonly x: number; readonly y: number } | null;
  /** The grid in the root's CSS pixels: where cell (0, 0) starts, a cell's size, and the number of columns. */
  grid(): { readonly originX: number; readonly originY: number; readonly cellWidth: number; readonly cellHeight: number; readonly columns: number };
  /** The terminal's font. */
  font(): { readonly family: string; readonly size: number };
  /** The screen's default colors, as CSS colors. */
  colors(): { readonly foreground: string; readonly background: string };
  /** The cells a codepoint takes, from the engine's width table (`wasm/unicode.ts`). */
  codepointWidth(codepoint: number): number;
}

export class CompositionView {
  private readonly textarea: HTMLElement;
  private readonly host: CompositionHost;
  private readonly overlay: HTMLDivElement;
  private text: string | null = null;
  /** What the last `follow` drew, so a frame that changed nothing touches no style. */
  private drawn = '';

  constructor(root: HTMLElement, textarea: HTMLElement, host: CompositionHost) {
    this.textarea = textarea;
    this.host = host;
    this.overlay = document.createElement('div');
    this.overlay.setAttribute('aria-hidden', 'true');
    const style = this.overlay.style;
    style.position = 'absolute';
    style.display = 'none';
    style.pointerEvents = 'none';
    style.whiteSpace = 'pre';
    style.overflow = 'visible';
    root.appendChild(this.overlay);
  }

  /** Whether a preedit is shown. */
  get composing(): boolean {
    return this.text !== null;
  }

  /** The text being composed, or null when composition ends. */
  compose(text: string | null): void {
    this.text = text === null || text === '' ? null : text;
    this.follow();
  }

  /** Put the textarea and the preedit where the cursor is now. Called after every frame; cheap when nothing moved. */
  follow(): void {
    const cell = this.host.cursorCell();
    const grid = this.host.grid();
    const key = `${cell?.x},${cell?.y},${grid.originX},${grid.originY},${grid.cellWidth},${grid.cellHeight},${grid.columns},${this.text}`;
    if (key === this.drawn) return;
    this.drawn = key;

    if (cell) {
      this.textarea.style.left = `${grid.originX + cell.x * grid.cellWidth}px`;
      this.textarea.style.top = `${grid.originY + cell.y * grid.cellHeight}px`;
    }
    if (!cell || this.text === null) {
      this.overlay.style.display = 'none';
      this.overlay.replaceChildren();
      return;
    }

    const placement = placePreedit(preeditCells(this.text, (cp) => this.host.codepointWidth(cp)), cell.x, grid.columns);
    const font = this.host.font();
    const colors = this.host.colors();
    const style = this.overlay.style;
    style.left = `${grid.originX + placement.column * grid.cellWidth}px`;
    style.top = `${grid.originY + cell.y * grid.cellHeight}px`;
    style.height = `${grid.cellHeight}px`;
    style.lineHeight = `${grid.cellHeight}px`;
    style.fontFamily = font.family;
    style.fontSize = `${font.size}px`;
    style.color = colors.foreground;
    style.background = colors.background;
    style.display = 'flex';
    this.overlay.replaceChildren(
      ...placement.cells.map((preeditCell) => {
        const span = document.createElement('span');
        span.textContent = preeditCell.text;
        span.style.display = 'inline-block';
        span.style.width = `${(preeditCell.wide ? 2 : 1) * grid.cellWidth}px`;
        span.style.textDecoration = 'underline';
        return span;
      }),
    );
  }

  dispose(): void {
    this.overlay.remove();
  }
}
