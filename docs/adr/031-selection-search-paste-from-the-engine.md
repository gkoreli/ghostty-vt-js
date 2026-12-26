# ADR-031: Selection, search and paste from the engine

**Status:** Accepted, 2026-12-04

**Amended by [ADR-031.1](031.1-incremental-search.md)** for incremental search and viewport highlighting.

## Context

libghostty-vt 1.0 does what the browser terminal did in JavaScript, and more:

- **Selection** (`selection.h`, `guides/selection.md`). A `GhosttySelection` is two cells, both included, linear or
  rectangular. Installed with `GHOSTTY_TERMINAL_OPT_SELECTION`, the terminal keeps it as tracked state, so it stays on
  its text as output scrolls and scrollback is pruned. `ghostty_terminal_select_word`, `_line`, `_output` and `_all`
  answer what a click selects with Ghostty's own rules, and a selection gesture turns pointer events into selections:
  click counts by time, word and line drags (`select_word_between`, so a drag across spaces does not flicker), the
  in-cell threshold of a single-click drag, and when a drag at the edge wants to scroll.
- **Copy** (`guides/selection.md`, "Copying it out"): the formatter with `GHOSTTY_FORMATTER_OPT_SELECTION` gives the
  text Ghostty puts on the clipboard (plain, unwrapped, trimmed), and HTML with the styles.
- **Search** (`search.h`, `guides/search.md`): `ghostty_search_*` finds a string in the active area and scrollback of
  both screens, stays in sync while the program writes, survives alternate-screen switches, resize, reflow, reset and
  pruning, and every match is a `GhosttySelection`.
- **Paste** (`paste.h`, `guides/input.md`, "Paste"): `ghostty_terminal_paste()` reads the terminal's modes itself,
  replaces unsafe control bytes, brackets the text under mode 2004 or turns newlines into carriage returns without it,
  and refuses text that could inject commands with `GHOSTTY_REJECTED` (a newline unbracketed, the bracket terminator
  bracketed) until the embedder confirms and calls again with `allow_unsafe`.

What we had instead:

- `selection-manager.ts` (1,024 lines) and `selection-text.ts`: its own word and line rules, its own drag and
  autoscroll, rows counted from the top of the scrollback and never moved when scrollback was pruned, text read cell by
  cell. `select`, `selectLines` and `selectAll` took viewport rows and `getSelectionPosition` returned them, where
  xterm.js and our own `IBufferRange` mean buffer rows (0 is the oldest scrollback line).
- The rule for which cells are selected, written twice: `renderer.ts` (`isInSelection`) and `gpu/core/frame.ts`.
- A paste path that bypassed the engine: the browser's paste event (`input-handler.ts`, `emitPasteData`) wrapped the
  clipboard text in `ESC[200~ … ESC[201~` with no sanitizing, so text holding `ESC[201~` left the bracket and its
  remainder ran as typed input, the attack in [Jann Horn's demo](https://thejh.net/misc/website-terminal-copy-paste).
  Only `Terminal.paste()` went through the engine's encoder.
- Bytes the engine writes for the pty reached `onData` decoded as latin1, one char per byte (`encoding.ts`). The host
  writes `onData` strings to the pty as UTF-8, as xterm.js hosts do and our server does (`pty.write(frame.data)`), so
  any UTF-8 the engine wrote arrived mangled: a title report, `Terminal.paste()` of non-ASCII text, and, once every
  paste goes through the engine, every paste.
- Typing cleared the selection in the input handler's `onData` callback, which also carries mouse reports, so a motion
  report under any-event tracking (mode 1003) cleared a selection just made with Shift. Ghostty clears it for a
  non-modifier key that sent data, never for a mouse report (`src/Surface.zig`, `keyCallback`).
- A press both selected text and was reported to a program that tracks the mouse. Ghostty reports it to the program
  and clears the selection, unless Shift is held, which selects (`src/Surface.zig`, `mouseButtonCallback`; the default
  `mouse-shift-capture = false`).

## Decisions

1. **One value for a range of terminal content**, shared by selections and search matches: `ScreenRange` in
   `src/domain/screen-range.ts`, which depends on nothing so the engine-blind GPU core can use it, both ends included and in reading order, in screen coordinates (`GHOSTTY_POINT_TAG_SCREEN`:
   row 0 is the oldest scrollback row), with a `rectangle` flag. It is the shape `IBufferRange` already has, so the
   public API returns it as is. One pure function says which columns of a row it covers, and both renderers use it.
2. **The engine owns the selection.** It is installed with `GHOSTTY_TERMINAL_OPT_SELECTION` and read back with
   `GHOSTTY_TERMINAL_DATA_SELECTION` (ordered forward, ends converted to screen points) when it is drawn, copied or
   asked for. Nothing in JavaScript keeps a copy that could drift from it.
3. **Ghostty's rules decide what a pointer selects**: the selection gesture for presses, drags and releases, with the
   press time so double and triple clicks count; `select_all` for select all. The gesture reports when a drag at the
   edge wants to scroll; our timer then scrolls the displayed viewport one row and continues the drag (decision 7 is
   why we don't send the engine's autoscroll tick).
4. **One rule routes a press** (`pointer.ts`): to the program when it reports the mouse and Shift is not held, which
   clears the selection; to the selection otherwise. The [gesture amendment](031.2-mouse-gestures.md) keeps that decision through release. The input
   handler says where each input came from (`InputSource`), and only keyboard input clears the selection.
5. **Copy is the formatter's**: plain text, unwrapped and trimmed, and HTML, written together as text/plain and
   text/html. A browser copy event (Cmd+C on macOS, the context menu, `execCommand('copy')`; Ctrl+C stays
   the interrupt) fills `clipboardData` synchronously, which needs
   no permission and works on any origin; copy on select and `copySelection()` go through `navigator.clipboard`
   (`clipboard.ts`). The formatter moves to `src/wasm/formatter.ts`, shared with the headless emulator.
6. **Search is the engine's**: `src/wasm/search.ts` owns a `GhosttySearch`; `Terminal.findNext(needle)` and
   `findPrevious(needle)` make the selected match the terminal's selection and scroll it into view, and
   `onSearchResults` reports the match count and index. The search runs to completion on each step
   (`ghostty_search_run`); feeding and ticking a little at a time is for when a measured scrollback makes that slow.
7. **Screen coordinates, not the engine's viewport.** The engine's autoscroll tick, its search scroll
   (`GHOSTTY_SEARCH_OPT_SELECT_SCROLL`) and its viewport-tagged matches assume the engine's viewport is the one on
   screen. Ours is the browser terminal's own fractional `viewportY` (smooth scrolling, ADR-026), and the GPU adapter
   borrows the engine's viewport for each frame. Screen coordinates mean the same thing under both, so everything here
   uses them; search scroll is set to none and we scroll to the match ourselves. Making the engine's viewport the one
   on screen, with render-state overscan rows for the sub-row offset, is its own decision, recorded in NEXT.md.
8. **Every paste goes through `ghostty_terminal_paste()`**: the paste event, `Terminal.paste()`, and text a mobile
   keyboard inserts as a paste. A refused paste asks `ITerminalOptions.allowUnsafePaste(text)`: true or a promise that
   resolves true pastes it with `allow_unsafe`; without the option it is not pasted and a warning says why. Paste
   events (mode 5522) need a clipboard read callback, which we don't install, and a secure random source on
   wasm32-freestanding (`GHOSTTY_SYS_OPT_RANDOM_SECURE`); both wait for clipboard reads.
9. **`onData` carries text.** Bytes the engine writes for the pty decode as UTF-8 (`ptyString`, `encoding.ts`), so the
   pty receives exactly those bytes when the host writes the string as UTF-8. Only bytes that are not UTF-8 keep one
   char per byte; the one source is an X10 mouse report past column 95, which xterm.js sends through `onBinary`, a
   follow-up in NEXT.md.

## Consequences

- `selection-manager.ts`, `selection-text.ts` and the JavaScript paste bracketing are deleted. The selection follows
  its text through scrolling output and pruned scrollback, and word, line and drag behave as in Ghostty.
- Breaking. It ships in 1.1.0, not 2.0.0: the package has one consumer, and its owner chose to keep the 1.x line. `SelectionManager` and `SelectionCoordinates` are no longer exported;
  `select(column, row, length)`, `selectLines(start, end)` and `getSelectionPosition()` use buffer rows, as xterm.js
  documents; `selectAll()` selects everything, scrollback included; a paste that could inject commands is refused
  unless `allowUnsafePaste` allows it; `InputHandler`'s eighth parameter is `onPaste(text)` instead of `onCopy()`, and
  its `onData` callback receives the `InputSource`.
- Verified in Chromium on the Canvas and WebGL2 renderers: drag, double and triple click, the copy event and copy on
  select, Shift under mouse tracking, every paste path, search with scrolling, autoscroll, select all and reset.
- The headless emulator can use the same selection, search and formatter, which the agent-facing work needs: a
  command's output is `ghostty_terminal_select_output` away once OSC 133 markers are read.
- Highlighting every match on screen, beside the selected one, waits for decision 7's follow-up: the engine's
  viewport matches are the natural source for it.

## Amendment (2026-12-08): a selection ends when the gesture does

**Need.** A page that offers something for a selection (a bar with Quote or Copy beside it) wants to show it once the
person has finished selecting. `onSelectionChange` fires at every step of a drag, and listening for `pointerup`
on the terminal misses a pointer let go outside it, a long press, and a press the program took.

**Decision.** `Terminal.onSelectionEnd` fires when a press, drag or long press ends and a selection is there: the
moment the selection is copied. That is Ghostty's rule for its own copy on select, which runs at the left button's
release "to avoid the clipboard being updated on every mouse move which would be noisy" (`src/Surface.zig` 4022-4034
at vt-1.0.2). Each release that leaves a selection is one end, so a triple click ends twice (after the word, after the
line). A press the program takes, a click that clears the selection, and the page's own `select`, `selectLines`,
`selectAll` and `clearSelection` end nothing: the page knows what it selected.

**Verified** in Chromium, Canvas 2D and WebGL2 (a probe outside the repository, 20 checks): a drag fires changes all
along and one end after the release; a double click and a long press end once each; a click, a tracked drag and the
page's selections end nothing.

