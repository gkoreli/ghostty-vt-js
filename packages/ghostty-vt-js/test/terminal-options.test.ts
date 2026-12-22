// Every option a page gives the browser terminal is the terminal's (terminal.ts kept a list of keys, which dropped
// padding, lineHeight and macOptionIsMeta).
import { beforeAll, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Ghostty } from "../src/engine/ghostty.ts";
import type { ITerminalOptions } from "../src/browser-terminal/interfaces.ts";
import { Terminal } from "../src/browser-terminal/index.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";
import { headlessTerminal } from "./headless-terminal.ts";

let ghostty: Ghostty;
beforeAll(async () => {
  const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
  ghostty = Ghostty.fromInstance({ exports: instance.exports as never });
});

test("each option given is kept, defaults fill the rest", () => {
  const given = {
    padding: 0,
    lineHeight: 1.4,
    macOptionIsMeta: "left",
    graphemeWidthMethod: "legacy",
    focusReport: false,
    titleReport: true,
    scrollback: 500,
    linkSchemes: ["https"],
  } satisfies ITerminalOptions;
  const terminal = new Terminal({ ghostty, ...given });
  const options = terminal.options as Record<string, unknown>;
  for (const [key, value] of Object.entries(given)) expect([key, options[key]]).toEqual([key, value]);
  expect([options.cols, options.rows, options.fontSize]).toEqual([80, 24, 15]);
  expect("ghostty" in options).toBe(false);
});

test("a size no terminal can have is logged and changes nothing", async () => {
  const terminal = await headlessTerminal({ cols: 20, rows: 3 });
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const cols of [0, 1.5, 70_000]) {
      terminal.resize(cols, 3);
      expect([terminal.cols, terminal.rows]).toEqual([20, 3]);
    }
    expect(log).toHaveBeenCalledTimes(3);
  } finally {
    log.mockRestore();
    terminal.dispose();
  }
});
