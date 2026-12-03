/**
 * The headless screen: what each output format makes of the same screen, what the render options change, and what
 * resize, reset and dispose do to it. Every expectation is the exact output.
 */

import { expect, test } from "bun:test";

import { createTerminalScreen, OutputFormat } from "../src/terminal-screen-emulator/index.ts";

const ESC = "\x1b";
const STYLED = `${ESC}[1;31mERROR${ESC}[0m: test\r\n${ESC}[32m\u2713${ESC}[0m pass\r\n`;

test("each format renders the same screen: text, ANSI that restores the styles, HTML with them", async () => {
  const screen = await createTerminalScreen({ columns: 80, rows: 24 });
  screen.write(STYLED);

  expect(screen.render(OutputFormat.PlainText)).toBe("ERROR: test\n\u2713 pass");
  expect(screen.render()).toBe("ERROR: test\n\u2713 pass");
  expect(screen.render(OutputFormat.AnsiEscapes)).toBe(
    `${ESC}[0m${ESC}[1m${ESC}[38;5;1mERROR${ESC}[0m: test\r\n${ESC}[0m${ESC}[38;5;2m\u2713${ESC}[0m pass`,
  );
  expect(screen.render(OutputFormat.Html)).toBe(
    '<div style="font-family: monospace; white-space: pre;">' +
      '<div style="display: inline;color: var(--vt-palette-1);font-weight: bold;">ERROR</div>: test\n' +
      '<div style="display: inline;color: var(--vt-palette-2);">&#10003;</div> pass</div>',
  );
  screen.dispose();
});

test("render options: soft wraps kept or joined, trailing spaces trimmed or kept", async () => {
  const screen = await createTerminalScreen({ columns: 10, rows: 4 });
  screen.write("abcdefghijKLM   \r\nx");

  expect(screen.render({ format: OutputFormat.PlainText })).toBe("abcdefghij\nKLM\nx");
  expect(screen.render({ format: OutputFormat.PlainText, unwrapSoftWraps: true })).toBe("abcdefghijKLM\nx");
  expect(screen.render({ format: OutputFormat.PlainText, trimTrailingWhitespace: false })).toBe("abcdefghij\nKLM   \nx");
  screen.dispose();
});

test("resize reflows a soft-wrapped line; reset clears the screen", async () => {
  const screen = await createTerminalScreen({ columns: 10, rows: 4 });
  screen.write("abcdefghijKLM\r\nx");
  screen.resize(20, 4);
  expect(screen.render(OutputFormat.PlainText)).toBe("abcdefghijKLM\nx");

  screen.reset();
  expect(screen.render(OutputFormat.PlainText)).toBe("");
  screen.dispose();
});

test("screens share one module but not their state, and a disposed screen refuses use", async () => {
  const one = await createTerminalScreen({ columns: 20, rows: 2 });
  const two = await createTerminalScreen({ columns: 20, rows: 2 });
  one.write("one");
  two.write("two");
  expect([one.render(), two.render()]).toEqual(["one", "two"]);

  one.dispose();
  one.dispose();
  expect(() => one.write("x")).toThrow("This TerminalScreen has been disposed");
  expect(two.render()).toBe("two");
  two.dispose();
});
