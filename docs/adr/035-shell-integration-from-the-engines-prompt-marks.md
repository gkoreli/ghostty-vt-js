# ADR-035: Shell integration from the engine's prompt marks

**Status:** Accepted, 2026-12-05

## Intent

A shell that marks its prompts with OSC 133 tells the terminal where each command starts, which rows are its output
and how it ended. Ghostty uses those marks to jump between prompts with a key, to select a command's output and to
close a terminal at a prompt without asking. libghostty-vt already parses the marks, keeps them on every row and cell,
reports each step and navigates by them. Our terminal exposed none of it. This ADR exposes it, and in doing so closes
one of the long-standing gaps people report in xterm.js
([xterm.js#5807 (supporting shell integration)](https://github.com/xtermjs/xterm.js/issues/5807)).

Four tenets hold for every decision below. They extend ADR-032's.

1. **The engine holds the marks.** It parses OSC 133, marks each cell as prompt, input or output, finds prompts and
   output, and carries the marks through scrolling, pruning, resizing and snapshots. We keep no list of markers.
2. **Ghostty's app decides what the library leaves open**: which keys jump, and where a jump lands. Each choice cites
   its source; we diverge only where a browser or a full-screen program forces it.
3. **Steps and commands are values.** `src/domain/shell.ts` has no engine, no DOM and no clock; the time of a step
   comes in with it. A headless terminal (ADR-033) reuses it unchanged.
4. **What real shells send is measured**, not assumed.

## Context

### What people ask for

[xterm.js#5807](https://github.com/xtermjs/xterm.js/issues/5807) was opened on 2026-04-12 by Per Bothner, author of the
semantic prompts proposal. He asks for the prompt, input and output properties to survive serialization, which rules
out markers and decorations, and suggests keeping them on each line, two bits per cell. In the thread:

- xterm.js's maintainer considers shell integration out of the library's scope, and notes that VS Code uses its own
  sequences (633) rather than OSC 133. He suggests building on markers, as VS Code does.
- Markers are kept in one unordered array, so mapping a large scrollback's lines to their markers is quadratic
  (Per Bothner), and xterm.js's per-cell `ExtendedAttrs` cannot be extended from an addon (jerch).

Every xterm.js application that wants command blocks builds them itself. VS Code's is the best known.

### What we have (1.4.0)

The engine has parsed OSC 133 in our terminal since 1.0.0, and snapshots have carried the marks since 1.3.0. Nothing
used them: no event reported a command, no API found a prompt, and Ctrl+Shift+Up reached the shell as `CSI 1;6A`
(measured in Chromium).

### What the engine provides at vt-1.0.2

- **Each step, as it happens.** `GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT` (`terminal.h` 2576) installs a
  `GhosttyTerminalSemanticPromptFn` (1596-1623). It is called once for each step: prompt start (A, or P with a prompt
  kind), input start (B), output start (C) and command end (D). It is called after the screen is updated, never for a
  malformed sequence, and a repeated prompt start is harmless. The step (`GhosttyTerminalSemanticPrompt`, 1538-1594,
  a frozen layout) carries the prompt kind (primary, right, continuation, secondary; 1517-1536), the decoded command
  line on C, and the exit code and error text on D. The command line is "Empty ... if the shell didn't send one or it
  couldn't be decoded" (1583-1587). Fields announced for later: a command id and a prompt redraw flag.
- **Marks on rows and cells.** `GHOSTTY_CELL_DATA_SEMANTIC_CONTENT` (`screen.h` 224) says whether a cell is output,
  input or prompt (141-147); `GHOSTTY_ROW_DATA_SEMANTIC_PROMPT` (316) says whether a row starts a prompt or continues
  one (257-260).
- **Navigation by prompt.** `GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA_PROMPT` (`terminal.h` 124-134) moves the viewport
  by a signed number of prompts from its top row.
- **Whether the cursor is at a prompt.** `GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT` (3049-3057): true while the shell
  waits for input, false while a command runs and on the alternate screen.
- **A command's output.** `ghostty_terminal_select_output` (`selection.h` 872-901) gives the range of the output that
  contains a cell. `GhosttyTerminalSelectLineOptions.semantic_prompt_boundary` (236) stops a line selection at a prompt.
- **Not in the C API:** the prompt's click mode (`cl=`, `click_events`), so Ghostty's `cursor-click-to-move`
  (`src/config/Config.zig` 912-924; `maybePromptClick`, `src/Surface.zig` 4303-4420) cannot be built on it. The
  formatter has no option for the marks, so a VT replay carries none.

### What Ghostty's app does with the marks

- **`jump_to_prompt`** (`src/input/Binding.zig` 510-515; `src/Surface.zig` 5432-5436). Bound to Ctrl+Shift+Up and Down
  outside macOS (`Config.zig` 7000-7010). On macOS it is bound to Cmd+Shift+Up and Down (7218-7228) and to Cmd+Up and
  Down, which "matches Terminal.app" (7337-7347). The keys never reach the program.
- **Closing without a question at a prompt**: `needsConfirmQuit` asks `cursorIsAtPrompt` (`Surface.zig` 995-1010).
- **Links stop at a prompt** (`Surface.zig` 4496-4502).
- **`notify-on-command-finish`**: never, when unfocused, or always, for commands longer than 5 s (`Config.zig`
  1197-1265, new in Ghostty 1.3.0).
- **Shell integration injection** for bash, zsh, fish, elvish and nushell (`Config.zig` 2922-2946;
  `src/termio/shell_integration.zig`), which is what makes a shell send the marks at all.

Ghostty draws no decorations for commands.

### What real shells send

We measured bash 5.2.15 and zsh 5.9 on Linux. Ghostty's own scripts at vt-1.0.2 were loaded the way
`src/termio/shell_integration.zig` loads them: bash as `bash --posix` with `ENV` and `GHOSTTY_BASH_INJECT`, zsh with
`ZDOTDIR`. Each shell ran in a PTY, its output went to the engine, and the steps the engine reported were recorded:

| | bash | zsh |
|---|---|---|
| A command | A, P;k=i, B, C, D;*status* | A;cl=line, B, C, D;*status* |
| Steps the engine reports per command | prompt, prompt, input, output, end | prompt, input, output, end |
| Exit codes of `true`, `false`, `sh -c 'exit 3'` | 0, 1, 3 | 0, 1, 3 |
| A continuation line (PS2) | P;k=s, B: a secondary prompt | the same |
| Ctrl+C at the prompt | D;130 with no C | D with no C and no status |
| The command line | not sent | not sent |
| Cursor at prompt: waiting / during `sleep 1` | true / false | true / false |

Jumping back from the bottom landed on every primary prompt row in turn and skipped the continuation row. A command's
`sleep 1` measured 1013 ms (bash) and 1005 ms (zsh) from its output step to its end.

None of Ghostty's scripts send the command line. kitty's do, as `133;C;cmdline=%q` with bash's `printf %q` quoting
(`shell-integration/bash/kitty.bash` 293). The engine decodes `cmdline=` by those quoting rules and `cmdline_url=` by
percent decoding (`src/terminal/osc/parsers/semantic_prompt.zig` 51-61). A command line with a `;` in it is not
decoded: `printf %q` writes `\;`, and the engine splits the options on `;` before it decodes them. `grep "x;y" f`
arrives as no command line (measured; a unit test holds it).

## Decisions

### 1. Steps and commands are domain values

`src/domain/shell.ts`:

- `ShellStep`: `{ kind: 'prompt', prompt: PromptKind }`, `{ kind: 'input' }`, `{ kind: 'output', commandLine }` or
  `{ kind: 'end', exitCode, error }`. `commandLine`, `exitCode` and `error` are null when the shell sent none.
- `Command`: `{ commandLine, exitCode, error, startedAt, endedAt }`.
- `nextCommand(state, step, time)` returns the next `CommandState` and the command a step ended, if any. An output
  step starts a command; one that was running and never ended is dropped. An end step ends the running command, and
  with nothing running it ends nothing, as after Ctrl+C at the prompt or Enter on an empty line. Prompt and input
  steps change nothing.

### 2. One adapter reads the engine's step

`src/browser-terminal/vt/shell.ts` reads a `GhosttyTerminalSemanticPrompt` from wasm memory into a `ShellStep`, copying
the strings before the callback returns. `installEffects` installs it with the other effects (ADR-032), as
`onShellStep`.

### 3. The browser terminal's API

```ts
term.onShellStep((step) => {});      // every step, as the engine reports it
term.onCommandEnd((command) => {});  // a command that ran and ended: its line, exit code and times
term.isAtPrompt();                   // GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT
term.scrollToPrompt(-1);             // back one prompt; +1 forward
term.selectOutput(row);              // select the output of the command at a buffer row; false if none
```

Rows count from the top of the scrollback, as the selection's do (ADR-031). The command state starts again when a
snapshot is restored.

### 4. Prompt jumps by the engine's navigation and Ghostty's keys

`promptJump` (`src/wasm/prompts.ts`) puts the engine's viewport at the browser's top row, moves it with
`DELTA_PROMPT`, reads the new top from `GHOSTTY_TERMINAL_DATA_SCROLLBAR` and puts the engine's viewport back at the
bottom, where the browser terminal keeps it between frames (ADR-031 decision 7). The browser terminal then scrolls
there. A jump past the last prompt goes to the bottom; without marks a jump stays where it is.

`boundAction` (`src/browser-terminal/keyboard.ts`) gives Ghostty's default keys: Ctrl+Shift+Up and Down, and on macOS
Cmd+Shift+Up and Down and Cmd+Up and Down. It runs after the application's custom key handler, which can take any key
first, and before the browser keeps its Cmd shortcuts on macOS (ADR-032 judgment call 4).

### 5. Reattach keeps the marks with a snapshot

A snapshot (ADR-032 decision 4) carries the marks: a restored terminal jumps to the same rows and knows its prompt
(unit-tested). A VT replay does not, because the formatter has no option for them.

### 6. Not now

- **Click to move the cursor at a prompt.** The C API does not expose the prompt's click mode.
- **Injecting shell integration.** Making a shell send the marks belongs to whoever starts the shell, as in Ghostty.
  The session host could do it later with Ghostty's scripts.
- **Links bounded by a prompt, and decorations** for commands. Ghostty draws none.
- **Notifications when a command finishes.** `onCommandEnd` gives an application what it needs to send one.
- **Headless events.** ADR-033's headless terminal will report the same `ShellStep` and `Command` values.

## Judgment calls

1. **The keys jump on the primary screen only.** Ghostty takes them everywhere. On the alternate screen there is no
   prompt to jump to, and full-screen programs bind the keys (micro selects to the start and end of the buffer with
   Ctrl+Shift+Up and Down, `internal/action/defaults_other.go` 29-30), so there the keys reach the program.
2. **A command is reported only when the shell reports its end.** A command whose end never comes (the shell skipped
   D) is dropped when the next one starts, and an end without a start reports nothing.
3. **`Command` carries no row ranges.** ADR-033 gives a command the ranges of its prompt, input and output. Rows move
   as history scrolls and is pruned, so a range kept in a value goes stale. The engine finds the output from any row
   of it on demand (`selectOutput`), so `Command` keeps only what does not move.
4. **Times are `Date.now()`** in the browser terminal. The domain takes any clock.
5. **A command line with `;` sent as `cmdline=` arrives as null.** This is the engine's decoding (see What real shells
   send), and the header allows it. `cmdline_url=` carries the same line.

## Consequences

- New API only; nothing existing changes shape.
- On the primary screen, Ctrl+Shift+Up and Down (Cmd+Shift+Up and Down and Cmd+Up and Down on macOS) no longer reach
  the program. A shell's line editor received `CSI 1;6A` and `CSI 1;6B` for them before.
- A shell sends marks only with shell integration loaded. Without it, every new method answers as if there were no
  prompts: `isAtPrompt()` is false, a jump stays put, `selectOutput` finds nothing.

## Alternatives considered

- **Markers in JavaScript**, as VS Code builds on xterm.js. They duplicate what the engine keeps per row and cell, are
  lost by any serialization that does not know them, and are a linear list.
- **Parsing OSC 133 ourselves** before the engine. The engine parses it already and marks the cells; a second parser
  could disagree with it.
- **VS Code's OSC 633.** Only VS Code's scripts send it, and the engine does not parse it. Shells with Ghostty's or
  kitty's integration send OSC 133.
- **Keeping the browser's viewport in the engine during a jump.** The browser terminal scrolls by its own anchor
  (ADR-031 decision 7); leaving the engine's viewport moved would desynchronize the two.

## References

- libghostty-vt 1.0.2: `include/ghostty/vt/terminal.h`, `screen.h`, `selection.h`;
  `src/terminal/osc/parsers/semantic_prompt.zig`.
- Ghostty at vt-1.0.2: `src/config/Config.zig`, `src/input/Binding.zig`, `src/Surface.zig`,
  `src/termio/shell_integration.zig`, `src/shell-integration/` (bash, zsh, fish, elvish, nushell).
- [Semantic prompts, OSC 133](https://gitlab.freedesktop.org/Per_Bothner/specifications/blob/master/proposals/semantic-prompts.md).
- [kitty's bash integration](https://github.com/kovidgoyal/kitty/blob/master/shell-integration/bash/kitty.bash).
- [xterm.js#5807 (supporting shell integration)](https://github.com/xtermjs/xterm.js/issues/5807).
- ADR-031 (selection rows and the viewport anchor), ADR-032 (effects, keys, snapshots), ADR-033 (headless terminals).
