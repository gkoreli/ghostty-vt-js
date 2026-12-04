/**
 * Touch gestures as values (ADR-034 decision 1). `nextTouch` turns one touch input (a finger down, its moves, up, a
 * cancel, or a clock tick) into the next state and the intents it makes; `flingStep` moves a fling one frame. Nothing
 * here reads a clock, sets a timer or touches the DOM: time comes in with every input, and the state says when it
 * next needs a tick.
 *
 * Positions are CSS pixels on screen (a touch event's clientX and clientY), so the thresholds are the physical
 * distances the platforms publish: one CSS pixel is one dp in Chrome on Android and one point in Safari on iOS.
 * Times are milliseconds. Scroll amounts have the wheel's sign: positive shows newer output, as a finger moving up
 * does.
 */

/** A finger's position on screen, in CSS pixels, and when it was there, in milliseconds. */
export interface TouchSample {
  readonly x: number;
  readonly y: number;
  readonly time: number;
}

/** One input to the gesture model. `finger` is the pointer's id; a move carries every sample since the last one. */
export type TouchInput =
  | { readonly type: 'down'; readonly finger: number; readonly at: TouchSample }
  | { readonly type: 'move'; readonly finger: number; readonly samples: readonly TouchSample[] }
  | { readonly type: 'up'; readonly finger: number; readonly at: TouchSample }
  | { readonly type: 'cancel'; readonly finger: number; readonly time: number }
  | { readonly type: 'tick'; readonly time: number };

/** What a gesture means, for the terminal to carry out. */
export type TouchIntent =
  /** A finger lifted where it went down, before the long press: a click. */
  | { readonly kind: 'tap'; readonly at: TouchSample }
  /** A finger moved: scroll by `pixels`, wheel sign, at its position. */
  | { readonly kind: 'pan'; readonly pixels: number; readonly at: TouchSample }
  /** A pan lifted while moving: keep scrolling from `velocity` pixels per millisecond, wheel sign. */
  | { readonly kind: 'fling'; readonly velocity: number; readonly at: TouchSample }
  /** A finger held still for the long press: select the word under `at`. */
  | { readonly kind: 'select-start'; readonly at: TouchSample }
  /** The finger after a long press moved: extend the selection to `at`. */
  | { readonly kind: 'select-move'; readonly at: TouchSample }
  /** The finger after a long press lifted, or the browser took it. */
  | { readonly kind: 'select-end'; readonly at: TouchSample }
  /** Two fingers spread (+1) or pinched (-1) one step. */
  | { readonly kind: 'zoom'; readonly steps: 1 | -1 };

interface Finger {
  readonly finger: number;
  readonly at: TouchSample;
}

/** Where a gesture is. A value: `nextTouch` returns a new one and never changes the one it was given. */
export type TouchState =
  | { readonly phase: 'idle' }
  /** A finger is down and has not moved past the slop. */
  | { readonly phase: 'pressed'; readonly finger: number; readonly start: TouchSample; readonly last: TouchSample }
  /** A finger moved past the slop; `recent` is its samples of the velocity horizon. */
  | { readonly phase: 'panning'; readonly finger: number; readonly last: TouchSample; readonly recent: readonly TouchSample[] }
  /** A finger is selecting, after a long press. */
  | { readonly phase: 'selecting'; readonly finger: number; readonly last: TouchSample }
  /** Two fingers are pinching; `span` is their distance at the last zoom step. */
  | { readonly phase: 'pinching'; readonly fingers: readonly [Finger, Finger]; readonly span: number }
  /** A pinch ended with fingers still down; they do nothing until all have lifted. */
  | { readonly phase: 'lifting'; readonly fingers: readonly number[] };

/** The state before any touch. */
export const IDLE: TouchState = { phase: 'idle' };

/** What one input did: the next state, the intents in order, and the time of the next tick it needs, if any. */
export interface TouchStep {
  readonly state: TouchState;
  readonly intents: readonly TouchIntent[];
  readonly wake: number | null;
}

/** The platforms' numbers (ADR-034 Context, Prior art). */
export const TouchRules = {
  /** How far a finger may move and still tap or long-press: Android's touch slop, 8 dp (`ViewConfiguration.java`). */
  slop: 8,
  /** How long a finger holds still for a long press: Android's default, 400 ms (`ViewConfiguration.java`). */
  longPressMs: 400,
  /** The samples a lift's velocity is measured over: Android's 100 ms horizon (`VelocityTracker.h`). */
  velocityHorizonMs: 100,
  /** A finger that rested this long before lifting has stopped (`ASSUME_POINTER_STOPPED_TIME`, `VelocityTracker.cpp`). */
  stoppedMs: 40,
  /** The slowest fling, and where a fling ends: Android's 50 dp/s, in pixels per millisecond. */
  minFlingVelocity: 0.05,
  /** The fastest fling: Android's 8000 dp/s, in pixels per millisecond. */
  maxFlingVelocity: 8,
  /** What a fling keeps of its velocity each millisecond: UIKit's normal deceleration rate. */
  deceleration: 0.998,
  /** The change of the fingers' distance that is one zoom step, as Termux's 0.9 and 1.1 (`TermuxTerminalViewClient.java`). */
  zoomStep: 0.1,
} as const;

/** The font sizes a pinch stays within: Termux's smallest, 4 dp, and Ghostty's largest, 255 (`src/Surface.zig`). */
export const PinchFontSize = { min: 4, max: 255 } as const;

/** The font size after `steps` zoom steps, one CSS pixel each, within {@link PinchFontSize}. */
export function pinchFontSize(size: number, steps: number): number {
  return Math.min(PinchFontSize.max, Math.max(PinchFontSize.min, size + steps));
}

const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

const step = (state: TouchState, intents: readonly TouchIntent[] = []): TouchStep => ({
  state,
  intents,
  wake: state.phase === 'pressed' ? state.start.time + TouchRules.longPressMs : null,
});

/** The samples of the velocity horizon before `time`, oldest first. */
function withinHorizon(samples: readonly TouchSample[], time: number): TouchSample[] {
  return samples.filter((sample) => sample.time >= time - TouchRules.velocityHorizonMs);
}

/**
 * A lift's velocity, wheel sign, in pixels per millisecond: the vertical distance over the samples of the horizon
 * before the last move, divided by their time. Zero when the finger rested before lifting, or when there is too little
 * to measure. As Android's `VelocityTracker`, the lift itself adds no sample: it reports the last known position
 * (`VelocityTracker.cpp` 321-329). Android fits the same samples with least squares; an even pan gives both the same
 * answer.
 */
export function liftVelocity(recent: readonly TouchSample[], lift: TouchSample): number {
  const moves = recent.filter((sample) => sample.time <= lift.time);
  const lastMove = moves[moves.length - 1];
  if (!lastMove || lift.time - lastMove.time > TouchRules.stoppedMs) return 0;
  const samples = withinHorizon(moves, lastMove.time);
  const first = samples[0];
  const last = samples[samples.length - 1];
  const elapsed = last.time - first.time;
  if (elapsed <= 0) return 0;
  return -(last.y - first.y) / elapsed;
}

/** The fling a lift starts, or null under the slowest fling. Capped at the fastest. */
function flingOf(recent: readonly TouchSample[], lift: TouchSample): TouchIntent | null {
  const velocity = liftVelocity(recent, lift);
  if (Math.abs(velocity) < TouchRules.minFlingVelocity) return null;
  const capped = Math.sign(velocity) * Math.min(Math.abs(velocity), TouchRules.maxFlingVelocity);
  return { kind: 'fling', velocity: capped, at: lift };
}

/** A pinch's next state and step after one of its fingers moved: at most one step per input, as Termux's. */
function pinchMoved(state: Extract<TouchState, { phase: 'pinching' }>, finger: number, at: TouchSample): TouchStep {
  const fingers = state.fingers.map((f) => (f.finger === finger ? { finger, at } : f)) as unknown as readonly [Finger, Finger];
  const span = distance(fingers[0].at, fingers[1].at);
  const ratio = state.span > 0 ? span / state.span : 1;
  if (ratio >= 1 + TouchRules.zoomStep) return step({ phase: 'pinching', fingers, span }, [{ kind: 'zoom', steps: 1 }]);
  if (ratio <= 1 - TouchRules.zoomStep) return step({ phase: 'pinching', fingers, span }, [{ kind: 'zoom', steps: -1 }]);
  return step({ ...state, fingers });
}

/** A long press is due by `time`. */
const longPressDue = (state: Extract<TouchState, { phase: 'pressed' }>, time: number) =>
  time >= state.start.time + TouchRules.longPressMs;

/** A finger moved to `sample`: the state and intents after it. */
function moved(state: TouchState, finger: number, sample: TouchSample): TouchStep {
  switch (state.phase) {
    case 'pressed': {
      if (finger !== state.finger) return step(state);
      if (longPressDue(state, sample.time)) {
        const selecting = { phase: 'selecting', finger, last: sample } as const;
        return step(selecting, [{ kind: 'select-start', at: state.start }, { kind: 'select-move', at: sample }]);
      }
      if (distance(state.start, sample) <= TouchRules.slop) return step({ ...state, last: sample });
      // Past the slop the finger pans, from where it went down, so the content stays under it.
      const recent = withinHorizon([state.start, sample], sample.time);
      return step({ phase: 'panning', finger, last: sample, recent }, [{ kind: 'pan', pixels: -(sample.y - state.start.y), at: sample }]);
    }
    case 'panning': {
      if (finger !== state.finger) return step(state);
      const recent = withinHorizon([...state.recent, sample], sample.time);
      return step({ phase: 'panning', finger, last: sample, recent }, [{ kind: 'pan', pixels: -(sample.y - state.last.y), at: sample }]);
    }
    case 'selecting':
      if (finger !== state.finger) return step(state);
      return step({ ...state, last: sample }, [{ kind: 'select-move', at: sample }]);
    case 'pinching':
      if (!state.fingers.some((f) => f.finger === finger)) return step(state);
      return pinchMoved(state, finger, sample);
    default:
      return step(state);
  }
}

/** Merge consecutive pans into one, and consecutive selection moves into the last, so a move with many coalesced samples
 * scrolls or extends once. */
function mergePans(intents: readonly TouchIntent[]): TouchIntent[] {
  const merged: TouchIntent[] = [];
  for (const intent of intents) {
    const previous = merged[merged.length - 1];
    if (intent.kind === 'pan' && previous?.kind === 'pan') merged[merged.length - 1] = { kind: 'pan', pixels: previous.pixels + intent.pixels, at: intent.at };
    else if (intent.kind === 'select-move' && previous?.kind === 'select-move') merged[merged.length - 1] = intent;
    else merged.push(intent);
  }
  return merged;
}

/** The gesture model: one input in, the next state, its intents and its next tick out. */
export function nextTouch(state: TouchState, input: TouchInput): TouchStep {
  switch (input.type) {
    case 'down': {
      if (state.phase === 'idle') return step({ phase: 'pressed', finger: input.finger, start: input.at, last: input.at });
      if (state.phase === 'pressed' || state.phase === 'panning') {
        // A second finger starts a pinch; whatever the first was doing ends without an intent.
        const first: Finger = { finger: state.finger, at: state.last };
        const second: Finger = { finger: input.finger, at: input.at };
        return step({ phase: 'pinching', fingers: [first, second], span: distance(first.at, second.at) });
      }
      if (state.phase === 'lifting') return step({ phase: 'lifting', fingers: [...state.fingers, input.finger] });
      // A third finger in a pinch is ignored, and so is a second finger while selecting, as Termux ignores a pinch
      // while it selects.
      return step(state);
    }
    case 'move': {
      let current: TouchStep = step(state);
      const intents: TouchIntent[] = [];
      for (const sample of input.samples) {
        current = moved(current.state, input.finger, sample);
        intents.push(...current.intents);
      }
      return { ...current, intents: mergePans(intents) };
    }
    case 'up': {
      switch (state.phase) {
        case 'pressed': {
          if (input.finger !== state.finger) return step(state);
          if (longPressDue(state, input.at.time)) {
            return step(IDLE, [{ kind: 'select-start', at: state.start }, { kind: 'select-end', at: input.at }]);
          }
          return step(IDLE, [{ kind: 'tap', at: input.at }]);
        }
        case 'panning': {
          if (input.finger !== state.finger) return step(state);
          const intents: TouchIntent[] = [];
          const pixels = -(input.at.y - state.last.y);
          if (pixels !== 0) intents.push({ kind: 'pan', pixels, at: input.at });
          const fling = flingOf(state.recent, input.at);
          if (fling) intents.push(fling);
          return step(IDLE, intents);
        }
        case 'selecting':
          if (input.finger !== state.finger) return step(state);
          return step(IDLE, [{ kind: 'select-end', at: input.at }]);
        case 'pinching': {
          if (!state.fingers.some((f) => f.finger === input.finger)) return step(state);
          return step({ phase: 'lifting', fingers: state.fingers.map((f) => f.finger).filter((f) => f !== input.finger) });
        }
        case 'lifting': {
          const fingers = state.fingers.filter((f) => f !== input.finger);
          return step(fingers.length === 0 ? IDLE : { phase: 'lifting', fingers });
        }
        default:
          return step(state);
      }
    }
    case 'cancel': {
      switch (state.phase) {
        case 'pressed':
        case 'panning':
          return step(input.finger === state.finger ? IDLE : state);
        case 'selecting':
          if (input.finger !== state.finger) return step(state);
          return step(IDLE, [{ kind: 'select-end', at: state.last }]);
        case 'pinching':
          if (!state.fingers.some((f) => f.finger === input.finger)) return step(state);
          return step({ phase: 'lifting', fingers: state.fingers.map((f) => f.finger).filter((f) => f !== input.finger) });
        case 'lifting': {
          const fingers = state.fingers.filter((f) => f !== input.finger);
          return step(fingers.length === 0 ? IDLE : { phase: 'lifting', fingers });
        }
        default:
          return step(state);
      }
    }
    case 'tick': {
      if (state.phase === 'pressed' && longPressDue(state, input.time)) {
        return step({ phase: 'selecting', finger: state.finger, last: state.last }, [{ kind: 'select-start', at: state.start }]);
      }
      return step(state);
    }
  }
}

/** A fling in flight: its velocity (pixels per millisecond, wheel sign), the time of its last frame, how far it has
 * gone and how far it may go. */
export interface Fling {
  readonly velocity: number;
  readonly time: number;
  readonly travelled: number;
  readonly limit: number;
}

/** A fling from a lift's velocity at `time`, which travels at most `limit` pixels. */
export function startFling(velocity: number, time: number, limit = Infinity): Fling {
  return { velocity, time, travelled: 0, limit };
}

/**
 * One frame of a fling at `time`: the pixels it moves since its last frame, and the fling after it, or null once it
 * is under the slowest fling or has gone its limit. The velocity decays by `deceleration` each millisecond, and the
 * pixels are its integral over the frame, so the distance does not depend on the frame rate.
 */
export function flingStep(fling: Fling, time: number): { readonly pixels: number; readonly fling: Fling | null } {
  const elapsed = Math.max(0, time - fling.time);
  const rate = TouchRules.deceleration;
  const kept = rate ** elapsed;
  let pixels = (fling.velocity * (kept - 1)) / Math.log(rate);
  const room = fling.limit - fling.travelled;
  if (Math.abs(pixels) >= room) {
    pixels = Math.sign(pixels) * room;
    return { pixels, fling: null };
  }
  const velocity = fling.velocity * kept;
  const next = { velocity, time, travelled: fling.travelled + Math.abs(pixels), limit: fling.limit };
  return { pixels, fling: Math.abs(velocity) < TouchRules.minFlingVelocity ? null : next };
}
