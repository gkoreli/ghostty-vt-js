import { expect, test } from "bun:test";
import { createPrograms } from "../src/browser-terminal/gpu/core/programs.ts";

function driver(fail: "allocation" | "link" | "shader" | null = null) {
  let programs = 0,
    shaders = 0;
  const calls: string[] = [];
  const gl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    LINK_STATUS: 3,
    createProgram: () => ++programs,
    createShader: () => (++shaders === 3 && fail === "allocation" ? null : shaders),
    shaderSource() {},
    attachShader() {},
    compileShader: (id: number) => calls.push("compile " + id),
    linkProgram: (id: number) => calls.push("link " + id),
    getProgramParameter(id: number, field: number) {
      expect(field).toBe(3);
      calls.push("check " + id);
      return id !== 2 || !fail;
    },
    getProgramInfoLog: () => (fail === "link" ? "varying mismatch" : null),
    getShaderInfoLog: (id: number) => (fail === "shader" && id === 3 ? "bad vertex" : null),
    deleteProgram: (id: number) => calls.push("free program " + id),
    detachShader: (id: number, shader: number) => calls.push("detach " + id + "/" + shader),
    deleteShader: (id: number) => calls.push("free shader " + id),
  } as unknown as WebGL2RenderingContext;
  return { gl, calls };
}

test("both programs link before the first blocking query and only the programs remain", () => {
  const { gl, calls } = driver();
  expect(createPrograms(gl)).toEqual({ rect: 1, glyph: 2 });
  expect(calls).toEqual([
    "compile 1",
    "compile 2",
    "compile 3",
    "compile 4",
    "link 1",
    "link 2",
    "check 1",
    "check 2",
    "detach 1/1",
    "detach 1/2",
    "detach 2/3",
    "detach 2/4",
    "free shader 1",
    "free shader 2",
    "free shader 3",
    "free shader 4",
  ]);
});

test.each([
  ["allocation", "WebGL2 failed to create shader", 2],
  ["link", "varying mismatch", 4],
  ["shader", "bad vertex", 4],
] as const)("a %s failure reports the cause and releases both passes", (failure, diagnostic, count) => {
  const { gl, calls } = driver(failure);
  expect(() => createPrograms(gl)).toThrow(diagnostic);
  expect(calls.filter((call) => call.startsWith("free"))).toEqual([
    "free program 1",
    "free program 2",
    ...Array.from({ length: count }, (_, i) => "free shader " + (i + 1)),
  ]);
});
