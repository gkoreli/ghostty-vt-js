/**
 * OSC 9;4 progress: what the engine reports for each form a program sends, and what the terminal shows, which follows
 * the Ghostty app: every report until the next, and nothing after 15 seconds without one.
 */

import { afterEach, beforeAll, expect, jest, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Ghostty } from "../src/browser-terminal/ghostty.ts";
import { installEffects } from "../src/browser-terminal/vt/effects.ts";
import { PROGRESS_TIMEOUT_MS, ProgressIndicator, type TerminalProgress } from "../src/browser-terminal/vt/progress.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";

let ghostty: Ghostty;
beforeAll(async () => {
  const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
  ghostty = Ghostty.fromInstance({ exports: instance.exports });
});
afterEach(() => jest.useRealTimers());

test("the engine reports each OSC 9;4 form with its state and value", () => {
  const term = ghostty.createTerminal({ cols: 80, rows: 24 });
  const reports: TerminalProgress[] = [];
  const effects = installEffects(ghostty.exports, term.handle, { onProgressReport: (progress) => reports.push(progress) });
  const sent = (sequence: string) => {
    reports.length = 0;
    term.write(sequence);
    return [...reports];
  };
  expect(sent("\x1b]9;4;1;42\x07")).toEqual([{ state: "set", value: 42 }]);
  expect(sent("\x1b]9;4;1;5\x1b\\")).toEqual([{ state: "set", value: 5 }]);
  expect(sent("\x1b]9;4;1\x07")).toEqual([{ state: "set", value: 0 }]);
  expect(sent("\x1b]9;4;1;250\x07")).toEqual([{ state: "set", value: 100 }]);
  expect(sent("\x1b]9;4;2\x07")).toEqual([{ state: "error", value: null }]);
  expect(sent("\x1b]9;4;2;7\x07")).toEqual([{ state: "error", value: 7 }]);
  expect(sent("\x1b]9;4;3\x07")).toEqual([{ state: "indeterminate", value: null }]);
  expect(sent("\x1b]9;4;4;100\x07")).toEqual([{ state: "pause", value: 100 }]);
  expect(sent("\x1b]9;4;0\x07")).toEqual([{ state: "remove", value: null }]);
  expect(sent("\x1b]9;4;9\x07")).toEqual([]);
  expect(sent("progress 42%\r\n")).toEqual([]);
  effects.dispose();
  term.free();
});

test("progress shows until the next report, and ends 15 s after the last one", () => {
  jest.useFakeTimers();
  const changes: TerminalProgress[] = [];
  const indicator = new ProgressIndicator((progress) => changes.push(progress));

  indicator.report({ state: "remove", value: null }); // nothing shown yet: no change
  indicator.report({ state: "set", value: 10 });
  indicator.report({ state: "set", value: 10 }); // the same again: no change, but the 15 s start over
  jest.advanceTimersByTime(PROGRESS_TIMEOUT_MS - 1);
  indicator.report({ state: "pause", value: 10 });
  jest.advanceTimersByTime(PROGRESS_TIMEOUT_MS - 1);
  expect(indicator.current).toEqual({ state: "pause", value: 10 });
  jest.advanceTimersByTime(1);
  expect(indicator.current).toEqual({ state: "remove", value: null });

  indicator.report({ state: "indeterminate", value: null });
  indicator.report({ state: "remove", value: null });
  jest.advanceTimersByTime(PROGRESS_TIMEOUT_MS);

  expect(changes).toEqual([
    { state: "set", value: 10 },
    { state: "pause", value: 10 },
    { state: "remove", value: null },
    { state: "indeterminate", value: null },
    { state: "remove", value: null },
  ]);
});

test("clear removes what shows; dispose stops the timer silently", () => {
  jest.useFakeTimers();
  const changes: TerminalProgress[] = [];
  const indicator = new ProgressIndicator((progress) => changes.push(progress));
  indicator.report({ state: "error", value: 60 });
  indicator.clear();
  indicator.clear();
  indicator.report({ state: "set", value: 1 });
  indicator.dispose();
  jest.advanceTimersByTime(PROGRESS_TIMEOUT_MS);
  expect(changes).toEqual([
    { state: "error", value: 60 },
    { state: "remove", value: null },
    { state: "set", value: 1 },
  ]);
});
