# AGENTS.md — browser-terminal

Module-level rules for `src/browser-terminal/`. The package-level
[AGENTS.md](../../AGENTS.md) covers the whole VT package; this file captures
the invariants that govern this directory. Violations can produce hangs,
WASM traps, or corrupted parses rather than ordinary errors.

## The One-Paragraph Model

libghostty-vt (WASM) is the VT state machine: bytes in, grid of styled cells
out. This package supplies rendering, input encoding, effect handling, and
transport integration. Data flows in one direction around a loop: `PTY →
write() → WriteBuffer → vt_write → [effect callbacks → onData] → PTY`. The
loop is safe because it never closes synchronously.

## Rule 0 — Geometry has exactly one owner per layer

`TerminalGeometry` (`geometry.ts`) is the *only* code that measures the font,
divides the host box by a cell size, or computes the canvas box. The renderer
reads metrics from it; `Terminal` applies decisions to it. Never re-derive any
of those three anywhere else — that duplication is what let the canvas, the
grid, and the pty disagree (cursor mid-prompt).

A client only ever **proposes** (`Terminal.onProposal`); the session host
**decides** (`Terminal.applyGeometry`). `decided` is `null` until a decision
arrives — never invent a default. A standalone terminal must adopt its own
proposal explicitly: `term.onProposal(p => term.applyGeometry(p))`.

There is no `FitAddon` — it was a second authority and is deleted.

## Rule 1 — Effects are callbacks, installed via the function table

VT side effects (query responses, bell, title changes) arrive through
`GHOSTTY_TERMINAL_OPT_*` effect callbacks installed by `vt/effects.ts` using
the synthetic-module trick in `../wasm/fn-table.ts`. **`WebAssembly.Function`
is NOT required** — a ~50-byte module that imports a JS function and
re-exports it yields a typed wasm function, legal in the (exported)
`__indirect_function_table` of every engine. Verified on Node 22 and Bun
1.3.14 (2026-07-24). Do not reintroduce polling for state that has a
callback; do not byte-sniff the input stream (the old bell sniff
false-positived on OSC-terminating BEL).

## Rule 2 — Never re-enter the parser

Effect callbacks fire **synchronously inside `ghostty_terminal_vt_write`**
(`terminal.h`: "Callbacks must not call ghostty_terminal_vt_write on the same
terminal"). Consequences:

- Event handlers (`onData`, `onBell`, `onTitleChange`) may run while the
  parser is on the stack. They must be cheap and must route data *outward*
  (emitters, sockets) — never into `vt_write`.
- ALL inbound data goes through `write-buffer.ts` (xterm.js `WriteBuffer`
  semantics: FIFO queue, async time-sliced drain, per-chunk callbacks). A
  `write()` from inside any handler *appends*; recursion into the parser is
  structurally impossible at the public API. Never call `wasmTerm.write()`
  directly outside `Terminal.writeInternal`.

## Rule 3 — Responses go to the PTY, not back into the parser

`WRITE_PTY` bytes are the terminal *answering a query* (DSR, DA, …). They
belong to the process side: we fire them through `onData`, byte-exact
(latin1-decoded, charCode == byte). This mirrors both reference
implementations: xterm.js (`CoreService.triggerDataEvent` mid-parse) and
Ghostty's own embedder example (`vendor/ghostty/example/c-vt-effects`
forwards to the pty fd). Whatever the process prints in reaction returns
later as ordinary input.

## Rule 4 — Callback lifetime is bound to the terminal handle

- Effects are installed per-handle. `Terminal.reset()` recreates the wasm
  terminal → effects are disposed first, re-installed after (see
  `installTerminalEffects()`).
- Dispose effects **before** `ghostty_terminal_free` — never after.
- Table slots are recycled via `FnTable`'s free-list (`WebAssembly.Table`
  cannot shrink); releasing a slot that a live terminal still references
  traps on the next triggering sequence.
- Wasm callback signatures must match the C typedef exactly (pointers /
  `size_t` / handles / `bool` are all `i32` on wasm32). A mismatch traps at
  *call* time, mid-write — not at install time.

## Rule 5 — Pointers into WASM memory are borrowed

Anything the engine hands a callback (e.g. `write_pty`'s `data` pointer) is
valid only for the duration of the call — and `memory.buffer` detaches on
memory growth, so views must be constructed per call. `vt/effects.ts` copies
before dispatching; keep it that way. Same discipline as the render-state
snapshot rules (`vt/render-state.ts`).

## What still polls (and why)

- **mouse-tracking mode** — read via getter where needed; it's state, not an
  event.

(pwd used to be on this list — the 2026-07 submodule bump to
vendor/ghostty@4c725242b brought the `PWD_CHANGED` effect (OSC 7 / 9;9 /
1337, routed upstream in 002fd4142) and we adopted it; pwd polling is gone.)

## Extension path

Value-producing effects fill a struct the engine encodes the answer from. `SIZE` and `COLOR_SCHEME` are wired
(`vt/effects.ts`, `vt/reports.ts`, `test/terminal-queries.test.ts`): XTWINOPS 14/16/18/19 and `CSI ? 996 n` answer
from the grid, one cell in device pixels and the theme's background. The engine sends mode 2048's report itself on
every resize, from the cell pixels `Terminal.resize` passes it. With no callback, libghostty-vt 1.1 answers DA1/2/3 as
a VT220 with ANSI color, XTVERSION as `libghostty`, DECRQM, XTGETTCAP, modifyOtherKeys queries and the kitty keyboard query; the test pins
those answers. `DEVICE_ATTRIBUTES` is ours while a clipboard write can be allowed (`allowClipboardWrite` is set and
the page has `navigator.clipboard`): DA1 then adds the clipboard feature, 52 (`test/clipboard.test.ts`). Plain DSR
arrives fully encoded via `WRITE_PTY`.

## Capability Map — where to look when building further

Every capability below has these authoritative sources, in lookup order, all at
the `vt-X.Y.Z` tag `wasm/release.json` names (`vendor/ghostty` is pinned to it):
**(0)** libghostty-vt's documentation, `vendor/ghostty/dist/doxygen/pages/`
(online at `https://lib.ghostty.org/vt/X.Y.Z/`) — the conventions every call
follows (`conventions.md`, `sized-structs.md`, `memory.md`), what a build
includes (`features.md`), what may change (`stability.md`), and what changed
(`release-notes.md`); **(1)** the C header in `vendor/ghostty/include/ghostty/vt/`
— the contract, generated into `src/wasm/abi.ts` with the binary's own enum
values and layouts; **(2)** the official embedder example in
`vendor/ghostty/example/` (`wasm-vt` for WebAssembly hosts) — proven usage of
that exact API; **(3)** the external protocol spec — what the escape sequences
mean. Wire new capabilities in that order: docs → header → example → spec.
For anything with a UI half, [xterm.js](https://github.com/xtermjs/xterm.js)
is the reference for browser-side semantics (addons, events, API shape) —
we're deliberately API-compatible.

| Capability | Header | Official example | External spec | Status |
|---|---|---|---|---|
| VT stream / effects | `terminal.h` | `c-vt-effects`, `c-vt-stream` | [xterm ctlseqs](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html) | ✅ wired (`vt/effects.ts`) |
| Render state | `render.h` | `c-vt-render` | — | ✅ wired (`vt/render-state.ts`); rows read in one call each through `ROW_DATA_CELLS_RAW` by `vt/row-cells.ts`, for the GPU frame and the Canvas rows alike, its bit positions from the loaded module's manifest (`wasm/manifest.ts`). Structured `DATA_CURSOR` and `ROW_DATA_SELECTION` unwired |
| Key encoding | `key.h`, `key/` | `c-vt-encode-key`, `wasm-key-encode` | [kitty keyboard protocol](https://sw.kovidgoyal.net/kitty/keyboard-protocol/) | ✅ wired (ADR-032): every key goes through `KeyEncoder.encodeFor`, synced from the terminal before each encode; `keyboard.ts` turns a `KeyboardEvent` into the engine's event (press, repeat, release; text; unshifted codepoint from the Keyboard Map API; consumed mods; macOS Option per `macOptionIsMeta`) |
| Styles / colors | `style.h`, `color.h` | `c-vt-colors`, `c-vt-color-scheme` | — | ✅ wired; new color utils (contrast/luminance/parse, @4c725242b) unwired |
| Modes | `modes.h` | `c-vt-modes` | [DEC private modes, ctlseqs §CSI ? Pm h](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Functions-using-CSI-_-ordered-by-the-final-character_s_) | ✅ wired (`getMode`/`setMode` via `terminal_get(DATA_MODE)` / `terminal_set(OPT_MODE)`; `mode_get/set` removed upstream @cfc19e805) |
| Mouse encoding | `mouse.h`, `mouse/` | `c-vt-encode-mouse` | ctlseqs §Mouse Tracking | ✅ wired (`vt/mouse.ts` — engine encoder synced from terminal state; hand-rolled SGR/X10 deleted). `pointer.ts` routes Shift to selection unless the tracking program requests capture through XTSHIFTESCAPE (`MOUSE_SHIFT_CAPTURE`). The wheel follows Ghostty's `scrollCallback` (`domain/wheel.ts`, ADR-032): reports per row, alternate scroll (mode 1007) by DECCKM, or the viewport |
| Paste | `paste.h` | `c-vt-paste` | [bracketed paste, mode 2004](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h2-Bracketed-Paste-Mode) | ✅ wired (`wasm/paste.ts`): every paste goes through `ghostty_terminal_paste()`, which reads the modes; a refused paste asks `allowUnsafePaste`. Paste events (mode 5522) wait for clipboard reads |
| Focus reporting | `focus.h` | `c-vt-encode-focus` | [ctlseqs, FocusIn/FocusOut](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h2-FocusIn_FocusOut) | ✅ wired: `Terminal.focusReport()` (`ghostty.ts`) encodes with `ghostty_focus_encode` while mode 1004 is set; `focus.ts` treats the host and its textarea as one focus, and `focusReportOf` applies the page's `focusReport` option (default true) and `disableStdin`. The engine does not send the current state when 1004 is set (the Ghostty app does, in `src/termio/stream_handler.zig`); neither does xterm.js |
| Size reports | `size_report.h` | `c-vt-size-report` | XTWINOPS (ctlseqs §CSI Ps t) | ✅ the engine encodes them from the `SIZE` effect (`vt/effects.ts`, `vt/reports.ts`) and sends mode 2048 reports itself on resize; the standalone encoder is not needed |
| Selection (engine-side) | `selection.h` | `c-vt-selection`, `c-vt-selection-gesture` | — | ✅ wired (ADR-031): the engine holds the selection (`OPT_SELECTION`/`DATA_SELECTION`, `wasm/selection.ts`); Ghostty's gesture turns pointer events into selections (`selection.ts`); `pointer.ts` routes a press to the program or the selection. A touch's long press presses the gesture with word behavior (`GHOSTTY_SELECTION_GESTURE_EVENT_OPT_BEHAVIORS`, ADR-034); `touch.ts` is the only module that sees touch pointers. `select_output` gives a command's output (`Terminal.selectOutput`, ADR-035). `onSelectionEnd` fires at the release that copies, as Ghostty copies on select (`Surface.zig` 4022-4034, ADR-031 amendment); `cellClientRect` places a cell on screen through the geometry (ADR-027 amendment) |
| Search | `search.h` | `c-vt-search` | — | ✅ wired (`wasm/search.ts`, `Terminal.findNext`/`findPrevious`/`onSearchResults`); the match becomes the selection and we scroll to it (`SELECT_SCROLL` none). Viewport matches for highlighting every match unwired (NEXT.md) |
| Semantic prompts (OSC 133) | `terminal.h` (`GhosttyTerminalOption.SEMANTIC_PROMPT`, `DATA_CURSOR_AT_PROMPT`, `SCROLL_VIEWPORT_DELTA_PROMPT`), `screen.h` (row and cell semantic content) | — | [semantic prompts](https://gitlab.freedesktop.org/Per_Bothner/specifications/blob/master/proposals/semantic-prompts.md) | ✅ wired (ADR-035): each step as a `ShellStep` (`vt/shell.ts`, `onShellStep`), commands assembled in `src/domain/shell.ts` (`onCommandEnd`), `isAtPrompt`, prompt jumps by the engine's navigation (`wasm/prompts.ts`, Ctrl/Cmd+Shift+Up/Down as Ghostty binds `jump_to_prompt`); the snapshot carries the marks. The prompt's click mode is not in the C API, so no click-to-move |
| Kitty graphics | `kitty_graphics.h` | `c-vt-kitty-graphics` | [kitty graphics protocol](https://sw.kovidgoyal.net/kitty/graphics-protocol/) | ⛔ in no wasm32-freestanding build: "Kitty graphics need a clock" (`features.md`); the functions are exported but `ghostty_kitty_graphics_image()` returns NULL. Blocked upstream (NEXT.md item 2) |
| Formatter | `formatter.h` | `c-vt-formatter`, `zig-formatter` | — | ✅ wired once (`wasm/formatter.ts`): the browser's copy (plain text and HTML with the palette) and `terminal-screen-emulator/` (`render()` with no extras, `replay()` with the extras a reconstruction needs) |
| Snapshots | `snapshot.h` | `c-vt-snapshot` | — | ✅ wired (`src/wasm/snapshot.ts`, ADR-032): encode (`TerminalScreen.snapshot()`, continuation tracked on the mirror), one-call decode (`Ghostty.restoreTerminal()`, `Terminal.restore()`), the engine version that must match (`GHOSTTY_BUILD_INFO_VERSION_STRING`). Incremental `ready`/`next` (screen first, history after) unwired. Tested against a recorded Rex `rex.data.terminal.v1` stream |
| Unicode width | `unicode.h` | — | [UAX #11](https://www.unicode.org/reports/tr11/), grapheme: [UAX #29](https://www.unicode.org/reports/tr29/) | ✅ codepoint widths wired (`wasm/unicode.ts`) for the IME preedit (ADR-032), laid out by `domain/preedit.ts` as Ghostty's `preeditCallback` and `Preedit.range` do; grapheme widths unwired |
| Compression | (terminal.h `compress`) | `c-vt-compression` | — | ❌ unwired — scrollback memory optimization |
| Desktop notification | `terminal.h` (`GhosttyTerminalOption.DESKTOP_NOTIFICATION`) | — | [OSC 9 / OSC 777](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Operating-System-Commands) | ❌ unwired — new @6ad1fe7d8; needs a Notification API consent gate |
| Progress report | `terminal.h` (`GhosttyTerminalOption.PROGRESS_REPORT`) | — | [ConEmu OSC 9;4](https://conemu.github.io/en/AnsiEscapeCodes.html#ConEmu_specific_OSC) | ✅ wired: the effect reads `GhosttyTerminalProgressReport` (`vt/progress.ts`); `Terminal.onProgress` reports what to show, and removes it after 15 s without a report, as the Ghostty app does (`src/apprt/gtk/class/surface.zig`, `setProgressReport`). Replay does not carry progress: the program's next report brings it back |
| Clipboard write | `terminal.h` (`GhosttyTerminalOption.CLIPBOARD_WRITE`) | `c-vt-effects` | [OSC 52](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h3-Operating-System-Commands), [kitty OSC 5522](https://sw.kovidgoyal.net/kitty/clipboard/), iTerm2 OSC 1337 Copy | ✅ wired: `vt/clipboard.ts` reads the request and replies; `clipboard.ts` asks `ITerminalOptions.allowClipboardWrite` (no option, no write) and writes `navigator.clipboard`. The engine needs its reply before the callback returns, so a decision still pending is answered `denied` (OSC 5522 hears EPERM) and the value is written when it resolves true. `selection` and `primary` are `unsupported` |
| Clipboard read | `terminal.h` (`GhosttyTerminalOption.CLIPBOARD_READ`) | `c-vt-effects` | OSC 52 `?`, OSC 5522 | ❌ unwired: a read hands the program what the person copied, so it needs its own consent design |
| Scrollback limits | `terminal.h` (`GhosttyTerminalOption.SCROLLBACK_MAX_LINES`, `_MAX_BYTES`) | — | — | ✅ wired, one rule for both surfaces (`src/wasm/terminal.ts`): a positive row target lifts the byte limit. Whole-page eviction can leave fewer or more rows. Read `SCROLLBACK_ROWS` for actual depth. Zero disables history |
| Build info | `build_info.h` | — | — | ✅ `ghostty_version()` checked at load against the bindings' major version (`src/wasm/compile.ts`) |
| Grid traversal | `grid_ref.h`, `grid_ref_tracked.h` | `c-vt-grid-traverse`, `c-vt-grid-ref-tracked` | — | ✅ `GridRef` wired; `wasm/tracked-row.ts` pins the first visible row across a write or reflow while reading history and releases it before returning |
| OSC/SGR standalone parsers | `osc.h`, `sgr.h` | `wasm-sgr`, `c-vt-sgr` | ctlseqs §OSC | not needed (internal to stream) |

**Reference embedder: [ghostty-org/ghostling](https://github.com/ghostty-org/ghostling)** — a
minimum-viable terminal on libghostty-vt in a single `main.c` (Raylib for
windowing). Not a competitor (it's a demo, and native rather than web), but the
best worked example of the full embedder contract: it wires `write_pty` ("without
this, programs like vim and tmux that probe terminal capabilities would hang"),
implements the **`SIZE` value-producing effect** via an `EffectsContext` — the
reference we lacked for `NEXT.md` item 1 — and syncs the mouse/key encoders from
terminal state per event, which independently matches the shape of our
`vt/mouse.ts`. Read it before wiring any remaining effect.

External spec shelf (beyond per-row links): [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
(the underlying control-function standard), [vt100.net](https://vt100.net/docs/)
(DEC originals, incl. DEC STD 070), [terminalguide.namepad.de](https://terminalguide.namepad.de/)
(practical per-sequence behavior across emulators). For "what do real
terminals actually do", Ghostty's own Zig source under `vendor/ghostty/src/terminal/`
outranks all of them — it's the engine we ship.

## Tests

`test/browser-terminal-effects.test.mts` (run by `mise run check`, or directly
with `bun test test/browser-terminal-effects.test.mts`) exercises the full loop headlessly: DSR probe answered,
bell without byte-sniff false positives, title via effect, dispose/recycle,
and WriteBuffer FIFO/re-entrancy/dispose semantics. Everything in this
architecture is platform-agnostic by design — if a change needs a browser to
be tested, that's a smell.
