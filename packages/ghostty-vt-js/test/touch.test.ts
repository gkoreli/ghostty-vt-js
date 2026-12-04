// The touch gesture model (src/domain/touch.ts), by the platforms' numbers (ADR-034 decision 1).
import { describe, expect, test } from 'bun:test';
import {
  flingStep,
  IDLE,
  liftVelocity,
  nextTouch,
  pinchFontSize,
  startFling,
  type TouchInput,
  type TouchIntent,
  type TouchState,
} from '../src/domain/touch.ts';
import { samplesOf } from '../src/browser-terminal/touch.ts';

const at = (x: number, y: number, time: number) => ({ x, y, time });
const down = (finger: number, x: number, y: number, time: number): TouchInput => ({ type: 'down', finger, at: at(x, y, time) });
const move = (finger: number, ...samples: Array<[number, number, number]>): TouchInput => ({ type: 'move', finger, samples: samples.map(([x, y, t]) => at(x, y, t)) });
const up = (finger: number, x: number, y: number, time: number): TouchInput => ({ type: 'up', finger, at: at(x, y, time) });
const tick = (time: number): TouchInput => ({ type: 'tick', time });

/** Feed inputs from the idle state; the intents of all of them, and the last step's state and wake. */
function run(...inputs: TouchInput[]): { intents: TouchIntent[]; state: TouchState; wake: number | null } {
  let state: TouchState = IDLE;
  let wake: number | null = null;
  const intents: TouchIntent[] = [];
  for (const input of inputs) {
    const next = nextTouch(state, input);
    state = next.state;
    wake = next.wake;
    intents.push(...next.intents);
  }
  return { intents, state, wake };
}

describe('a tap', () => {
  test('a finger that lifts within the slop and before the long press is a tap where it lifted', () => {
    expect(run(down(1, 100, 100, 0), move(1, [105, 106, 50]), up(1, 105, 106, 120)).intents).toEqual([{ kind: 'tap', at: at(105, 106, 120) }]);
  });
  test('the press asks for a tick at 400 ms, and no tick once it ended', () => {
    expect(run(down(1, 100, 100, 1000)).wake).toBe(1400);
    expect(run(down(1, 100, 100, 1000), up(1, 100, 100, 1100)).wake).toBeNull();
  });
  test('8 px is still within the slop; past it the finger pans', () => {
    expect(run(down(1, 0, 0, 0), move(1, [0, 8, 10]), up(1, 0, 8, 20)).intents).toEqual([{ kind: 'tap', at: at(0, 8, 20) }]);
    expect(run(down(1, 0, 0, 0), move(1, [0, 8.5, 10])).intents).toEqual([{ kind: 'pan', pixels: -8.5, at: at(0, 8.5, 10) }]);
  });
  test('a pan counts from where the finger went down, also after moves within the slop', () => {
    expect(run(down(1, 0, 0, 0), move(1, [0, 5, 10]), move(1, [0, 12, 20])).intents).toEqual([{ kind: 'pan', pixels: -12, at: at(0, 12, 20) }]);
  });
  test('the slop is a distance, either way', () => {
    expect(run(down(1, 0, 0, 0), move(1, [6, 6, 10])).intents).toEqual([{ kind: 'pan', pixels: -6, at: at(6, 6, 10) }]);
  });
});

describe('a long press', () => {
  test('a tick at 400 ms with the finger still selects at the press', () => {
    const { intents, state } = run(down(1, 50, 60, 0), move(1, [52, 61, 200]), tick(400));
    expect(intents).toEqual([{ kind: 'select-start', at: at(50, 60, 0) }]);
    expect(state.phase).toBe('selecting');
  });
  test('a tick before 400 ms does nothing', () => {
    expect(run(down(1, 50, 60, 0), tick(399)).intents).toEqual([]);
  });
  test('the finger after it extends the selection, the last sample of a move only, and lifting ends it', () => {
    const { intents, state } = run(down(1, 50, 60, 0), tick(400), move(1, [70, 60, 450], [90, 60, 460]), up(1, 90, 60, 500));
    expect(intents).toEqual([
      { kind: 'select-start', at: at(50, 60, 0) },
      { kind: 'select-move', at: at(90, 60, 460) },
      { kind: 'select-end', at: at(90, 60, 500) },
    ]);
    expect(state).toEqual(IDLE);
  });
  test('without a tick, the times decide: a lift at 400 ms or later is a long press, not a tap', () => {
    expect(run(down(1, 50, 60, 0), up(1, 50, 60, 400)).intents).toEqual([
      { kind: 'select-start', at: at(50, 60, 0) },
      { kind: 'select-end', at: at(50, 60, 400) },
    ]);
  });
  test('a late move is a long press first, then extends', () => {
    expect(run(down(1, 50, 60, 0), move(1, [80, 60, 450])).intents).toEqual([
      { kind: 'select-start', at: at(50, 60, 0) },
      { kind: 'select-move', at: at(80, 60, 450) },
    ]);
  });
  test('a finger that panned never long-presses', () => {
    expect(run(down(1, 0, 0, 0), move(1, [0, 20, 100]), tick(400)).intents).toEqual([{ kind: 'pan', pixels: -20, at: at(0, 20, 100) }]);
  });
  test('the browser taking the finger ends the selection where it was', () => {
    expect(run(down(1, 50, 60, 0), tick(400), move(1, [70, 60, 450]), { type: 'cancel', finger: 1, time: 460 }).intents.at(-1)).toEqual({ kind: 'select-end', at: at(70, 60, 450) });
  });
  test('a second finger while selecting is ignored', () => {
    const { intents, state } = run(down(1, 50, 60, 0), tick(400), down(2, 200, 60, 450), move(2, [250, 60, 460]), up(2, 250, 60, 470), up(1, 50, 60, 480));
    expect(intents.map((i) => i.kind)).toEqual(['select-start', 'select-end']);
    expect(state).toEqual(IDLE);
  });
});

describe('a pan', () => {
  test('scrolls by the finger from where it went down, wheel sign, and merges a move\'s samples', () => {
    const { intents } = run(down(1, 0, 100, 0), move(1, [0, 90, 16], [0, 80, 32]), move(1, [0, 85, 48]));
    expect(intents).toEqual([
      { kind: 'pan', pixels: 20, at: at(0, 80, 32) },
      { kind: 'pan', pixels: -5, at: at(0, 85, 48) },
    ]);
  });
  test('is vertical: a sideways move past the slop scrolls only its vertical part', () => {
    expect(run(down(1, 0, 0, 0), move(1, [30, 2, 16]), move(1, [60, 3, 32])).intents.map((i) => (i.kind === 'pan' ? i.pixels : null))).toEqual([-2, -1]);
  });
  test('a lift while moving flings at the velocity of the last 100 ms', () => {
    // 10 px every 10 ms upward: 1 px/ms, wheel sign positive.
    const samples: Array<[number, number, number]> = Array.from({ length: 20 }, (_, i) => [0, 500 - (i + 1) * 10, (i + 1) * 10]);
    const { intents } = run(down(1, 0, 500, 0), move(1, ...samples), up(1, 0, 300, 205));
    expect(intents.at(-1)).toEqual({ kind: 'fling', velocity: 1, at: at(0, 300, 205) });
  });
  test('a finger that rested more than 40 ms before lifting does not fling', () => {
    const { intents } = run(down(1, 0, 500, 0), move(1, [0, 400, 50], [0, 300, 100]), up(1, 0, 300, 141));
    expect(intents.some((i) => i.kind === 'fling')).toBe(false);
    expect(run(down(1, 0, 500, 0), move(1, [0, 400, 50], [0, 300, 100]), up(1, 0, 300, 140)).intents.at(-1)?.kind).toBe('fling');
  });
  test('under 50 px/s nothing flings; at it, it does', () => {
    // 4 px, then 5 px, over the last 100 ms: 0.04 and 0.05 px/ms.
    expect(run(down(1, 0, 0, 0), move(1, [0, 10, 100]), move(1, [0, 14, 200]), up(1, 0, 14, 200)).intents.some((i) => i.kind === 'fling')).toBe(false);
    expect(run(down(1, 0, 0, 0), move(1, [0, 10, 100]), move(1, [0, 15, 200]), up(1, 0, 15, 200)).intents.at(-1)).toEqual({ kind: 'fling', velocity: -0.05, at: at(0, 15, 200) });
  });
  test('the fastest fling is 8000 px/s', () => {
    const { intents } = run(down(1, 0, 1000, 0), move(1, [0, 900, 5], [0, 800, 10]), up(1, 0, 800, 10));
    expect(intents.at(-1)).toEqual({ kind: 'fling', velocity: 8, at: at(0, 800, 10) });
  });
  test('the velocity uses only the horizon: an early fast part does not count', () => {
    expect(liftVelocity([at(0, 1000, 0), at(0, 500, 50), at(0, 490, 200), at(0, 480, 250)], at(0, 470, 260))).toBe(0.2);
  });
  test('the lift adds no sample, as Android\'s: a lift 5 ms after the last move keeps its velocity', () => {
    expect(liftVelocity([at(0, 400, 100), at(0, 300, 200)], at(0, 300, 205))).toBe(1);
  });
  test('a cancel ends the pan with no fling', () => {
    expect(run(down(1, 0, 500, 0), move(1, [0, 400, 10], [0, 300, 20]), { type: 'cancel', finger: 1, time: 25 }).intents.map((i) => i.kind)).toEqual(['pan']);
  });
  test('another finger\'s moves are not this pan\'s', () => {
    expect(run(down(1, 0, 0, 0), move(1, [0, 20, 10]), move(7, [0, 90, 20])).intents).toHaveLength(1);
  });
});

describe('a pinch', () => {
  test('a second finger starts it, and each 10% of the fingers\' distance is one step from the last', () => {
    const { intents } = run(
      down(1, 100, 100, 0),
      down(2, 200, 100, 10),
      move(2, [209, 100, 20]), // 109: no step
      move(2, [210, 100, 30]), // 110: +1, distance 110 from now on
      move(2, [221, 100, 40]), // 121: +1 (110 × 1.1)
      move(2, [208, 100, 50]), // 108 < 108.9: -1
    );
    expect(intents).toEqual([{ kind: 'zoom', steps: 1 }, { kind: 'zoom', steps: 1 }, { kind: 'zoom', steps: -1 }]);
  });
  test('exactly 10% closer is one step in', () => {
    expect(run(down(1, 0, 0, 0), down(2, 100, 0, 10), move(2, [90, 0, 20])).intents).toEqual([{ kind: 'zoom', steps: -1 }]);
  });
  test('one step per input, however far the fingers moved', () => {
    expect(run(down(1, 0, 0, 0), down(2, 100, 0, 10), move(2, [200, 0, 20])).intents).toEqual([{ kind: 'zoom', steps: 1 }]);
  });
  test('it ends a pan, and makes no tap, long press or fling', () => {
    const { intents, state, wake } = run(down(1, 0, 0, 0), move(1, [0, 30, 10]), down(2, 100, 30, 20), tick(500), up(1, 0, 30, 600), up(2, 100, 30, 610));
    expect(intents.map((i) => i.kind)).toEqual(['pan']);
    expect(state).toEqual(IDLE);
    expect(wake).toBeNull();
  });
  test('fingers left after it do nothing until all have lifted', () => {
    const { intents, state } = run(down(1, 0, 0, 0), down(2, 100, 0, 10), up(1, 0, 0, 20), move(2, [100, 50, 30]), down(3, 50, 50, 40), up(2, 100, 50, 50), down(4, 60, 60, 55), up(4, 60, 60, 58), up(3, 50, 50, 60));
    expect(intents).toEqual([]);
    expect(state).toEqual(IDLE);
  });
  test('the next touch after it is a fresh press', () => {
    expect(run(down(1, 0, 0, 0), down(2, 100, 0, 10), up(1, 0, 0, 20), up(2, 100, 0, 30), down(4, 10, 10, 40), up(4, 10, 10, 50)).intents).toEqual([{ kind: 'tap', at: at(10, 10, 50) }]);
  });
  test('a step is one CSS pixel of font size, from 4 to 255', () => {
    expect(pinchFontSize(15, 1)).toBe(16);
    expect(pinchFontSize(15, -1)).toBe(14);
    expect(pinchFontSize(4, -1)).toBe(4);
    expect(pinchFontSize(255, 1)).toBe(255);
  });
});

describe('a fling', () => {
  test('decays by 0.998 per millisecond, and its frames add up to the same distance at any frame rate', () => {
    const travel = (frameMs: number) => {
      let fling = startFling(2, 0);
      let total = 0;
      for (let time = frameMs; time <= 300; time += frameMs) {
        const frame = flingStep(fling, time);
        total += frame.pixels;
        if (!frame.fling) break;
        fling = frame.fling;
      }
      return total;
    };
    // ∫ 2 × 0.998^t dt from 0 to 300 = 2 × (0.998^300 − 1) / ln 0.998.
    const expected = (2 * (0.998 ** 300 - 1)) / Math.log(0.998);
    expect(travel(10)).toBeCloseTo(expected, 9);
    expect(travel(15)).toBeCloseTo(expected, 9);
    expect(flingStep(startFling(2, 0), 100).fling?.velocity).toBeCloseTo(2 * 0.998 ** 100, 12);
  });
  test('ends under 50 px/s', () => {
    // 0.1 × 0.998^t < 0.05 from t = ln 0.5 / ln 0.998 ≈ 346.2 ms.
    expect(flingStep(startFling(0.1, 0), 346).fling).not.toBeNull();
    expect(flingStep(startFling(0.1, 0), 347).fling).toBeNull();
  });
  test('stops at its limit, with the last frame cut to it, either way', () => {
    const frame = flingStep(startFling(-5, 0, 30), 100);
    expect(frame.pixels).toBe(-30);
    expect(frame.fling).toBeNull();
    const first = flingStep(startFling(5, 0, 30), 5);
    expect(first.fling?.travelled).toBeCloseTo(first.pixels, 12);
    expect(flingStep(first.fling!, 100).pixels).toBeCloseTo(30 - first.pixels, 12);
  });
});

describe('the samples of a pointer event', () => {
  const event = (x: number, y: number, timeStamp: number) => ({ clientX: x, clientY: y, timeStamp });
  test('every coalesced event, in order, where the browser keeps them', () => {
    const moved = { ...event(30, 40, 20), getCoalescedEvents: () => [event(10, 20, 12), event(20, 30, 16), event(30, 40, 20)] };
    expect(samplesOf(moved)).toEqual([at(10, 20, 12), at(20, 30, 16), at(30, 40, 20)]);
  });
  test('the event itself where there are none, or no way to ask', () => {
    expect(samplesOf({ ...event(5, 6, 7), getCoalescedEvents: () => [] })).toEqual([at(5, 6, 7)]);
    expect(samplesOf(event(5, 6, 7))).toEqual([at(5, 6, 7)]);
  });
});
