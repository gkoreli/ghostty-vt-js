# Ghostty VT.js work queue

## Resume here · 2026-12-30

**Release boundary.** [1.15.0](CHANGELOG.md#1150---2026-12-26) includes incremental search, wheel
encoding and the combined scrollback limits. [#93](https://github.com/gkoreli/ghostty-vt-js/pull/93)
preserves a page of headroom for positive row targets. Keep its independent byte ceiling. The
[published-package comparison](https://github.com/gkoreli/ghostty-vt-js/blob/e0195445ae02ba40829a091b318fabac7f5919dc/docs/benchmarks/libterminal.md)
and [Chromium run](https://github.com/gkoreli/ghostty-vt-js/actions/runs/51939919021) support
[libterminal #41](https://github.com/openclaw/libterminal/issues/41#issuecomment-8091423300).
Those results cover 1.15.0 only.

**[1.16.0](CHANGELOG.md#1160---2026-12-26).** [ADR-031.2](../../docs/adr/031.2-mouse-gestures.md) covers
mouse gestures across panes. [ADR-043](../../docs/adr/043-observing-programs-and-commands.md)
covers program reports, command evidence and waits. [ADR-044](../../docs/adr/044-observation-independence.md)
covers reference ownership, independent readers, query replies, process exit and search reconciliation.
See the [capability map](../../docs/capabilities.md) and [tenets](../../docs/architecture.md#observation-independence).
Use the [changelog](CHANGELOG.md) to check what a package version contains.

**[1.17.0](CHANGELOG.md#1170---2026-12-26).** [ADR-045](../../docs/adr/045-terminal-working-memory.md)
covers bounded staging, history caches, ownership during teardown and shared readers. [ADR-046](../../docs/adr/046-bun-toolchain.md)
records the development toolchain. Use the [packed measurements](../../docs/benchmarks/1.17.0.md)
to compare public calls, complete downloads and memory. Recheck the hashes against the npm install.
Separate cursor replies from Canvas pixel timing and use the matching-engine control for engine claims.

**[1.18.0](CHANGELOG.md#1180---2026-12-27).** [ADR-047](../../docs/adr/047-queued-output-and-canvas.md)
covers the browser queue, completed frames and host grid. [ADR-048](../../docs/adr/048-input-views-and-reply-delivery.md)
covers input views and per-listener reply ownership. The [release measurements](../../docs/benchmarks/1.18.0.md)
include both signed engine profiles. For future comparisons keep the original cursor schedule,
the paired frame phases and the callback control. Check the next write after a transfer or resize.
Report time inside native writes separately from queue delay and pixel readback.

**[1.19.0](CHANGELOG.md#1190---2026-12-28).** Session hosts can send input, follow commands and
wait for final output without a viewer. WebGL2 is still the first choice in `auto`.
[OffscreenCanvas](../../docs/getting-started.md#stream-several-visible-panes) is opt-in.
The [release workflow](https://github.com/gkoreli/ghostty-vt-js/actions/runs/52379858125)
published the [tested commit](https://github.com/gkoreli/ghostty-vt-js/commit/403db3b231db8e6b8ba3145c60a6d74fa63eb8b9).
The registry tarball matched the tested archive byte for byte. Its signed provenance names
that commit. The JavaScript, declarations, engine and both browser imports matched the build
used for the [Chrome timings](../../docs/benchmarks/1.19.0.md).

**[1.19.1](CHANGELOG.md#1191---2026-12-29).** The [npm README](README.md) includes the
[browser and session examples](../../README.md#share-a-running-session) and the completed
[1.19.0 results](../../docs/benchmarks/1.19.0.md). Only the README and package version
changed in the tarball. Keep the original measurement labels and verify the saved
results with `bun run check:benchmarks`.

Keep the examples in sync and check them against the packed exports. Search for the
failing test in a browser, then recover its output by command ID
after the screen clears. In the Bun example, check the selected suite, process status
and parser state independently. A successful write alone cannot establish the result.

**[1.20.0 browser delivery](../../docs/benchmarks/browser-downloads.md).** The `/init` entry
shares readiness with the root and Canvas. A pane can check `isInitialized()` before opening
and join or retry `init()` if needed. See [ADR-052](../../docs/adr/052-browser-engine-delivery.md).
Use `bun scripts/browser-downloads.mjs --check` with the unpacked release. Separate the
initial scripts from the cost of opening a terminal and count the signed engine once.
The [session timings](../../docs/benchmarks/1.19.0.md) remain attached to their original artifacts.

**[1.21.0](CHANGELOG.md#1210---2026-12-29).** A browser reads [line text and cell
positions](../../docs/getting-started.md#map-a-text-match-to-terminal-cells) together.
Keep link recognition and destination policy in the application. The headless
[replay reader](../../docs/adr/053-terminal-replay-and-line-text.md) retains one bounded
result and always restores a complete screen. When changing it, run the [paired checks
against 1.20.0](../../docs/benchmarks/1.21.0.md). Compare the next write and replies
to an unread control as well as the bytes. Check transport limits after framing.
The [published archive](../../docs/benchmarks/1.21.0.md#published-package) matched the
final candidate byte for byte and reproduced both browser builds.

**[1.22.0](CHANGELOG.md#1220---2026-12-30).** [ADR-054](../../docs/adr/054-link-activation.md)
covers asynchronous link lookup, directory reports and activation after a paint.
Keep filesystem decisions in the host. For replay, run the [receiver cases](test/replay-rows.test.ts)
and [history limits](test/replay-budgets.test.ts). Check the next write and resize
against a live source, including blank attributes and replies. Recheck single-column
grids and detached continuations when the signed engine changes. [Browser sizes](../../docs/benchmarks/browser-downloads.md)
cover this release. The 1.21.0 timings above belong to that release.

**[1.22.1](CHANGELOG.md#1221---2026-12-30).** Reaching the right margin and
restoring the erased history boundary are separate steps. [ADR-053](../../docs/adr/053-terminal-replay-and-line-text.md)
records the failure. Compare cursor replies after a width change separately
from screen differences. A stream can already differ on one measure.
[Published results](../../docs/benchmarks/1.22.1.md) include the two earlier
reply regressions, the patch and the remaining differences. Regenerate those
counts with the recorded pair of packages and seed before changing the reader.
The timed prompts and logs exercise a different workload.

**[Using VT.js instead of ttyd](../../docs/ttyd.md).** The comparison covers [ttyd 1.7.7](https://github.com/tsl0922/ttyd/releases/tag/1.7.7),
tmux 3.6a and VT.js 1.19.1. Keep the process and session host alive between connections
when checking reconnects. Check the shell's process ID, the bytes it accepts and the
command markers visible to the observer. Identical screen text can hide a new process
or a missing command end.

**[1.19.0 session input](../../docs/getting-started.md#send-input-from-the-session-host).**
The host encodes local actions from the live mirror. A [single byte writer](../../docs/getting-started.md#connect-a-pty)
can carry every action, viewer packet and reply. [ADR-039](../../docs/adr/039-nothing-goes-missing-unnoticed.md#input-at-the-pty-boundary)
records when the host can acknowledge a write. Keep the [host tests](test/hosted-input.test.ts)
and the raw PTY check in [check-sessions](../../scripts/check-sessions.mjs) together. Compare what the
program received before and after a viewer attaches, including a legacy coordinate outside UTF-8.

**[1.19.0 passive observation](../../docs/getting-started.md#follow-a-terminal-without-joining-it).**
Use `TerminalReader` for a single read. `ObservableTerminal` adds a coalescing `observe()` iterator
and an ordered `until()` wait on both surfaces. Keep the [shared tests](test/passive-observation.test.ts)
and the [differential checks](test/observation-contract.test.ts) together. An idle monitor must leave
PTY pacing, replies and geometry unchanged. Program exit still allows trailing output. See
[ADR-044](../../docs/adr/044-observation-independence.md#passive-observation).

**[1.19.0 command ID waits](../../docs/getting-started.md#follow-a-known-command).**
Use `commandEnded(id)` for one tracked outcome and `commandEnded()` for the next shell end.
Keep the [one-record history cases](test/command-wait.test.ts) and [Bash and zsh recordings](test/command-output.test.ts)
together. An active wait keeps its record through eviction. A later lookup must report the
loss instead of following the next occupant of the slot. See [ADR-043](../../docs/adr/043-observing-programs-and-commands.md#following-a-known-command).

**[1.19.0 control handoff](../../docs/getting-started.md#hand-off-control).**
Reuse a `SessionControl` across a writer's reconnects. Revoke it when control changes hands.
Keep the [handoff tests](test/session-control.test.ts) and [browser checks](../../scripts/check-sessions.mjs)
together. Lose the first replacement screen and verify the bytes at the PTY. Fresh typing can
start after a loss without replaying the old answer. See [ADR-039](../../docs/adr/039-nothing-goes-missing-unnoticed.md#control-handoff).

**[1.19.0 process output](../../docs/getting-started.md#feed-process-output).**
Pass PTY bytes to `host.ingest`. Keep the [split output tests](test/session-output.test.ts) and
[real PTY checks](../../scripts/check-sessions.mjs) together. Test a join and a skip inside a
character on both an exact byte client and a text client. Compare the next packet and the
screen. [ADR-041](../../docs/adr/041-a-session-keeps-its-viewers-pace-and-size.md#byte-exact-process-output)
records how each path resumes and what a recorder must capture.

**[1.19.0 output completion](../../docs/getting-started.md#wait-for-output-to-drain).**
Keep `endOutput()` separate from process exit. Test both orders and verify that `until(outputDrained())`
reports any unfinished sequence without changing the screen or adding bytes. Keep the
[shared wait tests](test/output-drained.test.ts) and [Bash PTY example](demo/no-viewers.ts)
together. [ADR-044](../../docs/adr/044-observation-independence.md#output-completion) covers
the stream lifetime and ordering of completion inside a callback.

**[WebGL2 follow-up](../../docs/benchmarks/1.18.0/webgl/README.md).** Keep both runs and
distinguish render events from renderer calls, GPU queries and pixel readback. Use the
archived experiment to investigate drawing costs. Retain the WebGL addon in xterm.js
download totals for this path.

**[Current terminal comparison](../../docs/benchmarks/1.19.0.md).** [ADR-049](../../docs/adr/049-end-to-end-terminal-comparisons.md)
separates program replies, captured output and reads by an agent. The [charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html)
open on defaults. Keep direct browser API timings and the one-byte echo with the
[December 27 packages](../../docs/benchmarks/terminals.md). Use the
[replay instructions](../../docs/benchmarks/1.19.0.md#verify-the-results) and run
`bun run check:benchmarks` before measuring. Use `--plan` with the session recorder
to count missing visits. Check the actual browser bundles before reusing a package
measurement. Regenerate chart data with `bun scripts/peers/release-charts.mjs --json`.
Keep the wterm follow-up in its own blocks and withhold results when traffic ends early.
Check other machines before generalizing small differences. Track missing frames separately.

**[WebGL2 with streaming neighbors](../../docs/benchmarks/webgl2-panes/README.md) · 1.19.0.**
[ADR-050](../../docs/adr/050-webgl2-streaming-panes.md) covers geometry, input positioning,
row reuse and glyph storage. Recheck the program reply, the first matching image and each
neighbor’s progress together. Buffer traffic can fall while a response waits for the same
browser frame. Repeat on other displays and GPUs before generalizing small gaps.
Exercise a selection listener that resizes or closes the terminal during a drag.
The old gesture must stop. Selection reads must still reach the engine after memory
growth, even when a nested read needs separate storage.

Check an interrupted glyph batch against the previous complete image, then retry without
another write. The default falls back to Canvas after two storage failures. Explicit GPU
hosts should handle `glyph-storage` in addition to `context-loss-timeout`.

[ADR-051](../../docs/adr/051-offscreen-webgl2.md) keeps OffscreenCanvas opt-in.
Check actual surface selection, host animation, the first matching capture after a
resize and the ordinary fallback when transfer fails. A submitted draw can reach
the HTML element later. Check WebKit with no extra terminal write or forced redraw.

The terminal owns a draw reservation through search, composition, a surface
replacement and a partial write drain. Verify the host overlay after a write.
Ordered control operations alone must leave no reservation for the next burst.
A second submission at one document time can shorten waits at high output rates.
Check which branch a drain reached, how old the six captured images were and
what the revision cost in CPU time and uploaded bytes.

Keep the development comparison tied to its measured commit. Recheck the
published package before promoting any result to the stable charts or README.

### Check before release

1. Verify [CI](../../.github/workflows/ci.yml) on the exact candidate. Run `mise run check` and
   `bun run pack:dry-run` from the repository root. Use an environment with loopback sockets and
   Chromium for `bun scripts/check-scrollback.mjs` (includes Canvas and WebGL2 search),
   `bun scripts/check-sessions.mjs` and `bun scripts/check-appearance.mjs`. Confirm the new API
   examples against a packed install. Build Pages and run `bun scripts/check-benchmark-page.mjs`.
2. Keep [the differential matrix](test/observation-contract.test.ts) and
   [continuation tests](test/observation-independence.test.ts) as controls. Nine reader configurations
   across 270 streams and geometries yielded 2,430 comparisons. Even a height-only shrink with a
   selected empty row changed a cursor report before the fix. Preserve replies, history and the
   next write across disposal, failed allocations and reentrant delivery. Extend coverage to mixed
   readers, repeated resize and eviction sequences. Retain the smallest failing stream as a fixture.
3. Follow the upstream items below independently. An SDK pass verifies mitigation. A raw engine
   pass on a new signed release is needed before retiring it.

### Upstream correctness · signed libghostty-vt 1.1.0

Run `bun docs/upstream/libghostty-vt-1.1.0/repro.mjs all` from the repository root. The signed
[release manifest](wasm/release.json) identifies the binary. The [standalone reproducer](../../docs/upstream/libghostty-vt-1.1.0/repro.mjs)
bypasses the SDK. Exit 1 currently reproduces 15 failed invariants. Rerun each case separately
on a candidate, locate its actual page boundaries and check adjacent control rows. Search for
existing upstream reports and follow the [contribution notes](../../docs/upstream/libghostty-vt-1.1.0/README.md#follow-up)
before submitting anything.

| Priority and evidence | What we know | Next check and exit criterion |
| --- | --- | --- |
| 1. [Search](../../docs/upstream/libghostty-vt-1.1.0/README.md#search) · 7 failures | At 120 × 32, a wrapped word after 382 rows appears in the viewport scan and disappears from full search. Hits can repeat or arrive out of order. | Check the active/history overlap and pruning with a native regression at the boundary. Require complete, unique, newest-first results, including wrapped and compressed history. Compare [SDK ranges](test/search-conformance.test.ts). Both scans can miss a match. An empty result cannot establish absence. |
| 2. [Erased continuations](../../docs/upstream/libghostty-vt-1.1.0/README.md#reflow) · 3 failures | A 4 × 4 terminal widened to six columns can join two hard lines. A reader can change which outcome occurs. The [guard](src/engine/vt/reflow.ts) can inspect only the active primary screen. | Require equal hard breaks, subsequent writes and cursor replies with no pins, tracked cells, a scroll round trip, restore and a hidden primary. Verify the expected text as well as equality. |
| 3. [Growth](../../docs/upstream/libghostty-vt-1.1.0/README.md#growth) · 5 failures | With wrapping disabled, spare capacity changes whether growth copies rows and preserves wrap flags. Equal snapshots can diverge after re-enabling wrap. | Exercise both allocation paths on primary and alternate screens, with wide spacers. Compare flags and the next reflow for two live terminals as well as a restored one. Avoid a snapshot-only workaround. |

Keep [Podman Logs](https://github.com/podman-desktop/podman-desktop/pull/20530) opt-in while
search completeness remains unresolved. Follow [ADR-029](../../docs/adr/029-track-libghostty-vt-stable-releases.md)
for upgrades. Keep native experiments separate from the signed SDK dependency.

### SDK investigations · next experiments

| Work | Evidence and proposal | How to decide |
| --- | --- | --- |
| Capture cost and memory | The [long command fixtures](../../docs/benchmarks/1.17.0.md#command-output) now cover 10,000 rows and an 8,192-column grid. Capture streams from a small suffix and widens until the requested tail is certain. Ghostty still resolves the full semantic extent on marked prompts. | Keep capture opt-in. Measure retained heap over many commands and the native selection cost separately. Compare any new bound with [full formatting](test/command-tail.test.ts) and the [attribution tests](test/command-output.test.ts). |
| Width changes | [Resize cost](../../docs/performance.md#cost-of-observation) was 0.78 ms for 5,000 short lines including native reflow. The guard visits retained rows on width changes. | Measure 1k, 10k and 100k histories, sparse erasures, dense wraps and repeated drag resizes. Isolate the scan from native work. Prefer an upstream invariant to a second mutable row index. |
| Dense search | [Samples](../../docs/benchmarks/search.json) show a 17.92 ms median longest step at 79 hits per row. Final reconciliation can exceed the 3 ms tick budget. | Run `bun scripts/bench-search.mjs` and the [browser probe](../../scripts/check-search.mjs) through the scrollback check. Measure input latency and final count. Try bounded conversion of owned values, cancel on edits and never retain borrowed selections across mutations. |
| Shell coverage | [Recorded waits](../../docs/adr/038.1-what-people-build-around-it.md#finding-4-every-agent-tool-waits-and-most-of-them-guess) matched typed text after 5 ms and silence after 205 ms for a command ending at 1,014 ms. [Bash and zsh fixtures](test/fixtures/shell-commands.json) now exercise shell marks. | Add sanitized fish, PowerShell, SSH and tmux recordings plus output from a background job after a prompt. Compare bulk, split and byte-at-a-time delivery. Verify ambiguous evidence stays unavailable and demonstrate a real consumer using `until`. |
| Process and viewer boundaries | [SessionLifecycle](src/server/lifecycle.ts) stops PTY actions at exit. The [host](src/server/index.ts) isolates synchronous send failures. Transport owners handle asynchronous disconnects. | Exercise delayed close, slow-viewer catch-up across exit, failed reconnects and trailing bytes in a real browser. Confirm one exit per attachment, no duplicate input or output, no reopened command, and no PTY operation after exit. |

### Proposals to revisit

The [original investigation](../../docs/adr/038.1-what-people-build-around-it.md) distinguishes
source inspection, measurements and hypotheses. Its comparison predates these changes. Proposals
1 and 2 led to ADR-043. Appearance and active-viewer sizing are covered by
[ADR-042](../../docs/adr/042-appearance-is-a-value.md) and [ADR-041](../../docs/adr/041-a-session-keeps-its-viewers-pace-and-size.md).

- **Screen changes for viewers without WASM.** Prototype `changes(before, after)` using shared
  immutable lines and scroll displacement. The [vim and less recordings](../../docs/adr/038.1-what-people-build-around-it.md#finding-5-send-bytes-to-whoever-has-the-engine)
  suggest 9% and 13% of whole-screen traffic. Reproduce under one sixth with exact reconstruction
  across reflow, clears and screen switches. Keep sending bytes to viewers with an engine.
- **Adoption.** Validate the [integration proposals](../../docs/adr/038.1-what-people-build-around-it.md#proposals)
  with a real downstream port. The pika comparison passed 17 behaviors in a harness. A deployed port
  and maintainer demand remain unverified. Test Vite, Electron file URLs, strict CSP and a test runner
  against public entry points. Map private imports to supported equivalents. Keep compatibility in
  the adapter and measure which downstream patches can actually disappear.
- **Smaller primitives.** Evaluate a browser screen read that preserves paint damage, an explanatory
  key-routing hook and batched screen-reader announcements without input echo. Start accessibility
  with an ADR. OSC 9 and 777 now report requests. Display and consent stay with the host. Keep
  [command identity](../../docs/adr/037-terminal-documents-and-xterm-migration.md) independent of rows.
- **Deferred.** Revisit inline graphics when the official WASM supports them. Prefer shell recipes
  over bundling scripts. Keep parser replacements out of scope pending new
  [end-to-end measurements](../../docs/adr/040-pay-for-what-changed.md).

## Earlier work queue · 2026-12-11

Historical priorities follow. Use the current checkpoint above for observation and release status.

1. **Make outside reports and pull requests workable.** Move the Chromium checks the ADRs cite into the repository as a
   Playwright suite that never blocks a merge (section 4). Add issue forms: a bug form (browser and OS, package version,
   renderer, steps or bytes to reproduce) and a device form for touch (device, keyboard app, what happened), since the
   device checks of section 4b are left to people who have the devices.
2. **The headless module: done (2026-12-22, ADR-033 and its amendment).** `./headless` is in the package, and the
   browser terminal, the session host and the emulator run on it. What it leaves open is at the end of the amendment.
   `until` and headless search are implemented (ADR-043 and ADR-044). The shared reader, command
   evidence and session exit checks are in `test/observation-contract.test.ts` and `test/command-output.test.ts`.
   Before removing guards, rerun the [raw engine cases](../../docs/upstream/libghostty-vt-1.1.0/README.md)
   on the next signed release alongside those controls. Compare `bun scripts/bench-observation.mjs`
   from the repository root when changing the write or resize path.
3. **A screen-reader mode** (Beyond, below): an ADR first.
4. **Small fixes** (Beyond, below): the `'webgpu'` backend name; `IBuffer.viewportY` and `baseY`; Shift+click
   extends the selection.

## 1. Terminal queries — done (2026-12-03)


libghostty-vt 1.0 answers DA1/DA2/DA3 (a VT220 with ANSI color), XTVERSION (`libghostty`), DECRQM, XTGETTCAP and
the kitty keyboard query with no callback, and OSC 10/11 from the theme colors we set. We wired the rest: XTWINOPS
14/16/18/19 and `CSI ? 996 n` (`vt/reports.ts`), and the cell pixels `ghostty_terminal_resize` keeps, from which
the engine sends mode 2048's report. `test/terminal-queries.test.ts` pins every answer.

- Mode 2031 color scheme reports are covered by [theme tests](test/color-theme.test.ts).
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
  prompt. The headless terminal reports the same steps and commands (`onEvent`).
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

## Mouse gestures — done (2026-12-26)

[ADR-031.2](../../docs/adr/031.2-mouse-gestures.md) covers ownership through release, local selection,
and cancellation. Chromium checks cross-pane drags and input through a raw PTY. Extending an existing
selection with Shift+click remains separate.

## Scrollback byte budget — done (2026-12-26)

`scrollbackBytes` and `mirrorScrollbackBytes` use Ghostty's page limits alongside the existing row targets.
[ADR-033.2](../../docs/adr/033.2-scrollback-byte-budget.md) records the measurements and live eviction rules.

## Previously unwired capabilities

From the 2026-07-29 bump:

- OSC 9 and OSC 777 requests are exposed as data (ADR-043). The application owns consent and display.

From libghostty-vt 1.0 (`release-notes.md`): `ghostty_terminal_paste()`, `ghostty_search_*` and the selection gesture
are wired (docs/adr/031).

## Beyond (unranked)

- Paste, search and selection are the engine's (2026-12-04, docs/adr/031). What it leaves:
  - The engine's viewport as the one on screen, with render-state overscan rows for the sub-row offset of smooth
    scrolling (ADR-031 decision 7). The engine's own autoscroll tick and search scroll remain open.
    Viewport highlighting now borrows the displayed viewport (ADR-031.1).
  - Recheck the [page-boundary cases](../../docs/upstream/libghostty-vt-1.1.0/README.md#search) at the next engine update.
  - Shift+click extends the selection, as Ghostty does (`src/Surface.zig`, `mouseButtonCallback`: a Shift press with a
    selection, after the repeat interval, continues the last gesture as a drag). Never supported here.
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
