// Where the viewport is in the scrollback (src/browser-terminal/viewport-scroller.ts), as output grows and erases it.
import { expect, test } from 'bun:test';
import { ViewportScroller } from '../src/browser-terminal/viewport-scroller.ts';

/** A scroller over a scrollback of `lines`, with smooth scrolling off, and the positions it reported. */
function scroller(lines: { value: number }) {
  const reported: number[] = [];
  const scroll = new ViewportScroller({
    getScrollbackLength: () => lines.value,
    getRows: () => 24,
    getSmoothScrollDuration: () => 0,
    onScroll: (y) => reported.push(y),
    showScrollbar: () => {},
  });
  return { scroll, reported };
}

test('output that grows the scrollback moves a scrolled-up viewport with it', () => {
  const lines = { value: 100 };
  const { scroll, reported } = scroller(lines);
  scroll.scrollToLine(40);
  lines.value = 103;
  scroll.reanchor(43);
  expect(scroll.y).toBe(43);
  expect(reported).toEqual([40, 43]);
});

test('at the live screen, the viewport stays there', () => {
  const lines = { value: 100 };
  const { scroll, reported } = scroller(lines);
  lines.value = 105;
  scroll.reanchor(5);
  expect(scroll.y).toBe(0);
  expect(reported).toEqual([]);
});

test('history erased to nothing (CSI 3 J, a reset) takes the viewport to the live screen', () => {
  const lines = { value: 173 };
  const { scroll, reported } = scroller(lines);
  scroll.scrollToLine(150);
  lines.value = 0;
  scroll.reanchor(0);
  expect(scroll.y).toBe(0);
  expect(scroll.scrolledUp).toBe(false);
  expect(reported).toEqual([150, 0]);
});

test('history shrunk below the viewport takes it to the top of what is left; rows still in it keep their place', () => {
  const lines = { value: 200 };
  const { scroll } = scroller(lines);
  scroll.scrollToLine(150);
  lines.value = 120;
  scroll.reanchor(150);
  expect(scroll.y).toBe(120);
  scroll.scrollToLine(50);
  lines.value = 100;
  scroll.reanchor(50);
  expect(scroll.y).toBe(50);
});
