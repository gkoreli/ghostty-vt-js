import { expect, test } from "bun:test";
import { AtlasStorageError } from "../src/browser-terminal/gpu/core/atlas-texture.ts";
import { drawStagedFrame } from "../src/browser-terminal/gpu/core/staged-frame.ts";

// A batch can fail after the earlier glyphs have already reached the graphics process.
// Only a complete image may be copied to the browser's drawing buffer.
type Failure = "frame" | "color" | "incomplete" | "allocation" | "paint" | "out-of-memory" | "program" | "copy";
function staging(failure?: Failure) {
  const frame = {},
    color = {};
  const state = {
    read: null as object | null,
    draw: null as object | null,
    color: null as object | null,
    deleted: [] as object[],
    outputs: 0,
    started: 0,
    error: 0,
    pending: [] as number[],
  };
  const gl = {
    FRAMEBUFFER: 1,
    DRAW_FRAMEBUFFER: 2,
    FRAMEBUFFER_COMPLETE: 3,
    OUT_OF_MEMORY: 4,
    NO_ERROR: 0,
    RENDERBUFFER: 5,
    COLOR_ATTACHMENT0: 6,
    RGBA8: 7,
    COLOR_BUFFER_BIT: 8,
    NEAREST: 9,
    SCISSOR_TEST: 10,
    drawingBufferWidth: 123,
    drawingBufferHeight: 45,
    createFramebuffer: () => (failure === "frame" ? null : frame),
    createRenderbuffer: () => (failure === "color" ? null : color),
    bindFramebuffer(target: number, value: object | null) {
      state.draw = value;
      if (target === 1) state.read = value;
    },
    bindRenderbuffer(_target: number, value: object | null) {
      state.color = value;
    },
    renderbufferStorage(...args: number[]) {
      expect(args).toEqual([5, 7, 123, 45]);
      if (failure === "allocation") state.error = 4;
    },
    framebufferRenderbuffer(...args: unknown[]) {
      expect(args).toEqual([1, 6, 5, color]);
    },
    checkFramebufferStatus: () => (failure === "incomplete" ? 0 : 3),
    getError() {
      const error = state.error;
      state.error = state.pending.shift() ?? 0;
      return error;
    },
    disable: (cap: number) => expect(cap).toBe(10),
    deleteFramebuffer: (value: object) => state.deleted.push(value),
    deleteRenderbuffer: (value: object) => state.deleted.push(value),
    blitFramebuffer(...args: number[]) {
      expect(state.read).toBe(frame);
      expect(state.draw).toBeNull();
      expect(args).toEqual([0, 0, 123, 45, 0, 0, 123, 45, 8, 9]);
      if (failure === "copy") state.error = 4;
      else state.outputs++;
    },
  };
  const present = (during?: () => void) =>
    drawStagedFrame(gl as unknown as WebGL2RenderingContext, () => {
      state.started++;
      expect(state.draw).toBe(frame);
      during?.();
      if (failure === "paint") throw new AtlasStorageError("Scratch canvas lost");
      if (failure === "out-of-memory") state.error = 4;
      if (failure === "program") state.error = 0x502;
    });
  const checkReleased = () => {
    expect([state.read, state.draw, state.color, state.error]).toEqual([null, null, null, 0]);
    expect(state.deleted.includes(frame)).toBe(failure !== "frame");
    expect(state.deleted.includes(color)).toBe(failure !== "color");
    expect(new Set(state.deleted).size).toBe(state.deleted.length);
  };
  return { state, present, checkReleased };
}

test("a complete glyph frame reaches the canvas exactly once", () => {
  const { state, present, checkReleased } = staging();
  present();
  expect([state.started, state.outputs]).toEqual([1, 1]);
  checkReleased();
});

test.each(["frame", "color", "incomplete", "allocation", "paint", "out-of-memory", "copy"] as const)(
  "release partial GPU resources and withhold the incomplete image on %s",
  (failure) => {
    const { state, present, checkReleased } = staging(failure);
    expect(present).toThrow(AtlasStorageError);
    expect(state.outputs).toBe(0);
    expect(state.started).toBe(["paint", "out-of-memory", "copy"].includes(failure) ? 1 : 0);
    checkReleased();
  },
);

test("an invalid GL operation remains a programming error", () => {
  const { state, present, checkReleased } = staging("program");
  let issue: unknown;
  try {
    present();
  } catch (error) {
    issue = error;
  }
  expect(issue).toBeInstanceOf(Error);
  expect(issue).not.toBeInstanceOf(AtlasStorageError);
  expect(state.outputs).toBe(0);
  checkReleased();
});

test("a scratch failure after GL ran out of memory cannot spend the next frame's retry", () => {
  const { state, present } = staging();
  const lost = new AtlasStorageError("Scratch canvas lost after one batch");
  expect(() =>
    present(() => {
      state.error = 4;
      throw lost;
    }),
  ).toThrow(lost);
  expect(state.outputs).toBe(0);
  present();
  expect([state.started, state.outputs, state.error]).toEqual([2, 1, 0]);
});

test.each([
  [4, 0x502],
  [0x502, 4],
])("drain both flags and surface a GL programming error (%i, %i)", (first, second) => {
  const { state, present, checkReleased } = staging();
  let issue: unknown;
  try {
    present(() => {
      state.error = first;
      state.pending.push(second);
      throw new AtlasStorageError("Scratch canvas lost");
    });
  } catch (error) {
    issue = error;
  }
  expect(issue).toBeInstanceOf(Error);
  expect(issue).not.toBeInstanceOf(AtlasStorageError);
  expect(state.outputs).toBe(0);
  checkReleased();
});

test("preserve a programming exception even if the driver also reported storage pressure", () => {
  const { state, present, checkReleased } = staging();
  const issue = new TypeError("Draw contract violated");
  expect(() =>
    present(() => {
      state.error = 4;
      throw issue;
    }),
  ).toThrow(issue);
  checkReleased();
});
