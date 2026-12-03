# NEXT — ghostty-vt work queue

Written 2026-07-24 at the end of the effects/extraction session. Prioritized;
each item has its entry points. Context: the capability map in
[src/browser-terminal/AGENTS.md](./src/browser-terminal/AGENTS.md) is the
source of truth for what's wired vs not.

## 1. Terminal queries — done (2026-12-03)

libghostty-vt 1.0 answers DA1/DA2/DA3 (a VT220 with ANSI color), XTVERSION (`libghostty`), DECRQM, XTGETTCAP and
the kitty keyboard query with no callback, and OSC 10/11 from the theme colors we set. We wired the rest: XTWINOPS
14/16/18/19 and `CSI ? 996 n` (`vt/reports.ts`), and the cell pixels `ghostty_terminal_resize` keeps, from which
the engine sends mode 2048's report. `test/terminal-queries.test.ts` pins every answer.

- Left: mode 2031 color scheme reports, which need theme changes after `open()` (not supported yet; the
  `Terminal` warns). `ghostty_color_scheme_report_encode` encodes the report.
- DA1 advertises the clipboard feature (52) while a clipboard write can be allowed: done with clipboard writes.

## 2. Kitty graphics protocol — inline images (blocked upstream for WebAssembly)

**Why it is blocked:** "Kitty graphics need a clock, so builds for targets
without an operating system, such as wasm32-freestanding, never include
`%kitty_graphics`" (libghostty-vt `features.md`, at the `vt-X.Y.Z` tag in
`wasm/release.json`). The `ghostty_kitty_graphics_*` functions are exported, but
`ghostty_kitty_graphics_image()` returns NULL. Our own Zig builds were the same:
`src/terminal/build_options.zig:64-71` at `09557e91d` turned `kitty_graphics` off
for wasm32-freestanding. Agent TUIs increasingly render images, so this stays the
biggest visible gap (capability map: ❌).

- Unblocks when: Ghostty takes a host-provided clock in WebAssembly builds,
  or publishes a wasm32-wasi module with `%kitty_graphics`. Check each release's
  `features.md` and `GHOSTTY_BUILD_INFO_KITTY_GRAPHICS`.
- Then: `kitty_graphics.h` + `example/c-vt-kitty-graphics` + renderer
  compositing layer (canvas `drawImage` over the cell grid). Spec:
  https://sw.kovidgoyal.net/kitty/graphics-protocol/

## 3. Small-fidelity wins: focus reporting + OSC 52 clipboard

**Why:** cheap, unblocks real-app behaviors. vim/tmux use focus events
(mode 1004) for autoread/redraw; OSC 52 lets TUIs set the clipboard
(needs a UI consent story — see the paste-injection reference in
`vt/paste.ts` for the threat-model mindset).

- Focus: done (2026-12-04). `Terminal.focusReport()` in `ghostty.ts`,
  `focus.ts`, `test/focus-reporting.test.ts`.
- Clipboard writes: done (2026-12-04). `ITerminalOptions.allowClipboardWrite`,
  `clipboard.ts`, `vt/clipboard.ts`, `test/clipboard.test.ts`. Clipboard reads
  (OSC 52 `?`, `CLIPBOARD_READ`) are not wired: they need a consent design of
  their own, since a read sends the program what the person copied.

## 4. Test the DOM half of browser-terminal

**Why:** everything platform-agnostic is tested (15 green), but renderer,
input-handler, selection-manager, viewport-scroller, and scrollbar-overlay
have zero automated coverage — they're exactly where regressions bit us
historically (viewport anchoring, theme fallbacks). The two modules just
extracted from terminal.ts are pure-logic and unit-testable TODAY with fake
deps (no DOM needed for ViewportScroller).

- Start: unit tests for `viewport-scroller.ts` (anchor shifting, steer-don't-
  restart, clamping) and `scrollbar-overlay.ts` (timer/fade lifecycle) —
  pure logic, tsx-runnable.
- Then: happy-dom harness for input-handler (key/mouse encode paths against
  real wasm).

## 5. Public distribution

**Why:** adoption requires reproducible packages, clear compatibility, and a
maintained release process.

- Published as `@gkoreli/ghostty-vt-js` with compiled ESM, declarations, the
  release WASM module, license, and third-party notices.
- Each package version ships `wasm/release.json`: the libghostty-vt release,
  its tag and commit, and the module's SHA-256. The CHANGELOG names the
  release each version moves to.
- Maintain a demo that shows DSR responses, bell, title changes, renderer
  fallback, geometry, and reconnect behavior.
- Share buffered-effect and function-table findings with the Ghostty community.
- Follow libghostty-vt's stable releases with `mise run wasm:update`; every
  update reviews the header diff and release notes (docs/adr/029). The weekly release watch
  (`.github/workflows/libghostty-vt-release.yml`) opens an issue when a newer one is out.

## Newly available upstream, unwired

From the 2026-07-29 bump:

- `GhosttyTerminalOption.DESKTOP_NOTIFICATION` — OSC 9 / OSC 777. Needs a browser
  Notification-permission consent gate; same class of decision as OSC 52
  clipboard.
- `GhosttyTerminalOption.SCROLLBACK_MAX_BYTES` as an option of its own beside the line count:
  a byte cap is the more honest bound for memory. Today a line count lifts the byte limit so the
  lines decide (`src/wasm/terminal.ts`).

From libghostty-vt 1.0 (`release-notes.md`):

- `ghostty_terminal_paste()` (`paste.h`): paste that reads the terminal's modes
  itself, writes through the `write_pty` callback, and answers `GHOSTTY_REJECTED`
  for text that could inject commands — could replace the `paste_is_safe` +
  `paste_encode` pair in `vt/paste.ts`. Paste events need
  `GHOSTTY_SYS_OPT_RANDOM_SECURE` set on wasm32-freestanding, or it answers
  `GHOSTTY_IO_ERROR`.
- `ghostty_search_*` (`search.h`): search of the active area and scrollback of
  both screens, one-shot (`ghostty_search_run`) or incremental for a find bar.

## Beyond (unranked)

- Canvas 2D leaves faint marks where cleared cells were: thin lines at the edges of the playground's truecolor rows
  and dots from its box drawing stay after `ESC[2J`. Seen on the Pages playground in Chromium 1248 with both 0.9.0
  and the 1.0.2 build; WebGL2 draws the same screen clean. Not yet traced.

- Migrate selection to the engine's selection/gesture API (`selection.h`,
  new since the bump) — replaces ~1000 lines of JS selection-manager.
- `unicode.h` width APIs for JS-side measurement consistency.
- Terminal compression (`ghostty_terminal_compress`) for long-lived
  scrollback memory.
