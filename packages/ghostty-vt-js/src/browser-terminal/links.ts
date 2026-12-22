/**
 * Links as the terminal and its providers exchange them (`link-detector.ts`, `providers/`). None of these mirrors the
 * engine: a link is what the page makes of the text and the OSC 8 marks on it.
 */

/** Coordinate in the absolute terminal buffer (scrollback + viewport). */
export interface IBufferCellPosition {
  /** Column. */
  x: number;
  /** Absolute row (0 = oldest scrollback). */
  y: number;
}

/** Range across the absolute buffer. May span multiple lines. */
export interface IBufferRange {
  start: IBufferCellPosition;
  end: IBufferCellPosition;
}

/** A detected link surfaced to the consumer for click handling. */
export interface ILink {
  text: string;
  range: IBufferRange;
  activate(event: MouseEvent): void;
  hover?(isHovered: boolean): void;
  dispose?(): void;
}

/** Provider that emits links for a given row. */
export interface ILinkProvider {
  provideLinks(y: number, callback: (links: ILink[] | undefined) => void): void;
  dispose?(): void;
}
