/**
 * What a program that asks the terminal about itself hears: tmux, vim and htop ask at startup. The engine encodes
 * every answer; the size and the color scheme come from us (vt/effects.ts, vt/reports.ts), the rest are libghostty-vt
 * 1.1's own defaults, pinned here so an engine release that changes them shows.
 */

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Ghostty, type Terminal } from "../src/engine/ghostty.ts";
import { installEffects, type EffectHandlers } from "../src/engine/vt/effects.ts";
import { colorSchemeOf } from "../src/domain/color.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";

let ghostty: Ghostty;
beforeAll(async () => {
  const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
  ghostty = Ghostty.fromInstance({ exports: instance.exports });
});

/** A terminal whose answers are collected: `after` returns what one action wrote back to the pty. */
function terminal(handlers: Omit<EffectHandlers, "onWritePty"> = {}): { term: Terminal; after(action: () => void): string[]; ask(query: string): string[] } {
  const term = ghostty.createTerminal({ cols: 80, rows: 24 });
  const answers: string[] = [];
  installEffects(ghostty.exports, term.handle, { ...handlers, onWritePty: (bytes) => answers.push(new TextDecoder("latin1").decode(bytes)) });
  const after = (action: () => void) => {
    answers.length = 0;
    action();
    return [...answers];
  };
  return { term, after, ask: (query) => after(() => term.write(query)) };
}

test("the engine answers device attributes, XTVERSION, DECRQM, XTGETTCAP and the kitty keyboard query itself", () => {
  const { ask } = terminal();
  expect(ask("\x1b[c")).toEqual(["\x1b[?62;22c"]);
  expect(ask("\x1b[>c")).toEqual(["\x1b[>1;0;0c"]);
  expect(ask("\x1b[=c")).toEqual(["\x1bP!|00000000\x1b\\"]);
  expect(ask("\x1b[>q")).toEqual(["\x1bP>|libghostty\x1b\\"]);
  expect(ask("\x1b[?2026$p")).toEqual(["\x1b[?2026;2$y"]);
  expect(ask("\x1bP+q524742\x1b\\")).toEqual(["\x1bP1+r524742=38\x1b\\"]);
  expect(ask("\x1b[?u")).toEqual(["\x1b[?0u"]);
  expect(ask("\x05")).toEqual([]);
});

test("the engine reports modifyOtherKeys through XTQMODKEYS and DECRQSS, including after a reset", () => {
  const { term, ask } = terminal();
  const reports = () => [term.modifyOtherKeysState2(), ...ask("\x1b[?4m"), ...ask("\x1bP$q>4m\x1b\\")];
  expect(reports()).toEqual([false, "\x1b[>4;1m", "\x1bP1$r>4;1m\x1b\\"]);
  term.write("\x1b[>4;2m");
  expect(reports()).toEqual([true, "\x1b[>4;2m", "\x1bP1$r>4;2m\x1b\\"]);
  term.write("\x1b[!p");
  expect(reports()).toEqual([false, "\x1b[>4;1m", "\x1bP1$r>4;1m\x1b\\"]);
});

test("the engine answers printer, user-defined key and keyboard status requests", () => {
  const { ask } = terminal();
  expect(ask("\x1b[?15n\x1b[?25n\x1b[?26n")).toEqual(["\x1b[?13n", "\x1b[?21n", "\x1b[?27;0n"]);
});

test("size queries answer with the grid and one cell in pixels, and mode 2048 hears every resize", () => {
  let size = { rows: 24, columns: 80, cellWidth: 9, cellHeight: 18 };
  const { term, after, ask } = terminal({ reportSize: () => size });
  term.resize(80, 24, { width: 9, height: 18 });

  expect(ask("\x1b[14t")).toEqual(["\x1b[4;432;720t"]);
  expect(ask("\x1b[16t")).toEqual(["\x1b[6;18;9t"]);
  expect(ask("\x1b[18t")).toEqual(["\x1b[8;24;80t"]);
  expect(ask("\x1b[19t")).toEqual(["\x1b[9;24;80t"]);
  expect(ask("\x1b[?2048h")).toEqual(["\x1b[48;24;80;432;720t"]);

  // The engine sends these itself, from the pixels resize gives it: a new grid, then the same grid at a new cell size.
  size = { rows: 30, columns: 100, cellWidth: 9, cellHeight: 18 };
  expect(after(() => term.resize(100, 30, { width: 9, height: 18 }))).toEqual(["\x1b[48;30;100;540;900t"]);
  expect(after(() => term.resize(100, 30, { width: 18, height: 36 }))).toEqual(["\x1b[48;30;100;1080;1800t"]);
  expect(after(() => term.resize(100, 30, { width: 18, height: 36 }))).toEqual([]);
});

test("DECCOLM cannot leave the native grid wider than its host or synthesize a resize report", () => {
  const size = { rows: 24, columns: 80, cellWidth: 9, cellHeight: 18 };
  const { term, ask, after } = terminal({ reportSize: () => size });
  term.resize(80, 24, { width: 9, height: 18 });
  expect(ask("\x1b[?2048h")).toEqual(["\x1b[48;24;80;432;720t"]);
  // Both private modes can be off by the time the parser returns.
  expect(ask("\x1b[?40h\x1b[?3h\x1b[?40l\x1b[?3l")).toEqual([]);
  term.beginFrame();
  expect(term.renderState.cols).toBe(80);
  term.endFrame();
  expect(ask("\x1b[120G\x1b[6n\x1b[18t")).toEqual(["\x1b[1;80R", "\x1b[8;24;80t"]);
  expect(after(() => term.resize(100, 24, { width: 9, height: 18 }))).toEqual(["\x1b[48;24;100;432;900t"]);
  expect(ask("\x1b[?40h\x1b[?3l")).toEqual([]);
  expect(ask("\x1b[120G\x1b[6n")).toEqual(["\x1b[1;100R"]);
});

test("without a size, size queries get no answer", () => {
  const { ask } = terminal({ reportSize: () => null });
  expect(ask("\x1b[18t")).toEqual([]);
});

test("CSI ? 996 n answers the scheme of the theme's background", () => {
  expect(terminal({ reportColorScheme: () => "dark" }).ask("\x1b[?996n")).toEqual(["\x1b[?997;1n"]);
  expect(terminal({ reportColorScheme: () => "light" }).ask("\x1b[?996n")).toEqual(["\x1b[?997;2n"]);
  expect(terminal().ask("\x1b[?996n")).toEqual([]);

  expect(colorSchemeOf({ r: 0x1e, g: 0x1e, b: 0x1e })).toBe("dark");
  expect(colorSchemeOf({ r: 0x80, g: 0x80, b: 0x80 })).toBe("dark");
  expect(colorSchemeOf({ r: 0xfd, g: 0xf6, b: 0xe3 })).toBe("light");
  expect(colorSchemeOf({ r: 0xff, g: 0xff, b: 0xff })).toBe("light");
});
