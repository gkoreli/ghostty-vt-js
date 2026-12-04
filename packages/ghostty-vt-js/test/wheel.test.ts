// The wheel's rules (src/domain/wheel.ts), as Ghostty's scrollCallback decides them (ADR-032 decision 2).
import { describe, expect, test } from 'bun:test';
import { accumulateScroll, alternateScrollKeys, DeltaMode, wheelPixels, wheelRoute } from '../src/domain/wheel.ts';

describe('the route', () => {
  test('alternate screen, no mouse tracking, mode 1007: cursor keys', () => {
    expect(wheelRoute({ alternateScreen: true, mouseTracking: false, alternateScroll: true })).toBe('cursor-keys');
  });
  test('mouse tracking: reports, on either screen', () => {
    expect(wheelRoute({ alternateScreen: true, mouseTracking: true, alternateScroll: true })).toBe('mouse-reports');
    expect(wheelRoute({ alternateScreen: false, mouseTracking: true, alternateScroll: true })).toBe('mouse-reports');
  });
  test('otherwise the viewport, the alternate screen with mode 1007 off included', () => {
    expect(wheelRoute({ alternateScreen: false, mouseTracking: false, alternateScroll: true })).toBe('viewport');
    expect(wheelRoute({ alternateScreen: true, mouseTracking: false, alternateScroll: false })).toBe('viewport');
  });
});

test('a delta in pixels: a line is a cell, a page the screen', () => {
  expect(wheelPixels(100, DeltaMode.PIXEL, 17, 24)).toBe(100);
  expect(wheelPixels(3, DeltaMode.LINE, 17, 24)).toBe(51);
  expect(wheelPixels(-1, DeltaMode.PAGE, 17, 24)).toBe(-408);
});

describe('accumulation', () => {
  test('under a cell, nothing scrolls and everything is kept', () => {
    expect(accumulateScroll(0, 10, 17)).toEqual({ cells: 0, pending: 10 });
    expect(accumulateScroll(10, -16, 17)).toEqual({ cells: 0, pending: -6 });
  });
  test('past a cell, whole cells toward zero, the fraction kept', () => {
    expect(accumulateScroll(10, 10, 17)).toEqual({ cells: 1, pending: 3 });
    expect(accumulateScroll(0, 100, 17)).toEqual({ cells: 5, pending: 15 });
    expect(accumulateScroll(0, -100, 17)).toEqual({ cells: -5, pending: -15 });
  });
  test('ten trackpad events of 10 px move as far as one of 100 px', () => {
    let step = { cells: 0, pending: 0 };
    let cells = 0;
    for (let i = 0; i < 10; i++) {
      step = accumulateScroll(step.pending, 10, 17);
      cells += step.cells;
    }
    expect({ cells, pending: step.pending }).toEqual(accumulateScroll(0, 100, 17));
  });
  test('a cell of no size scrolls nothing', () => {
    expect(accumulateScroll(0, 100, 0)).toEqual({ cells: 0, pending: 100 });
  });
});

test("alternate scroll's cursor keys follow DECCKM, one per row", () => {
  expect(alternateScrollKeys(-2, false)).toBe('\x1b[A\x1b[A');
  expect(alternateScrollKeys(3, false)).toBe('\x1b[B\x1b[B\x1b[B');
  expect(alternateScrollKeys(-1, true)).toBe('\x1bOA');
  expect(alternateScrollKeys(2, true)).toBe('\x1bOB\x1bOB');
  expect(alternateScrollKeys(0, true)).toBe('');
});
