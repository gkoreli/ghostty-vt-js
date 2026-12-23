// A terminal's colors, and what a change of them does while a program runs: to what is drawn, asked for and reported.
import { beforeAll, expect, test } from "bun:test";

import { parseCssColor } from "../src/domain/color.ts";
import { themeOpacity, themeScheme } from "../src/domain/theme.ts";
import { loadEngine, type Engine, type HeadlessTerminal } from "../src/headless/index.ts";
import { Page, program } from "./session-network.ts";

let engine: Engine;
beforeAll(async () => { engine = await loadEngine(); });

const DARK = { background: "#101010", foreground: "#eeeeee" };
const LIGHT = { background: "#fafafa", foreground: "#111111" };

test.each([
  ["#abc", { r: 170, g: 187, b: 204, a: 1 }],
  ["#ABCF", { r: 170, g: 187, b: 204, a: 1 }],
  ["#a0b0c0", { r: 160, g: 176, b: 192, a: 1 }],
  ["#a0b0c000", { r: 160, g: 176, b: 192, a: 0 }],
  ["rgb(1, 2, 3)", { r: 1, g: 2, b: 3, a: 1 }],
  ["rgb(1 2 3 / 50%)", { r: 1, g: 2, b: 3, a: 0.5 }],
  [" rgba(1,2,3,.25) ", { r: 1, g: 2, b: 3, a: 0.25 }],
  ["rgb(300, 2, 3)", { r: 255, g: 2, b: 3, a: 1 }],
  ["transparent", { r: 0, g: 0, b: 0, a: 0 }],
  ["#12345", null], ["red", null], ["rgb(1, 2)", null], ["", null], [undefined, null],
] as const)("the CSS color %p", (color, value) => {
  expect(parseCssColor(color)).toEqual(value);
});

test("a transparent background has the scheme of its color, since programs are told that color", () => {
  expect([themeScheme({ background: "#ffffff00" }), themeOpacity({ background: "#ffffff00" })]).toEqual(["light", 0]);
  expect([themeScheme({}), themeOpacity({})]).toEqual(["dark", 1]);
  // A color that cannot be read is the default one, which covers the page.
  expect(themeOpacity({ background: "papayawhip" })).toBe(1);
});

function terminal(theme = DARK) {
  const replies: string[] = [];
  const screen = engine.createTerminal({ columns: 20, rows: 4, theme });
  screen.onReply((bytes) => { replies.push(new TextDecoder().decode(bytes)); });
  const asked = (query: string) => {
    replies.length = 0;
    screen.write(query);
    return replies.splice(0).join("");
  };
  return { screen, replies, asked };
}

const colors = (screen: HeadlessTerminal) => screen.colors();

test("a new theme is what is drawn and answered from then on, and what the program chose stays", () => {
  const { screen, asked } = terminal();
  screen.write("\x1b]10;#ff0000\x07text");
  screen.setTheme(LIGHT);
  expect(colors(screen)).toMatchObject({ background: "#fafafa", foreground: "#ff0000" });
  expect(asked("\x1b]11;?\x07")).toBe("\x1b]11;rgb:fafa/fafa/fafa\x07");
  expect(asked("\x1b[?996n")).toBe("\x1b[?997;2n");
  screen.write("\x1b]110\x07");
  expect(colors(screen).foreground).toBe("#111111");
  expect(screen.screen().lines[0]!.text).toBe("text");
});

test("a new theme outlives a reset and a restore", () => {
  const { screen } = terminal();
  screen.setTheme(LIGHT);
  screen.reset();
  expect(colors(screen).background).toBe("#fafafa");
  screen.restore(terminal().screen.snapshot());
  expect(colors(screen).background).toBe("#fafafa");
});

test("a program that asked for it hears of dark and light, and not of another dark", () => {
  const { screen, replies } = terminal();
  screen.setTheme(LIGHT);
  expect(replies).toEqual([]);
  screen.write("\x1b[?2031h");
  screen.setTheme({ ...LIGHT, background: "#ffffff" });
  expect(replies).toEqual([]);
  screen.setTheme(DARK);
  screen.setTheme(LIGHT);
  expect(replies).toEqual(["\x1b[?997;1n", "\x1b[?997;2n"]);
  screen.write("\x1b[?2031l");
  screen.setTheme(DARK);
  expect(replies).toHaveLength(2);
});

test("a session's program hears of its new theme once, whoever watches", async () => {
  const { host, got } = await program(false, { theme: DARK });
  for (const page of [new Page(host), new Page(host)]) {
    page.connect();
    page.settle();
  }
  host.ingest("\x1b[?2031h");
  host.setTheme(LIGHT);
  host.ingest("\x1b]11;?\x07");
  expect(got).toEqual(["\x1b[?997;2n", "\x1b]11;rgb:fafa/fafa/fafa\x07"]);
});
