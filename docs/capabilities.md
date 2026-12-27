# Capability map

[← Project overview](../README.md) · [Architecture](architecture.md) · [Comparison](comparison.md) · [Work queue](../packages/ghostty-vt-js/NEXT.md)

What this package uses of libghostty-vt, what it does not use yet, and where each capability is defined.

Paths are relative to `packages/ghostty-vt-js/`. `vt/`, `instance.ts` and `ghostty.ts` are in `src/engine/`; other bare file names such
as `pointer.ts` are in `src/browser-terminal/`; `wasm/`, `domain/` and `headless/` are in `src/`. Headers are in
`vendor/ghostty/include/ghostty/vt/`, and examples in `vendor/ghostty/example/`.

## Where to look

Wire a new capability from these sources, in this order. All are at the `vt-X.Y.Z` tag `wasm/release.json` names, which
`vendor/ghostty` is pinned to.

1. **libghostty-vt's documentation**, `vendor/ghostty/dist/doxygen/pages/` (online at
   `https://lib.ghostty.org/vt/X.Y.Z/`): the conventions every call follows (`conventions.md`, `sized-structs.md`,
   `memory.md`), what a build includes (`features.md`), what may change (`stability.md`) and what changed
   (`release-notes.md`).
2. **The C header**, in `vendor/ghostty/include/ghostty/vt/`: the contract, generated into `src/wasm/abi.ts` with the
   binary's own enum values and layouts.
3. **The official example**, in `vendor/ghostty/example/` (`wasm-vt` for WebAssembly hosts): proven usage of that exact
   API.
4. **The protocol specification**: what the escape sequences mean.

For anything with a UI half, [xterm.js](https://github.com/xtermjs/xterm.js) is a useful reference for browser-side
behavior (addons, events, API shape).

## Capabilities

| Capability | Header | Official example | External spec | Status |
|---|---|---|---|---|
| VT stream / effects | `terminal.h` | `c-vt-effects`, `c-vt-stream` | [xterm ctlseqs](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html) | ✅ wired (`vt/effects.ts`); `headless/core.ts` installs them for every surface and delivers them after the call (ADR-033) |
| Synchronized output (mode 2026) | `terminal.h`, `render.h` | [Render holds](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/rendering.md#render-holds-guide-rendering-holds) | — | ✅ wired. `vt/render-state.ts` captures the native screen on every hold start, including a completed prefix before the first one. It waits for a display tick before decoding rows. Both renderers can consume that viewport at the bottom. The engine binding also handles [silent resets from DECCOLM](architecture.md#program-initiated-column-changes). A pane showing history waits for release or a single 150 ms limit across holds, since new history can overlap the captured rows ([ADR-028.2](adr/028.2-synchronized-output-frame-hold.md)). |
| Render state | `render.h` | `c-vt-render` | — | ✅ wired (`vt/screen-state.ts` and `vt/render-state.ts`). `ROW_DATA_CELLS_RAW` supplies a packed row to `vt/row-cells.ts` for the GPU frame and one reusable Canvas row, and to `vt/screen-lines.ts` for `HeadlessTerminal.screen()` with history through overscan. The loaded module supplies the bit positions (`wasm/manifest.ts`). For erased areas the renderers read [unstyled RGB fills](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/c/render.zig#L836-L866) directly and reuse a repeated palette lookup within the row. `row_cells_get_multi` reads style and colors together. When an absent foreground stops the batch, a separate lookup resolves the background. A shared `GRAPHEMES_BUF` reader copies the selected cell’s codepoints. Both renderers and headless reads use `get_multi` with the sized `DATA_CURSOR` struct ([ADR-045](adr/045-terminal-working-memory.md)). On a live viewport, cursor position and visibility can change [independently of row damage](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/render.zig#L1033-L1047). Both renderers compare cursor state before reusing an image. `ROW_DATA_SELECTION` remains unwired |
| Key encoding | `key.h`, `key/` | `c-vt-encode-key`, `wasm-key-encode` | [kitty keyboard protocol](https://sw.kovidgoyal.net/kitty/keyboard-protocol/) | ✅ wired (ADR-032): every key goes through `KeyEncoder.encodeFor`, synced from the terminal before each encode; `keyboard.ts` turns a `KeyboardEvent` into the engine's event (press, repeat, release; text; unshifted codepoint from the Keyboard Map API; consumed mods; macOS Option per `macOptionIsMeta`). `HeadlessTerminal.encode` takes a key as a value, and `parseKey` (`src/engine/keys.ts`) reads one from Ghostty's `keybind` syntax |
| Styles / colors | `style.h`, `color.h` | `c-vt-colors`, `c-vt-color-scheme` | — | ✅ A theme sets the default colors and palette at any time. The shared `EXPLICIT_BACKGROUND` paint flag keeps program backgrounds opaque even when the RGB values match the translucent theme. The engine keeps its defaults apart from the program's own (`vt/colors.ts`, ADR-042), and mode 2031 hears of dark and light (`color_scheme.h`, `NativeTerminal.colorSchemeReport` in `instance.ts`). The newer contrast, luminance and parsing utilities (@4c725242b) remain unwired. |
| Modes | `modes.h` | `c-vt-modes` | [DEC private modes, ctlseqs §CSI ? Pm h](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Functions-using-CSI-_-ordered-by-the-final-character_s_) | ✅ wired (`getMode`/`setMode` via `terminal_get(DATA_MODE)` / `terminal_set(OPT_MODE)`; `mode_get/set` removed upstream @cfc19e805). After DECCOLM the [host grid is restored](architecture.md#program-initiated-column-changes) before the next write. |
| Mouse encoding | `mouse.h`, `mouse/` | `c-vt-encode-mouse` | ctlseqs §Mouse Tracking | ✅ wired (`vt/mouse.ts` — engine encoder synced from terminal state; hand-rolled SGR/X10 deleted). `pointer.ts` [routes each button through release](adr/031.2-mouse-gestures.md), including outside the host. Shift selects unless the program asks for XTSHIFTESCAPE (`MOUSE_SHIFT_CAPTURE`). Browser and headless wheel input follow Ghostty’s `scrollCallback` (`domain/wheel.ts`, ADR-032). Acquire the encoder only on the first report. A single event encodes once per moving axis, preserving every press in one batch. Alternate scroll (1007) follows DECCKM. Local history is separate. [Input guide](getting-started.md#send-input) |
| Paste | `paste.h` | `c-vt-paste` | [bracketed paste, mode 2004](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h2-Bracketed-Paste-Mode) | ✅ wired (`wasm/paste.ts`): every paste goes through `ghostty_terminal_paste()`, which reads the modes; a refused paste asks `allowUnsafePaste`, and is `null` from `HeadlessTerminal.paste`. Paste events (mode 5522) wait for clipboard reads |
| Focus reporting | `focus.h` | `c-vt-encode-focus` | [ctlseqs, FocusIn/FocusOut](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h2-FocusIn_FocusOut) | ✅ wired: `NativeTerminal.focusReport()` (`instance.ts`) encodes with `ghostty_focus_encode` while mode 1004 is set; `focus.ts` treats the host and its textarea as one focus, and `focusReportOf` applies the page's `focusReport` option (default true) and `disableStdin`. The engine does not send the current state when 1004 is set (the Ghostty app does, in `src/termio/stream_handler.zig`); neither does xterm.js |
| Size reports | `size_report.h` | `c-vt-size-report` | XTWINOPS (ctlseqs §CSI Ps t) | ✅ the engine encodes them from the `SIZE` effect (`vt/effects.ts`, `vt/reports.ts`) and sends mode 2048 reports itself on resize; the standalone encoder is not needed |
| Selection (engine-side) | `selection.h` | `c-vt-selection`, `c-vt-selection-gesture` | — | ✅ wired (ADR-031): the engine holds the selection (`OPT_SELECTION`/`DATA_SELECTION`, `wasm/selection.ts`); Ghostty's gesture turns pointer events into selections (`selection.ts`); `pointer.ts` routes the entire drag. If gesture setup fails, the SDK releases any allocated events. A cancelled drag ends without copying. A touch's long press presses the gesture with word behavior (`GHOSTTY_SELECTION_GESTURE_EVENT_OPT_BEHAVIORS`, ADR-034); `touch.ts` is the only module that sees touch pointers. `select_output` gives a command's output (`Terminal.selectOutput`, ADR-035). `onSelectionEnd` fires at the release that copies, as Ghostty copies on select (`mouseButtonCallback` in `Surface.zig`, ADR-031 amendment); `cellClientRect` places a cell on screen through the geometry (ADR-027 amendment) |
| Search | `search.h`, `selection.h` | `c-vt-search` | — | ✅ `Terminal.search` uses feed/tick and viewport matches in both renderers. `findNext` and `findPrevious` navigate using the shared index. A rejected needle preserves the current match. `HeadlessTerminal.search`, host `search` and browser `searchRanges` return distinct ranges ([ADR-044](adr/044-observation-independence.md)). [ADR-031.1](adr/031.1-incremental-search.md) covers the [page-boundary limits](upstream/libghostty-vt-1.1.0/README.md#search). |
| Semantic prompts (OSC 133) | `terminal.h` (`GhosttyTerminalOption.SEMANTIC_PROMPT`, `DATA_CURSOR_AT_PROMPT`, `SCROLL_VIEWPORT_DELTA_PROMPT`), `screen.h` (row and cell semantic content) | — | [semantic prompts](https://gitlab.freedesktop.org/Per_Bothner/specifications/blob/master/proposals/semantic-prompts.md) | ✅ wired (ADR-035): each step as a `ShellStep` (`vt/shell.ts`, `onShellStep`), commands assembled in `src/domain/shell.ts` (`onCommandEnd`), `isAtPrompt`, prompt jumps by the engine's navigation (`wasm/prompts.ts`, Ctrl/Cmd+Shift+Up/Down as Ghostty binds `jump_to_prompt`); the snapshot carries the marks. The prompt's click mode is not in the C API, so no click-to-move |
| Kitty graphics | `kitty_graphics.h` | `c-vt-kitty-graphics` | [kitty graphics protocol](https://sw.kovidgoyal.net/kitty/graphics-protocol/) | ⛔ in no wasm32-freestanding build: "Kitty graphics need a clock" (`features.md`); the functions are exported but `ghostty_kitty_graphics_image()` returns NULL. Blocked upstream (NEXT.md item 2) |
| Formatter | `formatter.h` | `c-vt-formatter`, `zig-formatter` | — | ✅ wired once (`wasm/formatter.ts`), including a buffered `GhosttyWriter` for text, HTML and VT, a zero-capacity `format_buf` probe for prior output, expanding suffix reads for bounded command tails ([ADR-045](adr/045-terminal-working-memory.md)), the browser's copy (plain text and HTML with the palette), `HeadlessTerminal.format()` and `formatBytes()`, and `replay()` / `replayBytes()` (`vt/replay.ts`) with the extras a reconstruction needs. The formatter knows neither the cursor's shape nor the title, so `replay()` adds them, and the input a write left unfinished (`ghostty_terminal_continuation_buf`, ADR-041). Only byte replay carries a partial UTF-8 code point. Its `unwrap` loses text where one half of a broken line was erased or scrolled, so `replay()` joins lines itself |
| Snapshots | `snapshot.h` | `c-vt-snapshot` | — | ✅ wired (`src/wasm/snapshot.ts`, ADR-032): one-pass encode through `GhosttyWriter` (`HeadlessTerminal.snapshot()`, continuation tracked by snapshot sources), one-call decode (`HeadlessTerminal.restore()`, `Terminal.restore()`) over a bounded copy through 64 KiB or `GhosttyReader` above it. `RETAIN_CONTINUATION` lets a headless receiver immediately issue its own snapshot. The browser only resumes parsing. Check the engine version that must match (`GHOSTTY_BUILD_INFO_VERSION_STRING`). Incremental `ready`/`next` (screen first, history after) unwired. Tested against a recorded Rex `rex.data.terminal.v1` stream |
| Unicode width | `unicode.h` | — | [UAX #11](https://www.unicode.org/reports/tr11/), grapheme: [UAX #29](https://www.unicode.org/reports/tr29/) | ✅ codepoint widths wired (`wasm/unicode.ts`) for the IME preedit (ADR-032), laid out by `domain/preedit.ts` as Ghostty's `preeditCallback` and `Preedit.range` do; grapheme widths unwired |
| Terminal memory | `terminal.h` (`MEMORY_USAGE`) | `c-vt-compression` | [Scrollback guide](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/scrollback.md) | ✅ `memoryUsage()` on headless and open browser terminals and the session host. Both screens count, including separate image storage. |
| Compression | (terminal.h `compress`) | `c-vt-compression` | — | ❌ unwired — scrollback memory optimization |
| Desktop notification | `terminal.h` (`GhosttyTerminalOption.DESKTOP_NOTIFICATION`) | — | [OSC 9 / OSC 777](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Operating-System-Commands) | ✅ `notification` and `onNotification` expose requests as data. Applications own display and consent (ADR-043) |
| Program status | `terminal.h` (`GhosttyTerminalOption.PROGRAM_STATUS`) | — | OSC 7501 | ✅ `program-status`, `onProgramStatus`, `programs` and `programBlocked` share typed reports (ADR-043) |
| Command results and waits | `terminal.h` (`ghostty_terminal_vt_write_until`), `grid_ref_tracked.h`, `formatter.h` | — | OSC 133 | ✅ `trackCommands` probes for prior text at C and reads the rendered extent at D. The headless terminal and session host share `until` and end outstanding observations on process exit (ADR-043, ADR-044) |
| Progress report | `terminal.h` (`GhosttyTerminalOption.PROGRESS_REPORT`) | — | [ConEmu OSC 9;4](https://conemu.github.io/en/AnsiEscapeCodes.html#ConEmu_specific_OSC) | ✅ wired: the effect reads `GhosttyTerminalProgressReport` (`vt/progress.ts`); `Terminal.onProgress` reports what to show, and removes it after 15 s without a report, as the Ghostty app does (`src/apprt/gtk/class/surface.zig`, `setProgressReport`). Replay does not carry progress: the program's next report brings it back |
| Clipboard write | `terminal.h` (`GhosttyTerminalOption.CLIPBOARD_WRITE`) | `c-vt-effects` | [OSC 52](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Operating-System-Commands), [kitty OSC 5522](https://sw.kovidgoyal.net/kitty/clipboard/), iTerm2 OSC 1337 Copy | ✅ wired: `vt/clipboard.ts` reads the request and replies; `clipboard.ts` asks `ITerminalOptions.allowClipboardWrite` (no option, no write) and writes `navigator.clipboard`. The engine needs its reply before the callback returns, so a decision still pending is answered `denied` (OSC 5522 hears EPERM) and the value is written when it resolves true. `selection` and `primary` are `unsupported` |
| Clipboard read | `terminal.h` (`GhosttyTerminalOption.CLIPBOARD_READ`) | `c-vt-effects` | OSC 52 `?`, OSC 5522 | ❌ unwired: a read hands the program what the person copied, so it needs its own consent design |
| Scrollback limits | `terminal.h` (`GhosttyTerminalOption.SCROLLBACK_MAX_LINES`, `_MAX_BYTES`) | — | — | ✅ [Row target and optional byte budget](adr/033.2-scrollback-byte-budget.md) on creation, live byte changes and restore. The row limit allows for one page eviction at the current width. A byte budget can bind first. Zero disables history. Read `SCROLLBACK_ROWS` for actual depth |
| Build info | `build_info.h` | — | — | ✅ `ghostty_version()` checked at load against the bindings' major version (`src/wasm/compile.ts`) |
| Grid traversal | `grid_ref.h`, `grid_ref_tracked.h` | `c-vt-grid-traverse`, `c-vt-grid-ref-tracked` | — | ✅ `GridRef`, selections and tracked points share a checked coordinate conversion before writing integer fields. Out-of-range JS values cannot wrap to a different cell. `TerminalAnchors` checks history, command and selection references before a change in width or height. The erased-continuation guard runs independently of readers (ADR-044) |
| OSC/SGR standalone parsers | `osc.h`, `sgr.h` | `wasm-sgr`, `c-vt-sgr` | ctlseqs §OSC | not needed (internal to stream) |

## Effects that produce a value

Value-producing effects fill a struct the engine encodes the answer from. `SIZE` and `COLOR_SCHEME` are wired
(`vt/effects.ts`, `vt/reports.ts`, `test/terminal-queries.test.ts`): XTWINOPS 14/16/18/19 and `CSI ? 996 n` answer
from the grid, one cell in device pixels and the theme's background. The engine sends mode 2048's report itself on
every resize, from the cell pixels `Terminal.resize` passes it. With no callback, libghostty-vt 1.1 answers DA1/2/3 as
a VT220 with ANSI color, XTVERSION as `libghostty`, DECRQM, XTGETTCAP, modifyOtherKeys queries and the kitty keyboard query; the test pins
those answers. `DEVICE_ATTRIBUTES` is ours while a clipboard write can be allowed (`allowClipboardWrite` is set and
the page has `navigator.clipboard`): DA1 then adds the clipboard feature, 52 (`test/clipboard.test.ts`). Plain DSR
arrives fully encoded via `WRITE_PTY`.

## References

**Reference embedder: [ghostty-org/ghostling](https://github.com/ghostty-org/ghostling)** — a
minimum-viable terminal on libghostty-vt in a single `main.c` (Raylib for
windowing). Not a competitor (it's a demo, and native rather than web), but the
best worked example of the full embedder contract: it wires `write_pty` ("without
this, programs like vim and tmux that probe terminal capabilities would hang"),
implements the **`SIZE` value-producing effect** via an `EffectsContext`, and
syncs the mouse/key encoders from terminal state per event, which independently
matches the shape of our `vt/mouse.ts`. Read it before wiring any remaining effect.

External spec shelf (beyond per-row links): [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
(the underlying control-function standard), [vt100.net](https://vt100.net/docs/)
(DEC originals, incl. DEC STD 070), [terminalguide.namepad.de](https://terminalguide.namepad.de/)
(practical per-sequence behavior across emulators). For "what do real
terminals actually do", Ghostty's own Zig source under `vendor/ghostty/src/terminal/`
outranks all of them — it's the engine we ship.
