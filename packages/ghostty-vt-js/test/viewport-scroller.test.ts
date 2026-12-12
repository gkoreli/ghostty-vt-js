// Where the viewport is in the scrollback (src/browser-terminal/viewport-scroller.ts), as output grows and erases it.
import { expect, test } from 'bun:test';
import { ViewportScroller } from '../src/browser-terminal/viewport-scroller.ts';

/** A scroller over a scrollback of `lines` and the positions it reported. */
function scroller(lines: { value: number }, duration = 0, onScroll?: () => void) {
  const reported: number[] = [];
  const scroll = new ViewportScroller({
    getScrollbackLength: () => lines.value,
    getRows: () => 24,
    getSmoothScrollDuration: () => duration,
    onScroll: (y) => { reported.push(y); onScroll?.(); },
    showScrollbar: () => {},
  });
  return { scroll, reported };
}

/** Drive the display clock without a browser, starting with frame handle zero. */
function withFrames(run: (tick: () => void, pending: () => number) => void) {
  const request = globalThis.requestAnimationFrame;
  const cancel = globalThis.cancelAnimationFrame;
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  globalThis.requestAnimationFrame = callback => { frames.set(id, callback); return id++; };
  globalThis.cancelAnimationFrame = handle => { frames.delete(handle); };
  try {
    run(() => {
      const batch = [...frames.values()];
      frames.clear();
      for (const callback of batch) callback(0);
    }, () => frames.size);
    expect(frames.size).toBe(0);
  } finally {
    globalThis.requestAnimationFrame = request;
    globalThis.cancelAnimationFrame = cancel;
  }
}

test('a short wheel animation settles within history in either direction', () => {
  withFrames((_, pending) => {
    for (const duration of [0, 1, 10, 1000 / 60, 17, NaN, Infinity]) {
      const { scroll, reported } = scroller({ value: 120 }, duration);
      scroll.smoothScrollTo(90);
      scroll.smoothScrollTo(130);
      scroll.smoothScrollTo(-10);
      expect(reported).toEqual([90, 120, 0]);
      expect(pending()).toBe(0);
    }
  });
});

test('a direct jump supersedes wheel scrolling even if it lands at the current position', () => {
  withFrames((tick, pending) => {
    const { scroll, reported } = scroller({ value: 120 }, 100);
    scroll.smoothScrollTo(90);
    expect(scroll.y).toBe(87.5);
    scroll.scrollToBottom();
    expect(pending()).toBe(0);
    tick();
    expect(reported).toEqual([87, 0]);
    scroll.smoothScrollTo(90);
    scroll.scrollToLine(scroll.y);
    expect(scroll.currentTarget).toBe(87.5);
  });
});

test('retargeting and anchoring steer one animation until it settles', () => {
  withFrames((tick, pending) => {
    const lines = { value: 120 };
    const { scroll } = scroller(lines, 100);
    scroll.smoothScrollTo(90);
    scroll.smoothScrollTo(scroll.currentTarget + 10);
    expect(scroll.y).toBe(87.5);
    expect(pending()).toBe(1);
    lines.value += 5;
    scroll.reanchor(scroll.y + 5);
    expect(scroll.currentTarget).toBe(105);
    for (let i = 0; i < 6; i++) tick();
    expect(scroll.y).toBe(105);
  });
});

test('a scroll listener can stop the animation before the next frame is requested', () => {
  withFrames(() => {
    const { scroll } = scroller({ value: 120 }, 100, () => scroll.cancelAnimation());
    scroll.smoothScrollTo(90);
    expect(scroll.currentTarget).toBe(scroll.y);
  });
});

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
