import { expect, test } from "bun:test";
import { watchHostSurface } from "../src/browser-terminal/host-surface.ts";

// Resize and visibility callbacks can race the animation callback that applies the latest geometry.
function scene(hidden: boolean, exercise: (host: Host) => void, layout?: () => void) {
  const page = Object.assign(new EventTarget(), { hidden });
  const root = { ownerDocument: page } as unknown as HTMLElement;
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  let notify!: ResizeObserverCallback;
  const initial = { width: 400, height: 200 };
  const events: unknown[] = [];
  const mocks = {
    window: {
      getComputedStyle: () => ({
        width: "400px",
        height: "200px",
        boxSizing: "content-box",
        paddingLeft: "",
        paddingRight: "",
        paddingTop: "",
        paddingBottom: "",
        borderLeftWidth: "",
        borderRightWidth: "",
        borderTopWidth: "",
        borderBottomWidth: "",
      }),
    },
    ResizeObserver: class {
      constructor(callback: ResizeObserverCallback) {
        notify = callback;
      }
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame(callback: FrameRequestCallback) {
      frames.set(next, callback);
      return next++;
    },
    cancelAnimationFrame(id: number) {
      frames.delete(id);
    },
  };
  const saved = Object.keys(mocks).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, mocks);
  let stop: (() => void) | undefined;
  try {
    stop = watchHostSurface(
      root,
      initial,
      () => events.push("suspend"),
      (box) => {
        layout?.();
        events.push(box);
      },
    );
    exercise({
      report(width, height = initial.height) {
        const entry = { contentBoxSize: [{ inlineSize: width, blockSize: height }] } as unknown as ResizeObserverEntry;
        notify([entry], {} as ResizeObserver);
      },
      hide(value) {
        page.hidden = value;
        page.dispatchEvent(new Event("visibilitychange"));
      },
      tick() {
        const batch = [...frames.values()];
        frames.clear();
        for (const run of batch) run(0);
        return events.splice(0);
      },
      queued: () => frames.size,
    });
  } finally {
    stop?.();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    expect(frames.size).toBe(0);
  }
}

interface Host {
  report(width: number, height?: number): void;
  hide(hidden: boolean): void;
  tick(): unknown[];
  queued(): number;
}

test("a failed layout never suppresses the next observation of that same box", () => {
  let attempts = 0;
  scene(
    false,
    ({ report, tick }) => {
      report(450);
      expect(tick).toThrow("unavailable");
      report(450);
      expect(tick()).toEqual([{ width: 450, height: 200 }]);
      report(450);
      expect(tick()).toEqual([]);
    },
    () => {
      if (++attempts === 1) throw new Error("unavailable");
    },
  );
  expect(attempts).toBe(2);
});

test("an observer confirmation leaves the surface alone and a real resize applies once", () => {
  scene(false, ({ report, queued, tick }) => {
    report(400);
    expect(queued()).toBe(0);
    report(450);
    report(400);
    expect(queued()).toBe(0);
    report(400, 200.125);
    report(400.125, 201);
    report(400.125, 201);
    expect(queued()).toBe(1);
    expect(tick()).toEqual([{ width: 400.125, height: 201 }]);
    report(400.125, 201);
    expect(queued()).toBe(0);
    report(401); // Stop before the scheduled layout.
  });
});

test("a suspended or initially hidden surface must be mounted even at its original size", () => {
  scene(false, ({ report, hide, tick }) => {
    report(402);
    hide(true);
    expect(tick()).toEqual(["suspend"]);
    hide(false);
    report(400);
    expect(tick()).toEqual([{ width: 400, height: 200 }]);
    report(400, 0);
    report(400);
    expect(tick()).toEqual(["suspend", { width: 400, height: 200 }]);
  });
  scene(true, ({ hide, tick }) => {
    hide(false);
    expect(tick()).toEqual([{ width: 400, height: 200 }]);
  });
});
