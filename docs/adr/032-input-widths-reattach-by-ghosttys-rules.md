# ADR-032: Keyboard, wheel, IME, widths, reattach and many terminals by Ghostty's rules

**Status:** Accepted, 2026-12-04

## Intent

The library's promise is the terminal Ghostty is, in a browser. Where people say web terminals fail them, we answer with
what libghostty-vt already does and with the rules Ghostty's own app applies on top of it, not with rules of our own.
Five tenets hold for every decision below.

1. **The engine encodes.** Key presses, wheel reports and pastes become bytes in libghostty-vt. JavaScript writes an
   escape sequence only where Ghostty's app writes one itself, and cites the line.
2. **Ghostty's app decides what the library leaves open.** `Surface.zig` and the GTK and macOS apprts make the choices
   an embedder must make (what a wheel tick is worth, when Shift was consumed). We take those choices and cite them, and
   diverge only where a browser forces it, saying so here.
3. **Values in the domain, thin adapters on each side.** A rule a test can state is a pure function over plain values.
   The DOM adapter turns events into the engine's values; the engine adapter turns values into calls.
4. **A missing browser signal gets the best available one and a written fallback**, never a timing window.
5. **One engine, one answer, on both sides.** The browser terminal and the session host's mirror run the same
   engine, and a default that changes the screen is set for both in one place.

## Context

### What people report

xterm.js has the longest record of what web terminal users hit. The open issues that we share, measured on 1.2.0:

- **Keyboard protocols.** [xterm.js#5823 (Shift+number under the kitty protocol)](https://github.com/xtermjs/xterm.js/issues/5823),
  [xterm.js#6322 (kitty mode swallows Shift+Insert)](https://github.com/xtermjs/xterm.js/issues/6322) and
  [xterm.js#2151 (dead-key tilde on Scandinavian layouts)](https://github.com/xtermjs/xterm.js/issues/2151), and in
  [xterm.js#5686 (explore adopting libghostty)](https://github.com/xtermjs/xterm.js/issues/5686) people ask for
  Ghostty's kitty keyboard support by name.
- **Wheel.** [xterm.js#6181 (trackpad wheel reports)](https://github.com/xtermjs/xterm.js/issues/6181) and
  [xterm.js#5194 (alternateScroll)](https://github.com/xtermjs/xterm.js/issues/5194).
- **IME.** [xterm.js#4486 (Chinese IMEs)](https://github.com/xtermjs/xterm.js/issues/4486),
  [xterm.js#5348 (AquaSKK on macOS Chrome)](https://github.com/xtermjs/xterm.js/issues/5348) and a dozen more open
  issues about composition.
- **Reattach.** [xterm.js#6232 (saved cursor, G0 and pending wrap lost in a replay)](https://github.com/xtermjs/xterm.js/issues/6232)
  and [xterm.js#6233 (origin mode written after the cursor)](https://github.com/xtermjs/xterm.js/issues/6233).
- **Many terminals on a page.** [xterm.js#4379 (dozens of terminals on a page)](https://github.com/xtermjs/xterm.js/issues/4379)
  and [xterm.js#6258 (WebGL context restoration)](https://github.com/xtermjs/xterm.js/issues/6258).
- **Widths.** [xterm.js#2668 (Unicode versions)](https://github.com/xtermjs/xterm.js/issues/2668) and
  [xterm.js#2693 (emoji on Windows)](https://github.com/xtermjs/xterm.js/issues/2693).

### What we measured

Probes in Chromium 1248 against 1.2.0, the same terminal programs Ghostty is judged by:

- **Keyboard** (`input-handler.ts`). A key that types a character with no Ctrl, Alt or Meta is sent as `event.key` and
  never reaches the encoder (lines 425-432); Enter, Tab, Backspace, Escape, Home, End, Insert, Delete, PageUp, PageDown
  and F1-F12 without modifiers come from a table in the file (445-530); only presses are encoded (533); the text given
  to the encoder is ASCII lowercased (547-550), with no unshifted codepoint or consumed modifiers; the encoder learns
  one mode, cursor keys, by hand (539-542), where `ghostty_key_encoder_set_from_terminal()` copies all seven. So Alt+a
  sends `a` (no ESC prefix, so readline's Alt+B and Alt+F do nothing); under the kitty protocol Escape sends a bare ESC
  instead of `CSI 27 u`, flag 8 sends text, flag 2 never sends a release, and Ctrl+Shift+1 sends `CSI 33;5 u` where the
  protocol says `CSI 49;6 u`. On macOS Cmd+A sends `a`, and Ctrl+V never reaches the program.
- **Wheel.** `terminal.ts` listens in the capture phase and stops propagation (789, 1908-1965), so the input handler's
  wheel reports (900-920) never run: tmux with `mouse on` gets nothing, and vim with `mouse=a` gets nine cursor-down keys
  for three notches. On the alternate screen it always sends `CSI A`/`CSI B`, whatever the program's mouse tracking,
  cursor-key mode or mode 1007, and rounds each event on its own (`deltaY / 33`), so a trackpad's 10 px events send
  nothing.
- **IME.** The textarea that receives composition sits at the terminal's top-left corner, clipped to nothing
  (`terminal.ts` 529-554), so the candidate window opens there and not at the cursor; `compositionupdate` draws
  nothing (`input-handler.ts` 692-697). Committed text arrives correctly.
- **Reattach.** The session host sends `TerminalScreen.replay()`, Ghostty's formatter with every extra but palette and
  cursor, then a CUP (`emulator.ts` 54-60). Under origin mode the CUP lands in the wrong row; a pending wrap, the saved
  cursor (DECSC) and the parser's unfinished input are lost. Writing `q ESC 8 X` after the probe sequence gives
  `\n\n01X3456789\n─` on the original and `X\n\n\n012345678─` on the replayed copy.
- **Many terminals.** Twenty WebGL2 terminals on one page: Chromium drops the oldest contexts ("Too many active WebGL
  contexts"), four terminals go blank, and ten seconds later (`WEBGL2_CONTEXT_LOSS_TIMEOUT_MS`,
  `gpu/core/webgl2-renderer.ts`) each fires `onRendererFailure`, asking its host to remount it.
- **Widths.** We never turn on mode 2027, so the engine measures each codepoint on its own: a ZWJ family takes 6 cells,
  a flag 4, a skin-tone emoji 4, a VS16 heart 1. With mode 2027 each takes 2.

### What the engine and Ghostty provide

- **Keys** (`include/ghostty/vt/key/event.h`, `key/encoder.h`, `guides/input.md`). `GhosttyKey` is the W3C UI Events
  `KeyboardEvent.code`, the physical key. An event carries an action (press, repeat, release), mods, consumed mods,
  `utf8` ("the unmodified character before any Ctrl/Meta transformations", no C0 controls, no macOS PUA function
  codes), the unshifted codepoint and a composing flag. "An encoder has to follow the terminal's modes":
  `ghostty_key_encoder_set_from_terminal()` copies cursor-key and keypad application modes, NumLock keypad handling,
  Alt's ESC prefix (mode 1036), backarrow mode, modifyOtherKeys and the kitty flags, and is called right before
  encoding. The encoder implements legacy, fixterms, modifyOtherKeys state 2 and the full kitty protocol
  (`src/input/key_encode.zig`). Built for wasm32, its macOS branches are compiled out (`builtin.target.os.tag`), so
  Alt is always Alt and Super still types text: what macOS means is the embedder's to say.
- **Ghostty's GTK apprt** (`src/apprt/gtk/class/surface.zig` 1390-1466) fills the event: the unshifted codepoint from
  the key's level-0 keyval, consumed mods from GDK, the keyval's character as text when the input method gave none,
  and `composing` from the input method.
- **Wheel** (`src/Surface.zig` `scrollCallback`, 3587-3764). Precise (pixel) deltas accumulate per axis until they
  pass a cell, then scroll a row per whole cell. Its comment says the remainder is kept; its code computes
  `poff - (poff / cell) * cell` in floating point, which is zero, so the fraction is dropped. On the alternate screen, with no mouse tracking and mode 1007 set
  (default on, `src/terminal/modes.zig` 401), one cursor key per row, `ESC O A`/`ESC O B` or `CSI A`/`CSI B` by DECCKM,
  and the selection cleared. With mouse tracking, one button 4/5 press per row (6/7 horizontally) at the pointer, the
  selection cleared, the viewport untouched. Otherwise the viewport scrolls.
- **Widths** (`include/ghostty/vt/unicode.h`). `ghostty_unicode_codepoint_width()` and
  `ghostty_unicode_grapheme_width()` measure text the way the terminal will lay it out, "such as an IME preedit
  overlay". There is no preedit API; drawing it is the embedder's.
- **Width default** (`src/config/Config.zig` 515). Ghostty's `grapheme-width-method` defaults to `unicode`, which is
  mode 2027; the config notes that shells measuring with `wcswidth` can misplace the cursor after such text, and keeps
  the default. `GHOSTTY_TERMINAL_OPT_MODE_DEFAULT` (`terminal.h` 2424-2437) sets a mode's value and the value RIS
  restores.
- **Snapshots** (`include/ghostty/vt/snapshot.h`, `guides/snapshots.md`). "A snapshot is the complete state of a
  terminal as bytes", ordered so the screen and the parser's unfinished input come first and the scrollback after,
  restorable in one call or in pieces. We already restore them (`Ghostty.restoreTerminal`). A probe of the same
  sequence as above restores `\n\n01X3456789\n─` exactly, mouse modes included. A 120x40 terminal with 1,000 lines of
  scrollback encodes to 360 KB in 4.8 ms and restores in 3.5 ms; its VT replay is 108 KB. The format is versioned
  apart from the library and has no compatibility promise yet.

## Decisions

1. **The keyboard goes through the engine, every key.**
   - The event value is the existing `KeyEvent` (`types.ts`), the fields of `key/event.h`.
   - `src/browser-terminal/keyboard.ts` is the DOM's anti-corruption layer. It holds pure functions over a structural
     slice of `KeyboardEvent`, so a test states each rule with a plain object. `keyOf(code)` derives the map from W3C
     code to `GhosttyKey` from the generated enum's names, which follow the W3C names, so every key the engine knows is
     mapped with no table to keep. `keyEventOf(event, action, platform, layout)` gives the engine's event, or nothing
     when the key belongs to an input method or a dead key. `browserKeeps(event, platform)` is the declarative list of
     shortcuts the browser keeps.
   - Text is `event.key` when it is a character: not a named key, not a control character, not a macOS PUA function
     code. Ctrl and Meta never change it in browsers, which is what `event.h` asks for.
   - The unshifted codepoint comes from the Keyboard Map API (`navigator.keyboard.getLayoutMap()`) where the browser
     has it, read when the terminal gains focus. Elsewhere it falls back: the typed character when Shift is not held,
     a letter lowercased, a digit key's digit, and 0 (unknown) otherwise.
   - Consumed mods follow GDK's meaning: Shift is consumed when it changed the text (the text differs from the
     unshifted character); AltGraph consumes Ctrl and Alt (Windows reports AltGr as both); on macOS, Option is consumed
     when it typed a character and `macOptionIsMeta` does not claim that side.
   - Repeats are `REPEAT` (`event.repeat`); `keyup` is `RELEASE`, sent only for a key whose press the terminal took.
     The encoder alone decides whether a release produces bytes (the kitty protocol's flag 2).
   - `KeyEncoder.encodeFor(terminal, event)` syncs the encoder from the terminal and encodes, in one call.
   - The key code table, the printable shortcut, the table of simple keys and the keydown time window for
     `beforeinput` are deleted. A key the terminal takes is `preventDefault`ed, so no `beforeinput` follows it.
2. **The wheel follows `scrollCallback`.** `src/domain/wheel.ts` holds the rules as pure functions: the route
   (cursor keys, mouse reports or viewport, decided exactly as `scrollCallback` decides), the DOM delta in pixels
   (`DOM_DELTA_LINE` is a row, `DOM_DELTA_PAGE` a screen), the accumulation, which keeps the remainder as
   `scrollCallback`'s comment says, and the two cursor-key sequences. One listener owns the wheel. Reports go through the mouse encoder at the pointer; cursor keys
   and reports clear the selection. The viewport keeps its smooth pixel scrolling (ADR-026).
3. **The IME composes at the cursor.** The textarea follows the cursor cell after every frame, so the operating
   system opens the candidate window there. The preedit is laid out as Ghostty's app lays it out
   (`src/domain/preedit.ts`): each codepoint in the cells `ghostty_unicode_codepoint_width()` gives it, zero-width
   ones left out (`preeditCallback`, `src/Surface.zig` 2671-2740), placed at the cursor and shifted left at the last
   column, keeping the codepoint that crosses the edge and the ones after it (`Preedit.range`,
   `src/renderer/State.zig` 152-196). `composition.ts` draws it over the cells it covers, in the screen's colors and
   the terminal's font, underlined, as `addPreeditCell` does (`src/renderer/generic.zig` 3628-3672), and moves it
   when output moves the cursor. A preedit that starts, changes or ends clears the selection. While composing, keydown
   belongs to the input method. The composition and paste time windows stay until a probe of Android's event order
   shows what they guard against.
4. **Reattach sends a snapshot.** The session host's mirror keeps up to 64 KiB of unfinished input
   (`GHOSTTY_TERMINAL_OPT_CONTINUATION_MAX_BYTES`, set before its first write) and encodes a snapshot
   (`TerminalScreen.snapshot()`, `src/wasm/snapshot.ts`) for a client whose `attach` frame names the host's
   libghostty-vt version (`engine`, read with `GHOSTTY_BUILD_INFO_VERSION_STRING`). `attached` then carries it as
   base64 in place of `replay`. `Terminal.restore(snapshot)` replaces the browser terminal's engine with the restored
   one in order with `write`, through the write buffer, and keeps the terminal's own size, scrollback limit, theme and
   options. A client that names no engine or another one gets the VT replay, which cannot carry origin mode, a pending
   wrap, the saved cursor or unfinished input; so does any client while the mirror holds an unfinished sequence longer
   than it keeps. Measured with the default mirror (no scrollback): an 80x24 snapshot is 8.6 KB (11.4 KB as base64,
   1.0 KB deflated) against a 2.3 KB replay (0.2 KB deflated), encoded in 2.2 ms.
5. **Under `renderer: 'auto'`, a lost WebGL context falls back to Canvas** at once, on a new canvas element, and the
   terminal stays on Canvas. The GPU core reports the loss (`onContextLost`); the terminal disposes the GPU renderer,
   which stops its wait, puts a new canvas in the old one's place and draws it with `CanvasRenderer`. Pointer
   listeners (the selection's, the press that focuses the textarea) sit on the terminal's root, so they outlive the
   swap. A terminal that asked for `gpu` keeps the wait for restoration and `onRendererFailure`. Measured with twenty
   terminals on a page: Chromium took four contexts, and the four went on with Canvas, drew their text, selected and
   took keys; none asked to be remounted, where on 1.2.0 the four stayed blank and asked after ten seconds.
6. **Grapheme widths by default.** Mode 2027 is on through `GHOSTTY_TERMINAL_OPT_MODE_DEFAULT` in the browser terminal
   and in the headless screen, so RIS keeps it and the host's mirror measures as its clients do.
   `graphemeWidthMethod: 'unicode' | 'legacy'`, named after Ghostty's `grapheme-width-method`, chooses it for both
   (`ITerminalOptions`, `TerminalScreenConfig`, `TerminalSessionHostOptions`); one function sets it,
   `measureText` in `src/wasm/terminal.ts`, which made every terminal before. A program can still set or reset the
   mode until the next reset, and a restored terminal keeps the mode its snapshot had while taking this terminal's
   default. Measured: a ZWJ family, a flag, a skin-tone emoji, a VS16 heart and 日 take 2, 2, 2, 2, 2 cells, and 6, 4,
   4, 1, 2 under `legacy`; a program asking with DECRQM hears `CSI ? 2027 ; 1 $ y`.

They land in that order, one pull request each; the first carries this record.

## Judgment calls

Each is decided as written above; each has a named alternative.

1. **Layout knowledge outside Chromium.** The Keyboard Map API is Chromium's alone, needs a secure context, and in an
   iframe the `keyboard-map` permission policy. Firefox and Safari get the fallback, which is exact for letters,
   digits and anything typed without Shift. Shifted punctuation reports no unshifted codepoint there, so under the
   kitty protocol Ctrl+Shift with punctuation sends the text without Ctrl. Alternative: a US layout table, which is
   wrong on every other layout ([xterm.js#5686](https://github.com/xtermjs/xterm.js/issues/5686) has jerch on why a
   browser cannot know the layout).
2. **Consumed Shift without a layout** is assumed whenever Shift is held and the key typed non-blank text.
3. **macOS Option types characters by default**, as Ghostty (`macos-option-as-alt` unset), Terminal.app and xterm.js
   (`macOptionIsMeta: false`) do. `macOptionIsMeta: boolean | 'left' | 'right'` makes it Alt: xterm.js's name, so its
   users' setting carries over, with Ghostty's sides. With it, the text is the key's character without Option, from
   the layout, uppercased under Shift; shifted punctuation sends the unshifted character with Alt and Shift.
4. **The browser keeps** Cmd shortcuts on macOS (Ghostty's legacy encoder never types Cmd+key on macOS, and the
   browser needs Cmd+C, Cmd+V, Cmd+F, Cmd+W), and Ctrl+V and Ctrl+Shift+V elsewhere for paste. On macOS Ctrl+V now
   reaches the program, as in Ghostty.
5. **Wheel units.** Ghostty counts a mouse notch as three rows and a trackpad pixel as a pixel. A browser reports most
   mice in pixels too (Chromium: 100 px a notch), and cannot say which device sent them, so every pixel delta is
   treated as precise: a notch is about six reports at 17 px rows, the same rows the viewport moves for it. A
   `scrollMultiplier` option like Ghostty's `mouse-scroll-multiplier` waits until someone asks.
6. **WebGL fallback only under `auto`.** A page-wide budget of GPU terminals would avoid losing contexts in the first
   place, but every browser's limit differs and it would also count contexts we don't own.
7. **Grapheme widths change what 1.2.0 drew.** Emoji sequences take two cells instead of four or six, as in Ghostty.
   Ghostty's own documentation names the cost: `unicode` "may result in cursor-desync issues with some programs (such
   as shells) that may use a legacy method such as `wcswidth`" (`src/config/Config.zig`, `grapheme-width-method`).
   `graphemeWidthMethod: 'legacy'` restores 1.2.0's widths for such a program. Whether a given program is one is read
   from its code and measured, not assumed. A TUI framework used by agent CLIs is the opposite case:
   - It measures text by grapheme cluster with `Intl.Segmenter` and counts each emoji cluster as two cells. It asks
     the terminal (`CSI ? 2027 $ p`), sets mode 2027 and measures seven emoji with cursor reports only for terminals it
     recognises by `TERM_PROGRAM` or `TERM` (iTerm, Alacritty, WezTerm, contour, foot, kitty, Ghostty). Under a plain
     `TERM=xterm-256color`, as a web terminal's PTY is often started, it asks nothing and assumes two.
   - Measured with such a CLI in a PTY, connected as a browser client is (its output into the terminal, the terminal's
     answers back), typing `ab👨‍👩‍👧‍👦🇸🇪👋🏽❤️cd` into its prompt: on 1.2.0 the prompt reads `ab👨‍🇸👋❤️ cd`, the
     program's cursor overwriting the emoji it placed by its own widths; on this ADR's default it reads as typed, and
     Left three times then Z puts the Z before the heart. With `TERM_PROGRAM=ghostty` the program sets 2027 itself and
     both methods draw it right.
8. **Snapshots only between equal engine versions**, because the format has no compatibility promise. Different
   versions fall back to the VT replay.
9. **`InputHandler` takes one options object** in place of ten positional parameters. It breaks code that builds an
   `InputHandler` itself, in a 1.x release, as the owner chose for 1.1.0.

## Consequences

- Readline's Alt shortcuts work; kitty-protocol programs (Neovim, Helix, Kakoune, fish 4) get the encodings Ghostty
  sends; tmux and vim get wheel reports; less and man scroll by cursor keys in the mode the program asked for.
- `input-handler.ts` loses its key table, its two shortcut paths and its keydown time window. Each rule it keeps is a
  pure function with a test.
- The protocol's `attach` frame gains an optional engine version and `attached` an optional snapshot. Older clients
  and hosts keep working with the VT replay.
- Breaking, in 1.x by the owner's choice: the `InputHandler` constructor; Ctrl+V on macOS; the alternate screen's wheel
  sends per row and honours the program's modes; mode 2027 on by default. It ships in 1.3.0.

## Alternatives considered

- **Keep our key table and add the missing cases.** That is what 1.2.0 is, and each kitty-protocol issue above is a
  case such a table missed. The encoder already has every case.
- **Patch the VT replay** (origin-relative CUP, rewriting the last cell for a pending wrap). The formatter cannot
  express the saved cursor or unfinished input, so a replay can only approach what a snapshot already is.
- **Turn off the GPU renderer for pages with many terminals.** It gives up the GPU where it works to cover where it
  fails; the fallback costs only the terminal that lost its context.

## References

- libghostty-vt 1.0.2: `include/ghostty/vt/key/event.h`, `key/encoder.h`, `unicode.h`, `snapshot.h`, `terminal.h`,
  `build_info.h`; `dist/doxygen/pages/guides/input.md`, `snapshots.md`.
- Ghostty source at vt-1.0.2: `src/input/key_encode.zig`, `src/input/key.zig`, `src/Surface.zig` (`scrollCallback`),
  `src/apprt/gtk/class/surface.zig`, `src/config/Config.zig`, `src/terminal/modes.zig`.
- [W3C UI Events KeyboardEvent code values](https://www.w3.org/TR/uievents-code/),
  [W3C UI Events composition events](https://www.w3.org/TR/uievents/#events-compositionevents),
  [Input Events Level 2](https://w3c.github.io/input-events/),
  [Keyboard Map](https://wicg.github.io/keyboard-map/),
  [kitty keyboard protocol](https://sw.kovidgoyal.net/kitty/keyboard-protocol/),
  [xterm control sequences](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html),
  [WebGL context loss](https://registry.khronos.org/webgl/specs/latest/1.0/#5.15.2).
- ADR-026 (browser terminal architecture, smooth viewport), ADR-027 (session host and replay), ADR-028 (renderer
  seam), ADR-031 (selection, search and paste from the engine).

## Amendment, 2026-12-26 — one write for a wheel event

A wheel event can cross several cells. Sending a WebSocket frame per cell repeats the same work and
allows other input to land between the reports. Encode one press per moving axis and deliver all the
bytes together, vertical first. Ghostty [deduplicates motion and remembers the last cell](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/input/mouse_encode.zig#L106-L119).
Repeating a press at that cell leaves the encoder in the same state. The next event always uses fresh
modes, coordinates and modifiers. The headless wheel input follows the same routes.

Only fractional movement carries across events on the same route. An application can print without
processing a wheel press, or process it without printing. Waiting for output would let a key overtake a
press. The [measurements](../performance.md#wheel-input-to-a-program) compare encoding the same bytes,
and the session check follows them through a raw PTY. A legacy mouse batch keeps its binary flag through
the client and host, since UTF-8 would change some coordinates.
