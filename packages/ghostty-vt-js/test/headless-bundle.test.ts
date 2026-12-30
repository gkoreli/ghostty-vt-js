// What importing the headless terminal brings along (ADR-033, tenets 4 and 5): the engine's bindings and the domain,
// and no page, renderer, server or Node.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const src = join(import.meta.dir, "../src");

/** Every module a layer imports, by the first folder of its path in src, or the package it names. */
function importsOf(layer: string): { file: string; specifier: string; target: string }[] {
  return readdirSync(join(src, layer), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .flatMap((name) => {
      const file = join(src, layer, name);
      return [...readFileSync(file, "utf8").matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gm)].map(([, specifier]) => ({
        file: relative(src, file),
        specifier: specifier!,
        target: specifier!.startsWith(".") ? relative(src, join(dirname(file), specifier!)).split("/")[0]! : specifier!,
      }));
    });
}

test("each layer imports only itself and the layers under it", () => {
  const under: Record<string, readonly string[]> = {
    domain: [],
    wasm: ["domain"],
    engine: ["domain", "wasm"],
    headless: ["domain", "wasm", "engine"],
    "terminal-screen-emulator": ["domain", "wasm", "engine", "headless"],
    protocol: [],
    client: ["protocol"],
    server: ["domain", "wasm", "engine", "headless", "protocol"],
  };
  const upward = Object.entries(under).flatMap(([layer, allowed]) =>
    importsOf(layer).filter(({ target }) => target !== layer && !allowed.includes(target)).map(({ file, specifier }) => `${file}: ${specifier}`));
  expect(upward).toEqual([]);
});

async function bundle(source: string): Promise<{ inputs: string[]; code: string }> {
  const entry = join(src, "bundle-entry.ts");
  const result = await Bun.build({ entrypoints: [entry], files: { [entry]: source }, target: "browser", minify: true, metafile: true });
  if (!result.success) throw new AggregateError(result.logs);
  const code = await result.outputs[0]!.text();
  const inputs = Object.entries(result.metafile!.outputs).flatMap(([, output]) => Object.entries(output.inputs))
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0).map(([path]) => relative(src, join(process.cwd(), path)));
  return { inputs, code };
}

test("one coordinate reader can shed unrelated ABI types and layouts", async () => {
  const { code } = await bundle('export { readCoordinate } from "./wasm/point.ts";');
  // A small allowance for minifier changes. The combined size/offset tables alone cost over 10 kB.
  expect(code.length).toBeLessThan(512);
  expect(code).not.toContain("GhosttyTerminalMemoryUsage");
  expect(code).not.toContain("viewport_has_value");
});

test("a single terminal selector does not retain the other selectors or the loader", async () => {
  const { code } = await bundle('import * as TerminalData from "./wasm/abi/GhosttyTerminalData.ts"; export const cols = TerminalData.COLS;');
  expect(code.length).toBeLessThan(128);
  expect(code).not.toContain("SCROLLBACK_ROWS");
  expect(code).not.toContain("ghostty_terminal_vt_write");
});

test("a bundle of the headless terminal has nothing of the browser's and builds for one", async () => {
  const { inputs, code } = await bundle(`import { createHeadlessTerminal } from "./headless/index.ts"; console.log(await createHeadlessTerminal());`);
  expect(inputs).toContain("headless/terminal.ts");
  expect(inputs).toContain("engine/instance.ts");
  expect(inputs).toContain("engine/vt/screen-state.ts");
  expect(inputs).not.toContain("engine/ghostty.ts");
  for (const module of ["row-cells", "render-state", "history-row"]) {
    expect(inputs).not.toContain("engine/vt/" + module + ".ts");
  }
  expect(inputs.filter((path) => !/^(?:domain|wasm|engine|headless|bundle-entry)\b/.test(path))).toEqual([]);
  expect(code).not.toMatch(/\bdocument\b|\bwindow\b|requestAnimationFrame|getContext/);
  expect(code).not.toContain('GhosttyColorRgb:{kind:"struct"');
});

test.each(["cellsOf", "textOf", "text"])("a program that takes %s does not carry the terminal", async (name) => {
  const { inputs, code } = await bundle(`import { ${name} } from "./headless/index.ts"; console.log(${name});`);
  expect(inputs.filter((path) => /^(?:wasm|engine|headless)\b/.test(path))).toEqual([]);
  // Reading an existing screen must not initialize the line builder's default style.
  if (name !== "text") expect(code).not.toContain("Object.freeze");
});

test.each([
  ["init", "isInitialized"],
  ["browser-terminal", "isInitialized"],
  ["canvas", "isInitialized"],
  ["browser-terminal", "setGhosttyWasmUrl"],
  ["canvas", "setGhosttyWasmUrl"],
  ["browser-terminal", "EventEmitter"],
])("%s's %s imports without the engine or WASM loader", async (entry, value) => {
  const { inputs } = await bundle(`import { ${value} } from "./${entry}/index.ts"; console.log(${value});`);
  expect(inputs.filter((path) => /^(?:wasm|engine|headless)\b/.test(path))).toEqual([]);
});

test.each(["init", "browser-terminal", "canvas"])("%s can initialize before any renderer is imported", async entry => {
  const { inputs, code } = await bundle(`export { init } from "./${entry}/index.ts";`);
  expect(inputs).toContain("wasm/compile.ts");
  expect(inputs).toContain("browser-terminal/wasm-loader.ts");
  expect(inputs.filter(path => /^(?:engine|headless)\//.test(path))).toEqual([]);
  expect(inputs.some(path => /\/gpu\/|\/renderer\.ts$/.test(path))).toBe(false);
  // A preloaded terminal must still reject the wrong ABI.
  expect(code).toContain("ghostty_terminal_vt_write");
});

test("browser key handlers omit the keybind parser and the US keyboard's reverse index", async () => {
  const { inputs, code } = await bundle('export { keyOf, typedText } from "./engine/keys.ts";');
  expect(inputs).not.toContain("domain/input.ts");
  expect(code).not.toContain("arrow_up");
  expect(code).not.toContain("ArrowUp");
  expect(code).toContain("ARROW_UP");
});

test("a bundle of the session viewer has the protocol and nothing else", async () => {
  const { inputs, code } = await bundle(`import { SessionViewer } from "./protocol/index.ts"; console.log(new SessionViewer({ sessionId: "s", onTypingLost() {} }));`);
  expect(inputs).toContain("protocol/viewer.ts");
  expect(inputs.filter((path) => !/^(?:protocol|bundle-entry)\b/.test(path))).toEqual([]);
  expect(code).not.toMatch(/\bdocument\b|\bwindow\b|WebSocket/);
});

test("a bundle of the session client has the protocol and no terminal", async () => {
  const { inputs } = await bundle(`import { attachTerminal } from "./client/index.ts"; console.log(attachTerminal);`);
  expect(inputs).toContain("client/index.ts");
  expect(inputs.filter((path) => !/^(?:client|protocol|bundle-entry)\b/.test(path))).toEqual([]);
});

test.each(["browser-terminal", "canvas"])("%s draws the shared core without the programmatic screen or replay encoder", async entry => {
  const { inputs, code } = await bundle(`export { Terminal, init } from "./${entry}/index.ts";`);
  expect(inputs).toContain("headless/core.ts");
  expect(inputs).not.toContain("headless/terminal.ts");
  expect(inputs).not.toContain("headless/observe.ts");
  expect(inputs).not.toContain("headless/until.ts");
  expect(inputs).not.toContain("engine/vt/screen-lines.ts");
  expect(inputs).not.toContain("engine/vt/replay.ts");
  expect(inputs).not.toContain("engine/vt/replay-rows.ts");
  expect(inputs.some(path => path.startsWith("xterm/"))).toBe(false);
  expect(code).not.toContain(".ghostty_snapshot_encode(");
});
