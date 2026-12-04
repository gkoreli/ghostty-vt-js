/**
 * The overlay scrollbar: its shape on a surface and what a press on it means, as plain values. Both renderers draw
 * this shape and the terminal hit-tests the same one, so what is drawn is what is pressed.
 *
 * It overlays the cells, as Ghostty's scrollbar does by default (`scrollbar = system`, `src/config/Config.zig`: on
 * macOS "we only show scrollbars while actively scrolling or hovering the gutter"): it is drawn over the right edge
 * while it shows and fades after, takes no column and covers none once hidden. Units are the surface's CSS pixels;
 * a renderer on device pixels scales the boxes.
 */

/** A surface's size in CSS pixels. */
export interface SurfaceSize {
  readonly width: number;
  readonly height: number;
}

/** A rectangle in the surface's CSS pixels. */
export interface ScrollbarBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Where the viewport is: the rows it shows, the rows of history above them, and how many of those it is scrolled up. */
export interface ScrollPosition {
  readonly rows: number;
  readonly scrollback: number;
  /** Rows scrolled up from the bottom, 0 to `scrollback`; fractional while a smooth scroll is in flight. */
  readonly scrolledRows: number;
}

/** The scrollbar as drawn at full visibility; a renderer multiplies both alphas by the overlay's fade. */
export interface ScrollbarShape {
  readonly track: ScrollbarBox;
  readonly thumb: ScrollbarBox;
  readonly trackAlpha: number;
  readonly thumbAlpha: number;
  readonly scrollback: number;
}

/** What a press lands on. */
export type ScrollbarPart = 'thumb' | 'track';

const WIDTH = 8;
const INSET = 4;
const MIN_THUMB = 20;
const TRACK_ALPHA = 0.1;
const THUMB_ALPHA = 0.3;
const THUMB_ALPHA_SCROLLED = 0.5;

/** The scrollbar on `surface` for `position`, or null when there is no history to scroll. */
export function scrollbarShape(surface: SurfaceSize, position: ScrollPosition): ScrollbarShape | null {
  const { rows, scrollback } = position;
  if (scrollback <= 0) return null;
  const scrolledRows = clamp(position.scrolledRows, 0, scrollback);
  const x = surface.width - WIDTH - INSET;
  const trackHeight = Math.max(0, surface.height - INSET * 2);
  const thumbHeight = Math.min(trackHeight, Math.max(MIN_THUMB, (rows / (scrollback + rows)) * trackHeight));
  const thumbY = INSET + (trackHeight - thumbHeight) * (1 - scrolledRows / scrollback);
  return {
    track: { x, y: INSET, width: WIDTH, height: trackHeight },
    thumb: { x, y: thumbY, width: WIDTH, height: thumbHeight },
    trackAlpha: TRACK_ALPHA,
    thumbAlpha: scrolledRows > 0 ? THUMB_ALPHA_SCROLLED : THUMB_ALPHA,
    scrollback,
  };
}

/** The part a press at (`x`, `y`) lands on: the thumb, or the track for anywhere else in the scrollbar's column. */
export function scrollbarPartAt(shape: ScrollbarShape, x: number, y: number): ScrollbarPart | null {
  const { track, thumb } = shape;
  if (x < track.x || x > track.x + track.width) return null;
  return y >= thumb.y && y <= thumb.y + thumb.height ? 'thumb' : 'track';
}

/** Rows scrolled after a press on the track at `y`: its top shows the oldest history, its bottom the newest rows. */
export function scrolledRowsAtTrack(shape: ScrollbarShape, y: number): number {
  const fraction = shape.track.height > 0 ? 1 - (y - shape.track.y) / shape.track.height : 0;
  return clamp(Math.round(fraction * shape.scrollback), 0, shape.scrollback);
}

/**
 * Rows scrolled after the thumb is dragged `deltaY` pixels from where a drag began at `startRows`. Down is toward the
 * newest rows. A thumb that fills its track has no travel, and the drag moves nothing.
 */
export function scrolledRowsAfterDrag(shape: ScrollbarShape, startRows: number, deltaY: number): number {
  const travel = shape.track.height - shape.thumb.height;
  if (travel <= 0) return clamp(startRows, 0, shape.scrollback);
  return clamp(startRows + Math.round((-deltaY / travel) * shape.scrollback), 0, shape.scrollback);
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}
