# NEXT — ghostty-vt work queue

Written 2026-07-24 at the end of the effects/extraction session. Prioritized;
each item has its entry points. Context: the capability map in
[src/browser-terminal/AGENTS.md](./src/browser-terminal/AGENTS.md) is the
source of truth for what's wired vs not.

## Next up (2026-12-11), in this order

Where work stopped after 1.8.1. Each item points at its section below or its record.

1. **libghostty-vt 1.1.0.** Ghostty signed the `vt-1.1.0` tag on 2026-12-10; `update-wasm.ts --check` reports
   `{"current":"1.0.2","latest":"1.1.0"}`. The weekly release watch runs on Mondays, so it opens its issue on
   2026-12-14. Until the move, the README's "latest stable" is out of date. Move by ADR-029: `mise run wasm:update --
   1.1.0`, then read the release notes and the header diff for new APIs that replace code of ours, as 1.0's paste,
   search and selection did (ADR-031).
2. **Make outside reports and pull requests workable.** Move the Chromium checks the ADRs cite into the repository as a
   Playwright suite that never blocks a merge (section 4). Add issue forms: a bug form (browser and OS, package version,
   renderer, steps or bytes to reproduce) and a device form for touch (device, keyboard app, what happened), since the
   device checks of section 4b are left to people who have the devices.
3. **The headless module (ADR-033, Proposed).** First bring ADR-033 up to what landed since it was written
   (`src/domain/`, the `Command` of ADR-035) and drop its MCP consumer, which is descoped. Then
   `"sideEffects": false` with a test that bundles a headless-only import and finds no browser code in it, then the
   headless terminal itself.
4. **A screen-reader mode** (Beyond, below): an ADR first.
5. **Small fixes** (Beyond, below): the `'webgpu'` backend name; `IBuffer.viewportY` and `baseY`; Shift+click
   extends the selection; every search match highlighted; a byte cap for scrollback; desktop notifications (OSC 9 and
   OSC 777) behind a consent callback.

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
`wasm/paste.ts` and docs/adr/031 for the threat-model mindset).

- Focus: done (2026-12-04). `Terminal.focusReport()` in `ghostty.ts`,
  `focus.ts`, `test/focus-reporting.test.ts`.
- Clipboard writes: done (2026-12-04). `ITerminalOptions.allowClipboardWrite`,
  `clipboard.ts`, `vt/clipboard.ts`, `test/clipboard.test.ts`. Clipboard reads
  (OSC 52 `?`, `CLIPBOARD_READ`) are not wired: they need a consent design of
  their own, since a read sends the program what the person copied.

## 4. Test the DOM half of browser-terminal

**Why:** everything platform-agnostic is tested, but renderer, input-handler,
the pointer half of `selection.ts`, viewport-scroller, and scrollbar-overlay
have no automated coverage (the selection's engine half is,
`test/engine-selection.test.ts`) — they're exactly where regressions bit us
historically (viewport anchoring, theme fallbacks). The two modules just
extracted from terminal.ts are pure-logic and unit-testable TODAY with fake
deps (no DOM needed for ViewportScroller).

- `viewport-scroller.ts` has its first unit test (`test/viewport-scroller.test.ts`: the anchor as history grows,
  and as a program erases it). Left: steer-don't-restart and clamping, and `scrollbar-overlay.ts` (timer/fade
  lifecycle), pure logic with fake deps.
- The keyboard's rules, the wheel's and touch's are pure functions with tests (`test/keyboard.test.ts`, which encodes
  them with the real wasm, `test/wheel.test.ts`, `test/touch.test.ts`); what is left is the DOM wiring in
  `input-handler.ts` and `touch.ts`, which only Chromium probes outside the repository check today.
- Those probes (focus, touch, pinch, shell integration, ligatures, input, IME, reattach, many terminals) live outside
  the repository, and a machine restart on 2026-12-07 lost the ones kept in a temporary folder. Moving the browser
  checks into the repository as a Playwright suite that never blocks a merge would keep them, and let anyone rerun the
  evidence the ADRs cite.

## 4b. Touch — done (2026-12-04, docs/adr/034)

A finger pans and flings on the wheel's routes, a tap clicks and opens the keyboard, a long press selects by word, a
pinch steps the font size (`src/domain/touch.ts`, `src/browser-terminal/touch.ts`). The on-screen keyboard is asked
for no suggestions. Left, each needing a real phone:

- Gboard's composition around Enter and Backspace (xterm.js#3600): start from a recording of the exact event sequence
  on a device; CodeMirror's notes (`domobserver.ts` 288-322) and `EditContext` on Chrome for Android are the
  references.
- Check on devices what desktop Chromium cannot show: the iOS keyboard opening from a tap, Android's `contextmenu`
  timing on a long press, how a fling feels.
- Paste on touch other than the keyboard's clipboard key (ADR-034 judgment call 7).

## 4c. Shell integration (OSC 133) and ligatures

- Shell integration is the engine's (2026-12-05, docs/adr/035): steps and commands as values, `isAtPrompt`, prompt
  jumps by Ghostty's keys, a command's output. What it leaves (ADR-035 decision 6): click-to-move at a prompt (the
  prompt's click mode is not in the C API), injecting Ghostty's shell scripts in the session host, links bounded by a
  prompt, and the same events from the headless terminal (ADR-033).
- Ligatures are drawn by joined runs in both renderers (2026-12-07, docs/adr/036): the sequences VS Code and
  xterm.js join, drawn together so the browser forms the font's ligature, broken at a color or style change, a
  selection edge and the cursor. What it leaves (ADR-036 decision 5): ligatures of the font outside the list, from
  its own tables (HarfBuzz, as Ghostty shapes on Linux, given the font's bytes), and Chrome's `shapeText()`
  (chromestatus.com feature 5075532483657728, Proposed for Chrome 160) once more than one engine ships it.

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

From libghostty-vt 1.0 (`release-notes.md`): `ghostty_terminal_paste()`, `ghostty_search_*` and the selection gesture
are wired (docs/adr/031).

## Beyond (unranked)

- Paste, search and selection are the engine's (2026-12-04, docs/adr/031). What it leaves:
  - The engine's viewport as the one on screen, with render-state overscan rows for the sub-row offset of smooth
    scrolling (ADR-031 decision 7). Then search can highlight every match on screen from
    `GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES`, not only the selected one, and the engine's own autoscroll tick and search
    scroll can be used.
  - Shift+click extends the selection, as Ghostty does (`src/Surface.zig`, `mouseButtonCallback`: a Shift press with a
    selection, after the repeat interval, continues the last gesture as a drag). Never supported here.
  - `onBinary` for pty bytes that are not UTF-8 (an X10 mouse report past column 95), as xterm.js has; today they go
    through `onData` one char per byte (`encoding.ts`).
  - Paste events (mode 5522) with clipboard reads: a clipboard read callback and `GHOSTTY_SYS_OPT_RANDOM_SECURE`.
- An option to give the `jump_to_prompt` keys back to the program (Ghostty's `keybind = ...=unbind`), if a program that
  needs Ctrl+Shift+Up/Down on the primary screen turns up (ADR-035 judgment call 1).
- A screen-reader mode, the last advantage the comparison gives xterm.js: announce output by command from the prompt
  marks (ADR-035) and the render state's changed rows.
- `TerminalRendererBackend` names `'webgpu'`, and no WebGPU renderer exists.
- `IBuffer.viewportY` and `baseY` keep xterm.js's names with other meanings: ours are rows scrolled back from the bottom
  and 0, where xterm.js gives the buffer row at the top of the viewport and the row at the top of the live screen.
  `scrollToLine` took xterm.js's meaning in 1.8.1.
- `unicode.h` width APIs for JS-side measurement consistency.
- Terminal compression (`ghostty_terminal_compress`) for long-lived
  scrollback memory.
