# ADR-033: Headless terminals as primitives, for agents, servers and the browser

**Status:** Accepted in part, 2026-12-22 (proposed 2026-12-04). The terminal is built; the
[amendment](#amendment-2026-12-22-the-terminal-as-built) says how, and what is still open.

## Intent

A headless terminal is the engine without a screen to draw on: bytes in; the terminal's state, its events and its
answers out. Servers, command-line tools and AI agents use one to know what a program shows, and our session host uses
one to replay. This record makes it a module of its own with its own domain model, and makes the other surfaces of this
package (the session host, the MCP adapter and, in time, the browser terminal) compositions of its primitives.

Nothing in it is agent-specific. A supervisor of many terminals, a recorder, a CI log renderer and a session host are
each a few primitives put together. We build ours from the same public pieces anyone else gets.

Eight tenets hold for every decision below.

1. **The engine is the model.** libghostty-vt holds the terminal's state. JavaScript reads it when asked and keeps no
   copy that can drift, as ADR-031 decided for the selection.
2. **Values cross boundaries; handles never do.** What leaves the module is plain, JSON-safe data: a screen, a command,
   an event, a key. It travels through a socket, a worker, an MCP response, a database or a Durable Object unchanged.
   Handles and pointers stay inside.
3. **Primitives compose; products are compositions.** The module ships pieces: a terminal, its events, input encoders,
   conditions, snapshots. Sessions, watchers, recorders and agent tools are built from them, in this repository, the way
   a user would build them.
4. **Pay for what you import.** No module has side effects when it loads, and the engine loads once, when first needed.
   A program that only reads screens doesn't carry the recorder.
5. **It runs wherever JavaScript and WebAssembly run:** Node, Bun, browsers, workers and edge runtimes. The core imports
   nothing from `node:*`. The host supplies the engine's bytes, the clock and all I/O.
6. **Deterministic.** The same bytes, sizes and clock give the same screens and events. Time is an input, so tests and
   recordings replay exactly.
7. **Ghostty's rules.** Keys, mouse reports and pastes are encoded by the engine against the terminal's modes
   (ADR-032, tenets 1 and 2), whether a person or an agent sends them.
8. **Program output is untrusted.** Titles, status messages, notifications and clipboard requests are data from the
   program. Anything that leaves the terminal, such as a clipboard write or a notification, needs a policy the host
   supplies, and the default is no.

## Context

### What we have

As of `main` at `23f3581` (2026-12-04), after ADR-032's six decisions merged:

- `./terminal-screen-emulator`: `createTerminalScreen()` with `write`, `render` (plain text, HTML, ANSI), `replay`,
  `snapshot` and `engineVersion` (ADR-032, decision 4), `resize`, `reset` and `dispose`, in a 182-line wrapper
  (`emulator.ts`). It tracks input a write left unfinished and measures grapheme widths by default (ADR-032, decision
  6). The session host keeps its mirror in one and sends its snapshot to a client on the same engine version
  (`server/index.ts`); ghostty-mcp uses it for styled reads (ADR-025.1).
- It installs no effect callbacks. Nothing hears the title, the working directory, a bell, progress or a command
  finishing, and the engine's answers to a program's queries (`WRITE_PTY`) go nowhere.
- It has no cursor, modes, search, selection or input. Those exist only in the browser terminal, which wraps the engine
  a second time (`browser-terminal/ghostty.ts`, `vt/effects.ts`, `vt/mouse.ts`, the key encoder) over the same kernel
  (`src/wasm/`).
- Who answers a program's queries in a session depends on who is attached. Each interactive browser terminal answers
  through `onData` (the package's `AGENTS.md`, Sessions), the React adapter sends what `onData` emits as `input`
  (`react/index.tsx`), and the host writes every interactive client's input to the pty (`server/index.ts`, `mayAct`).
  By that path two interactive clients answer each query twice, and a session with no client, such as one an agent
  runs, never answers: a program that waits for its answer waits.
- `package.json` declares no `sideEffects`, so bundlers must assume every module has them.

### What people build on `@xterm/headless`

`@xterm/headless` had 4.4M npm downloads in the week of 2026-11-27 to 2026-12-03. Among its users:

- Gemini CLI (`packages/core`, `@xterm/headless` 5.5.0 next to node-pty) runs shell commands in a headless terminal.
  Its `terminalSerializer.ts` (546 lines) walks the buffer cell by cell through `getLine` and `getCell`, comparing
  attributes, to rebuild styled spans and the cursor.
- Tools that let agents drive terminal programs: badlogic/terminalcp, tui-use, ccmanager, pi-interactive-shell,
  termcast, and CodeSandbox's SDK.

They need the screen as data with its styles and cursor, a way to send keys by name, to know when a command finished
and how, and to wait for something to appear. xterm.js gives them a buffer to walk and leaves the rest to each of them.

### What the engine offers at vt-1.0.2

All of these are in the release module and the generated ABI (`src/wasm/abi.ts`):

- **Commands** (OSC 133). The `GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT` callback reports each step (prompt start, input
  start, output start, command end) with the command line and the exit code when the shell sends them.
  `GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT` says whether the cursor is at a prompt, and rows and cells carry their
  semantic content (`GHOSTTY_ROW_DATA_SEMANTIC_PROMPT`, `GHOSTTY_CELL_DATA_SEMANTIC_CONTENT`).
- **Program status** (OSC 7501). `GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS` reports the records a program keeps about
  itself (idle, working, done, blocked or error, with a kind, a message and progress), and `terminal.h` gives the
  rules for keeping them.
- **Other effects**: progress (OSC 9;4), desktop notifications (OSC 9 and 777, and kitty's protocol), the title, the
  working directory, the bell, clipboard writes and reads, and size and color-scheme queries. The browser terminal
  wires some of them (`docs/capabilities.md`).
- **Snapshots**: `ghostty_snapshot_encode*` and the decoder, the whole terminal state, restorable by the same engine
  version (ADR-032, decision 4 and judgment call 8).
- **Key, mouse, focus and paste encoders**, search, selection, the formatter, and row reads in one call
  (`ROW_DATA_CELLS_RAW`, `vt/row-cells.ts`).

The engine already knows what an agent, a supervisor or a recorder wants to know. What's missing is a module that says
it in values.

## Decisions

1. **A `./headless` entry point.** `src/headless/` holds the engine-backed primitives. `src/domain/` holds the values
   and the pure rules over them, which import nothing from the engine, as `screen-range.ts` and `wheel.ts` do today.
   `./headless` exports both. The session host, the MCP adapter and the browser terminal use them instead of wrapping
   the engine themselves.

2. **One vocabulary, as plain values** (`src/domain/`), one term per concept:
   - **Screen**: what the terminal shows at one moment. Its size; which screen is active, primary or alternate; the
     cursor (position, visibility, style, whether it is at a prompt); the title and working directory; and its rows,
     each with its text, whether it wraps, its semantic kind and its styled spans. The viewport by default, a range of
     scrollback on request. The existing `StyledTextLine`, `StyledTextSpan` and `TextAttributes` move here and keep
     their names.
   - **Point** and **ScreenRange**: a cell, and a range of cells in screen coordinates (ADR-031, decision 1).
   - **Command**: one command run at a prompt, from the OSC 133 steps. Its command line, the ranges of its prompt,
     input and output, its exit code, and when it started and ended.
   - **ProgramStatus**: one OSC 7501 record, kept by `terminal.h`'s rules.
   - **TerminalEvent**: a union, each event with the time it happened: output (the rows that changed), title, working
     directory, bell, progress, program status, command step, notification, clipboard request, screen switch, reset.
   - **Key**, **MouseAction** and **Paste**: input as values. A key has a W3C `code`, modifiers, text and an action
     (press, repeat, release). `parseKey("ctrl+shift+a")` reads Ghostty's `keybind` syntax (`src/input/Binding.zig`),
     so an agent names a key as a Ghostty user would. A mouse action names a cell, not a pixel.
   - **Snapshot**, **Replay** and **Recording**: the engine's own encoding of the whole state, for the same engine
     version only; VT bytes that rebuild the screen on any terminal (today's replay); and timestamped output with
     snapshots along the way (decision 8).

3. **`HeadlessTerminal`, the primitive.** A sketch. The [amendment](#amendment-2026-12-22-the-terminal-as-built) has the
   signatures it became:

   ```ts
   const term = await createHeadlessTerminal({ columns: 120, rows: 40, scrollback: 10_000, now: () => clock() });
   term.write(bytes);                          // output from the program
   term.screen();                              // a Screen
   term.screen({ scrollback: 200 });           // with 200 rows of history above the viewport
   term.on("command", (command) => {});        // typed events (decision 4)
   term.onReply((bytes) => pty.write(bytes));  // the engine's answers to the program's queries
   term.encode(parseKey("alt+b"));             // bytes for the pty, by the terminal's modes
   term.encode({ kind: "press", button: "left", at: { row: 3, column: 10 } });
   term.paste("make test\n");                  // bytes, or { refused: "unsafe" } (ADR-031)
   term.search("error");                       // ScreenRange[]
   term.text(range);                           // the formatter's copy text
   term.snapshot(); term.restore(snapshot);    // ADR-032, decision 4
   term.replay(); term.resize(80, 24); term.reset(); term.dispose();
   ```

   Input methods return bytes and never send them. The caller decides where they go; the terminal holds no pty.

4. **Events come from the engine's callbacks**, installed once per terminal handle by the rules in
   the package's `AGENTS.md` (Engine callbacks and WASM memory). Nothing is sniffed from the byte stream. A handler that writes to
   the terminal during a callback has its write queued until the current write returns, in order, so the parser is
   never re-entered (the same rules) and the headless terminal needs no asynchronous queue. Event times come from the `now`
   option (tenet 6).

5. **Waiting is a value too.** `until(term, condition, { timeout })` resolves when the condition holds, and rejects
   with the last Screen when the time runs out. Conditions are data built from pure predicates over Screens and
   events: text or a pattern on the screen, a command that ended (with which exit code), the cursor at a prompt, a
   program status state, the alternate screen entered or left, no output for a given time. A test, a supervisor and an
   agent's tool use the same conditions, and `src/domain/` tests each without the engine.

6. **One answerer per session.** In a session the host's headless terminal answers the program's queries, and attached
   clients don't. The browser terminal gains an option that leaves answering to its host, and the React adapter sets
   it; a client that doesn't set it keeps answering as it does today. The host answers size reports from the decided
   geometry and the cell pixels in the deciding client's proposal, and the color-scheme query from the session's
   theme. This amends ADR-027: the host already decides the geometry, and now it also answers for the terminal.

7. **Composites live in the package, built only from public primitives.** `TerminalSessionHost` keeps its mirror in a
   `HeadlessTerminal` and passes the events of decision 4 to its owner. A `Watch` turns events into what a supervisor
   wants to hear: commands that ended, status records, bells, idle time. `diff(a, b)` says which rows of two Screens
   differ. Each sits in its own module, so tenet 4 holds.

8. **Recordings come after the primitives, built on them.** A `Recorder` keeps output with its times and a snapshot
   every so many bytes. `seek(recording, time)` restores the nearest snapshot and writes the output after it. This
   starts ADR-025.1's Level 4 (the terminal as memory) on the engine that recorded it.

9. **Tree shaking and runtimes are tested, not assumed.** `package.json` gains `"sideEffects": false`, with any
   exception listed. A test bundles a program that imports only `createHeadlessTerminal` and checks that the recorder,
   search and the conditions are not in the bundle. Another checks that nothing under `src/headless/` or
   `src/domain/` imports `node:*`. The engine loads through one seam that accepts bytes, a URL or a compiled
   `WebAssembly.Module`, the form in which Cloudflare Workers hand over a module; `preloadEmulatorWasm` becomes one use
   of it.

10. **We dogfood it**, in this order, one pull request each:
    1. the domain values and `HeadlessTerminal`;
    2. the session host's mirror on it, with decision 6;
    3. ghostty-mcp's styled reads through Screens;
    4. `terminal-screen-emulator` as a thin layer over it, kept through 1.x;
    5. the browser terminal's engine wrapper replaced by the shared primitives, one capability at a time, as ADR-031
       moved the selection.

    Tests in `test/` that exercise terminal behavior go through `HeadlessTerminal`. The DOM tests keep only what the
    DOM adds.

## Judgment calls

1. **One engine instance per terminal, or many terminals per instance.** Today each screen gets its own WebAssembly
   instance and memory, which isolates faults and frees everything at once. A supervisor of a hundred terminals pays
   for a hundred instances. The default stays isolated, an `engine` option lets terminals share one instance, and we
   measure the memory of both before deciding whether the default changes.
2. **Screens are plain objects**, not typed arrays. They cost more to build than the renderers' packed rows
   (`vt/row-cells.ts`), which stay internal, but they cross every boundary as they are (tenet 2). A caller that wants
   one row asks for that row.
3. **Key names follow Ghostty's `keybind` syntax**, not xterm.js's or Playwright's, because the engine and its users
   speak Ghostty.
4. **The viewport is the default Screen.** Scrollback is asked for by range, since an agent that reads 10,000 rows on
   every question pays for all of them.
5. **Text from the program** arrives as the engine decodes it, without markup or control characters. The module also
   strips invisible formatting characters such as direction overrides from titles, status messages and notifications,
   as `terminal.h` asks embedders to do with program status before showing it outside the terminal.

## Consequences

- An agent, a CI log renderer, a test harness and a session host use the same pieces, and each composite we build is a
  test of the primitives.
- A session answers each of the program's queries once, whether no browser is attached or several are.
- Terminal logic moves out of the browser terminal into modules a test runs without a DOM.
- `./terminal-screen-emulator` stays, as a layer over `./headless`, through 1.x.
- `"sideEffects": false` changes what bundlers may drop; the test in decision 9 guards it.
- The protocol is unchanged, except that a client may leave query answers to its host (decision 6).

## Alternatives considered

- **Copy `@xterm/headless`'s API.** It is a buffer to walk with `getLine` and `getCell`, and every user above rebuilds
  the same things on top of it. The engine's commands, program status and snapshots have no place in it, and this
  package's direction is a model of its own.
- **Grow `terminal-screen-emulator` in place.** Its shape is a renderer, `write` in and `render` out, and its name says
  so. Events, input and conditions don't fit it. Keeping it as a thin layer costs little.
- **Put the agent features in ghostty-mcp.** That ties them to AppleScript and the macOS app. The primitives belong
  where every surface, ghostty-mcp included, can use them.

## Amendment (2026-12-22): the terminal as built

`./headless` is in the package, and the browser terminal, the session host and `./terminal-screen-emulator` run on it.
Built are decisions 1, 3, 4 and 9, decision 2 but for the values listed under [Still open](#still-open), decision 6
(which landed first) and decision 10 without ghostty-mcp, which is no longer planned.

### Layers

```
domain ← wasm ← engine ← headless ← terminal-screen-emulator
                                  ← server            (also protocol)
                                  ← browser-terminal  (adds drawing, the DOM, the write queue, selection and search)
```

A module imports from its own layer and those before it. `test/headless-bundle.test.ts` fails on any other import.

- `domain` has the values and the pure rules over them.
- `wasm` is the kernel that knows WebAssembly.
- `engine` puts libghostty-vt's C objects behind classes and translates between its structs and the values. It came out
  of `browser-terminal/`, so nothing outside a browser depends on browser code for it.
- `headless` has the aggregate, `HeadlessTerminal`. It alone installs callbacks, keeps the options across `reset` and
  `restore`, and decides when listeners run. The browser terminal had a second copy of all that.

### What differs from the sketch

| Sketch | Built | Why |
|---|---|---|
| `term.on("command", …)` | `term.onEvent((event) => …)`, a union told apart by `type` | One order across all events, and the package's one event convention |
| `encode({ kind: "press", at: { row, column } })` | `encode({ type: "mouse", action: "press", button: "left", x: 10, y: 3 })` | Keys, mouse and focus are one union, and cells are `x` and `y` as in `ScreenRange` |
| `paste()` gives bytes or `{ refused: "unsafe" }` | Bytes, or `null` | There is one reason to refuse |
| `text(range)` | `format({ format, range, scrollback, unwrap })` | The formatter writes text, HTML and escape sequences by the same rules |
| `StyledTextLine`, `StyledTextSpan`, `TextAttributes` move and keep their names | New types: `ScreenLine`, `ScreenSpan`, `TextStyle` | The old ones had no columns, widths, links or palette indexes, and no function ever returned one. They are deprecated |
| Every event carries its time | Only a `Command` does | Listeners run before the call returns, so a caller that needs the time has it |
| A listener's write is queued until the current one returns | It is parsed at once | See below |

**Listeners run after the engine, in order.** Callbacks fire while the engine parses, and it takes no other call then.
So each one leaves its event in an outbox, and the terminal delivers the outbox when the engine is done and before the
call returns. A listener may then write, resize, read the screen or dispose the terminal. What that causes is heard after
what already waited. An error a listener throws reaches whoever made the call, after everyone heard everything. Two things
still run while the engine parses, because it needs their answer: the clipboard policy, and the size and color-scheme
reports.

### What users needed that the sketch lacked

From the programs [ADR-038](038-from-a-fast-engine-to-a-terminal-in-use.md) looked at:

1. **A terminal without waiting.** `loadEngine()` compiles the module once, and `engine.createTerminal()` is synchronous,
   0.7 ms with an instance of its own. `new Engine(bytes)` compiles on the spot for a program that cannot wait at all.
2. **A replay of a limited size.** `replay({ scrollback, maxBytes })` drops history, oldest first, and never cuts the
   screen or a sequence.
3. **The cursor's shape**, in `screen().cursor` and in the replay.
4. **A replay that shows the same.** The replay also lost a pending wrap, origin mode and the title. A screen that
   was mostly blank under history came out shifted, and long lines came out broken for good. A test now compares whole
   screens after a replay, on random output with wide characters, links, margins and erased text.

A replay still leaves out the palette (the viewer's), the saved cursor, the shell's marks, a sequence that has not
ended, and the primary screen behind a full-screen program. A snapshot has all of them.

### Costs

Measured on an Apple silicon laptop with Bun 1.4.5, against the version before.

- Bulk output parses at the same speed. A small write costs the emulator about 9 ns more, and one that causes events
  about 0.5 µs more, since it now delivers them.
- A replay of 10,000 rows takes 4 ms, and 16 ms with a byte limit, which it searches for.
- A page that imports only `./headless` gets 121 kB of JavaScript (35 kB gzipped), none of it for drawing or the DOM. The
  native browser terminal grew from 245 to 260 kB (70 to 75 kB gzipped), since a class's methods can't be dropped.

### Still open

- Decision 5 (`until` and conditions), `Watch` and `diff` of decision 7, and decision 8 (recordings).
- Program status (OSC 7501) and notifications; events for output, a screen switch and a reset.
- Selection without a browser. Search now returns screen ranges ([ADR-031.1](031.1-incremental-search.md)).
- Many terminals in one engine instance (judgment call 1), and a theme that changes while the terminal runs.
- Stripping invisible formatting characters from titles (judgment call 5).

## References

- libghostty-vt 1.0.2: `include/ghostty/vt/terminal.h` (`GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT`, `_PROGRAM_STATUS`,
  `_DESKTOP_NOTIFICATION`, `_PROGRESS_REPORT`, `GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT`), `screen.h` (row and cell
  semantic content), `snapshot.h`, `key.h`, `mouse.h`, `paste.h`, `search.h`, `selection.h`, `formatter.h`;
  `dist/doxygen/pages/`.
- Ghostty source at vt-1.0.2: `src/input/Binding.zig` (keybind syntax), `src/Surface.zig`.
- [Semantic prompts, OSC 133](https://gitlab.freedesktop.org/Per_Bothner/specifications/blob/master/proposals/semantic-prompts.md),
  [ConEmu OSC 9;4](https://conemu.github.io/en/AnsiEscapeCodes.html#ConEmu_specific_OSC),
  [xterm control sequences](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html).
- Users of `@xterm/headless`: [Gemini CLI, `terminalSerializer.ts`](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/utils/terminalSerializer.ts);
  download counts from `api.npmjs.org`, 2026-11-27 to 2026-12-03.
- This repository: ADR-025.1 (the north star; its Levels 1 to 4 become compositions of these primitives), ADR-026
  (effects and modules), ADR-027 (session authority, amended by decision 6), ADR-029 (the release module), ADR-031
  (`ScreenRange`, the engine owns state, paste refusals), ADR-032 (the engine encodes; snapshots between equal
  versions); the package's `AGENTS.md` (callback rules); `docs/capabilities.md`; `docs/architecture.md`.
