// Shell integration (ADR-035): OSC 133 steps from the engine, the commands they make, prompt jumps and command
// output by the engine's own rules.
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { nextCommand, NO_COMMAND, type CommandState, type ShellStep } from "../src/domain/shell.ts";
import { Ghostty, type Terminal } from "../src/browser-terminal/ghostty.ts";
import { installEffects } from "../src/browser-terminal/vt/effects.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";
import { rangeText } from "../src/wasm/formatter.ts";
import { cursorAtPrompt, promptJump } from "../src/wasm/prompts.ts";
import { selectOutput } from "../src/wasm/selection.ts";
import { encodeSnapshot, trackContinuation } from "../src/wasm/snapshot.ts";

let ghostty: Ghostty;
beforeAll(async () => {
  const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
  ghostty = Ghostty.fromInstance({ exports: instance.exports });
});

const OSC = (body: string) => `\x1b]133;${body}\x07`;
/** One command as a shell with integration writes it: prompt, input, output, end. */
const command = (line: string, output: string, exit: number) => `${OSC("A")}$ ${OSC("B")}${line}\r\n${OSC("C")}${output}\r\n${OSC(`D;${exit}`)}`;

/** A terminal that records the steps the engine reports. */
function recording(cols = 40, rows = 6): { term: Terminal; steps: ShellStep[]; dispose: () => void } {
  const term = ghostty.createTerminal({ cols, rows, maxScrollback: 1000 });
  const steps: ShellStep[] = [];
  const effects = installEffects(ghostty.exports, term.handle, { onShellStep: (step) => steps.push(step) });
  return { term, steps, dispose: () => { effects.dispose(); term.free(); } };
}

describe("the steps", () => {
  test("each OSC 133 step arrives as a value, with the command line and exit code the shell sent", () => {
    const { term, steps, dispose } = recording();
    // C with cmdline_url (Ghostty's and kitty's encoding of the command line), D with an exit code; then a right prompt,
    // a continuation prompt, a negative exit code and a D without one.
    term.write(`${OSC("A")}$ ${OSC("B")}ls -la\r\n${OSC("C;cmdline_url=ls%20-la")}x\r\n${OSC("D;2")}`);
    term.write(`${OSC("P;k=r")}${OSC("P;k=c")}${OSC("C")}${OSC("D;-1")}${OSC("C")}${OSC("D")}`);
    expect(steps).toEqual([
      { kind: "prompt", prompt: "primary" },
      { kind: "input" },
      { kind: "output", commandLine: "ls -la" },
      { kind: "end", exitCode: 2, error: null },
      { kind: "prompt", prompt: "right" },
      { kind: "prompt", prompt: "continuation" },
      { kind: "output", commandLine: null },
      { kind: "end", exitCode: -1, error: null },
      { kind: "output", commandLine: null },
      { kind: "end", exitCode: null, error: null },
    ]);
    dispose();
  });

  test("a command line in bash's printf %q quoting, as kitty's scripts send it, arrives decoded; one the engine cannot decode arrives as null", () => {
    const { term, steps, dispose } = recording();
    // bash 5.2's printf %q of: echo 'a b' $HOME; ls -la; grep "x;y" f. The engine splits the options on ";" before it
    // decodes them, so the third has no decodable command line (terminal.h: "Empty ... if ... it couldn't be decoded").
    for (const quoted of ["echo\\ \\'a\\ b\\'\\ \\$HOME", "ls\\ -la", 'grep\\ \\"x\\;y\\"\\ f']) term.write(OSC(`C;cmdline=${quoted}`));
    expect(steps).toEqual([
      { kind: "output", commandLine: "echo 'a b' $HOME" },
      { kind: "output", commandLine: "ls -la" },
      { kind: "output", commandLine: null },
    ]);
    dispose();
  });
});

describe("the commands", () => {
  const feed = (steps: Array<[ShellStep, number]>) => {
    let state: CommandState = NO_COMMAND;
    const ended = [];
    for (const [step, time] of steps) {
      const next = nextCommand(state, step, time);
      state = next.state;
      if (next.ended) ended.push(next.ended);
    }
    return { state, ended };
  };
  test("a command runs from its output step to its end step", () => {
    const { ended, state } = feed([
      [{ kind: "prompt", prompt: "primary" }, 0],
      [{ kind: "input" }, 10],
      [{ kind: "output", commandLine: "make" }, 100],
      [{ kind: "prompt", prompt: "primary" }, 150],
      [{ kind: "end", exitCode: 2, error: "failed" }, 900],
    ]);
    expect(ended).toEqual([{ commandLine: "make", exitCode: 2, error: "failed", startedAt: 100, endedAt: 900 }]);
    expect(state).toEqual(NO_COMMAND);
  });
  test("an end with nothing running ends nothing: Enter on an empty line, or a cancel at the prompt", () => {
    expect(feed([[{ kind: "input" }, 0], [{ kind: "end", exitCode: 130, error: null }, 5]]).ended).toEqual([]);
  });
  test("an output step while one runs starts a new command; the one that never ended is not reported", () => {
    const { ended } = feed([
      [{ kind: "output", commandLine: "a" }, 1],
      [{ kind: "output", commandLine: "b" }, 2],
      [{ kind: "end", exitCode: 0, error: null }, 3],
      [{ kind: "end", exitCode: 0, error: null }, 4],
    ]);
    expect(ended).toEqual([{ commandLine: "b", exitCode: 0, error: null, startedAt: 2, endedAt: 3 }]);
  });
});

describe("prompts in the engine", () => {
  /** Six commands of three rows each, then a prompt: prompts on rows 0, 3, ..., 18; 19 rows, 6 on screen. */
  function history() {
    const term = ghostty.createTerminal({ cols: 40, rows: 6, maxScrollback: 1000 });
    trackContinuation(ghostty.exports, term.handle);
    for (let i = 0; i < 6; i++) term.write(command(`echo ${i}`, `out ${i}\r\nmore ${i}`, i % 2));
    term.write(`${OSC("A")}$ ${OSC("B")}`);
    return term;
  }

  test("a jump puts the previous prompt at the top, stops at the oldest, and forward past the last goes to the newest rows", () => {
    const term = history();
    const ex = ghostty.exports;
    expect(term.getScrollbackLength()).toBe(13);
    expect(promptJump(ex, term.handle, 13, -1)).toBe(12);
    expect(promptJump(ex, term.handle, 12, -1)).toBe(9);
    expect(promptJump(ex, term.handle, 12, -3)).toBe(3);
    expect(promptJump(ex, term.handle, 3, -10)).toBe(0);
    expect(promptJump(ex, term.handle, 6, 1)).toBe(9);
    expect(promptJump(ex, term.handle, 6, 10)).toBe(13);
    term.free();
  });

  test("the engine's viewport is back at the bottom after a jump", () => {
    const term = history();
    // At the bottom the screen shows rows 13 to 18, "out 4" first; left at the jump it would show "$ echo 3".
    expect(promptJump(ghostty.exports, term.handle, 13, -2)).toBe(9);
    expect(term.getLine(0)?.map((cell) => String.fromCodePoint(cell.codepoint || 32)).join("").trim()).toBe("out 4");
    term.free();
  });

  test("without prompt marks a jump stays where it is", () => {
    const term = ghostty.createTerminal({ cols: 40, rows: 6, maxScrollback: 1000 });
    for (let i = 0; i < 20; i++) term.write(`line ${i}\r\n`);
    expect(promptJump(ghostty.exports, term.handle, 5, -1)).toBe(5);
    term.free();
  });

  test("the cursor is at a prompt while the shell waits, not while a command runs, and not on the alternate screen", () => {
    const term = history();
    const ex = ghostty.exports;
    expect(cursorAtPrompt(ex, term.handle)).toBe(true);
    term.write(`make\r\n${OSC("C")}building\r\n`);
    expect(cursorAtPrompt(ex, term.handle)).toBe(false);
    term.write(`${OSC("D;0")}${OSC("A")}$ ${OSC("B")}`);
    expect(cursorAtPrompt(ex, term.handle)).toBe(true);
    term.write("\x1b[?1049h");
    expect(cursorAtPrompt(ex, term.handle)).toBe(false);
    term.free();
  });

  test("a command's output is what the engine selects for any row of it, and no prompt row is output", () => {
    const term = ghostty.createTerminal({ cols: 40, rows: 10, maxScrollback: 1000 });
    term.write(command("ls", "a.txt\r\nb.txt", 0));
    term.write(`${OSC("A")}$ ${OSC("B")}`);
    const ex = ghostty.exports;
    const output = selectOutput(ex, term.handle, { x: 0, y: 2 });
    expect(output && rangeText(ex, term.handle, output)).toBe("a.txt\nb.txt");
    expect(selectOutput(ex, term.handle, { x: 0, y: 0 })).toBeNull();
    term.free();
  });

  test("the marks survive a snapshot: the restored terminal jumps and knows its prompt the same", () => {
    const term = history();
    const ex = ghostty.exports;
    const { terminal: restored } = ghostty.restoreTerminal(encodeSnapshot(ex, term.handle));
    expect(cursorAtPrompt(ex, restored.handle)).toBe(true);
    expect([13, 12, 9].map((top) => promptJump(ex, restored.handle, top, -1))).toEqual([12, 9, 6]);
    term.free();
    restored.free();
  });
});
