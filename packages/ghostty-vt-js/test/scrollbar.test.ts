/**
 * The overlay scrollbar's shape and what a press on it means (src/domain/scrollbar.ts): the one geometry both renderers
 * draw and the terminal hit-tests.
 */
import { expect, test } from 'bun:test';

import { scrollbarPartAt, scrollbarShape, scrolledRowsAfterDrag, scrolledRowsAtTrack } from '../src/domain/scrollbar.ts';

const surface = { width: 700, height: 400 };

test('no history, no scrollbar', () => {
  expect(scrollbarShape(surface, { rows: 25, scrollback: 0, scrolledRows: 0 })).toBeNull();
});

test('the track hugs the right edge; the thumb is the viewport share of it, at the bottom when not scrolled', () => {
  const shape = scrollbarShape(surface, { rows: 25, scrollback: 75, scrolledRows: 0 })!;
  expect(shape.track).toEqual({ x: 688, y: 4, width: 8, height: 392 });
  expect(shape.thumb).toEqual({ x: 688, y: 4 + 392 - 98, width: 8, height: 98 });
  expect([shape.trackAlpha, shape.thumbAlpha]).toEqual([0.1, 0.3]);
});

test('scrolled to the top, the thumb is at the top and darker; a long history keeps a thumb of 20 px', () => {
  const top = scrollbarShape(surface, { rows: 25, scrollback: 75, scrolledRows: 75 })!;
  expect([top.thumb.y, top.thumbAlpha]).toEqual([4, 0.5]);
  const long = scrollbarShape(surface, { rows: 25, scrollback: 100_000, scrolledRows: 50_000 })!;
  expect(long.thumb.height).toBe(20);
  expect(long.thumb.y).toBe(4 + (392 - 20) / 2);
});

test('a scroll past either end is drawn at that end', () => {
  expect(scrollbarShape(surface, { rows: 25, scrollback: 75, scrolledRows: 90 })!.thumb.y).toBe(4);
  expect(scrollbarShape(surface, { rows: 25, scrollback: 75, scrolledRows: -3 })!.thumb.y).toBe(4 + 392 - 98);
});

test('a press in the scrollbar column is on the thumb or the track; anywhere else is not the scrollbar', () => {
  const shape = scrollbarShape(surface, { rows: 25, scrollback: 75, scrolledRows: 0 })!;
  expect(scrollbarPartAt(shape, 687, 350)).toBeNull();
  expect(scrollbarPartAt(shape, 697, 350)).toBeNull();
  expect(scrollbarPartAt(shape, 692, 350)).toBe('thumb');
  expect(scrollbarPartAt(shape, 692, 298)).toBe('thumb');
  expect(scrollbarPartAt(shape, 692, 297)).toBe('track');
  expect(scrollbarPartAt(shape, 688, 1)).toBe('track');
});

test('a press on the track scrolls to its place: top the oldest history, bottom the newest rows', () => {
  const shape = scrollbarShape(surface, { rows: 25, scrollback: 75, scrolledRows: 0 })!;
  expect([4, 200, 396, 0, 400].map((y) => scrolledRowsAtTrack(shape, y))).toEqual([75, 38, 0, 75, 0]);
});

test('dragging the thumb its whole travel crosses the whole history; a thumb that fills its track moves nothing', () => {
  const shape = scrollbarShape(surface, { rows: 25, scrollback: 75, scrolledRows: 75 })!;
  const travel = 392 - 98;
  expect(scrolledRowsAfterDrag(shape, 75, travel)).toBe(0);
  expect(scrolledRowsAfterDrag(shape, 75, travel / 3)).toBe(50);
  expect(scrolledRowsAfterDrag(shape, 0, -travel * 2)).toBe(75);
  const tiny = scrollbarShape({ width: 100, height: 26 }, { rows: 2, scrollback: 1, scrolledRows: 0 })!;
  expect(tiny.thumb.height).toBe(tiny.track.height);
  expect(scrolledRowsAfterDrag(tiny, 1, 50)).toBe(1);
});
