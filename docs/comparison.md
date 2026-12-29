# Comparing web terminal libraries

Choosing how to serve a shell in a browser? [Compare VT.js with ttyd](ttyd.md) to see
what happens when a tab closes, where tmux fits and what your application needs to run.

The feature review below used [ghostty-web at d38d37652](https://github.com/coder/ghostty-web/tree/d38d37652) and xterm.js 6.0.0 on December 22, 2026. On December 26 we checked the engine and accessibility entries against [f027daf](https://github.com/coder/ghostty-web/tree/f027daf0840c4907efc66495dac9cc87b0ac159e) and measured both published ghostty-web variants. [Compare the four releases](benchmarks/1.19.0.md). The feature review includes upstream development work. The stable benchmarks use published releases. A [separate study](benchmarks/webgl2-panes/README.md) covers WebGL2 in the 1.19.0 release candidate.

For a first visit, [compare complete browser downloads](benchmarks/browser-downloads.md).
The report counts CSS and WASM, distinguishes the two wterm engines and separates
the initial script from the cost of opening a terminal.

## The architectural difference

Ghostty VT.js 1.18.0 and Coder's `ghostty-web@0.4.0-next.66.gf027daf` run [identical libghostty-vt 1.1.0 WebAssembly](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/ghostty-build.json). They differ in what they build around it. Here the core is a terminal without a screen, which the browser terminal and the session host run on. ghostty-web is a browser terminal with xterm.js's API.

ghostty-vt-js runs libghostty-vt [1.1.0](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0) as Ghostty builds, signs and publishes it, and calls it through the public C ABI. The TypeScript declarations, enums and struct layouts are generated from that release's own ABI manifest (`ghostty_type_json()`) and headers; callbacks use the exported function table. Browser and headless surfaces share the WASM integration. See the [architecture](architecture.md), the [generated ABI](../packages/ghostty-vt-js/src/wasm/abi.ts), the [release record](../packages/ghostty-vt-js/wasm/release.json) and [ADR-029](adr/029-track-libghostty-vt-stable-releases.md).

ghostty-web [moved to that module on December 18, 2026](https://github.com/coder/ghostty-web/commit/5946cc1f2) and records it in [`ghostty-build.json`](https://github.com/coder/ghostty-web/blob/d38d37652/ghostty-build.json). The measured 0.4.0 release uses Ghostty at [`5714ed07a`](https://github.com/ghostty-org/ghostty/commit/5714ed07a1012573261b7b7e3ed2add9c1504496) (December 1, 2025), built from source with [a patch](https://github.com/coder/ghostty-web/tree/v0.4.0/patches). It draws with [Canvas 2D](https://github.com/coder/ghostty-web/blob/d38d37652/lib/renderer.ts), and its [README](https://github.com/coder/ghostty-web/tree/d38d37652#readme) describes the goal as xterm.js compatibility.

Neither project has to maintain a patch to Ghostty for this. Since libghostty-vt 1.0 the ABI is stable within a major version: a minor release only adds functions, types, enum values and sized-struct fields (`stability.md` in Ghostty's libghostty-vt documentation). An upgrade within 1.x is `mise run wasm:update` and the tests; new engine features still need browser-side implementation. See the [upstream update process](development.md#upgrade-libghostty-vt).

## In detail

| Area | ghostty-vt-js | coder/ghostty-web | xterm.js |
|---|---|---|---|
| Engine and its source | libghostty-vt 1.1.0, Ghostty's signed release module, recorded in `wasm/release.json` | The same module, recorded in [`ghostty-build.json`](https://github.com/coder/ghostty-web/blob/d38d37652/ghostty-build.json). In 0.4.0, a patched build of Ghostty `5714ed07a` | Its own TypeScript engine |
| Engine upgrades | `mise run wasm:update` verifies the release's minisign signatures and checksum, moves the Ghostty pin to its tag and regenerates the bindings; `test/release.test.mts` checks the result | Change the version and checksum; [a script](https://github.com/coder/ghostty-web/blob/d38d37652/scripts/fetch-wasm.ts) downloads the module and compares its SHA-256 | — |
| Renderer | Automatic WebGL2 with Canvas 2D fallback, or Canvas only | Canvas 2D ([`lib/renderer.ts`](https://github.com/coder/ghostty-web/blob/d38d37652/lib/renderer.ts)) | DOM, WebGL2 addon |
| Headless surface | Included; the screen as data, text, HTML and ANSI; events, replies and input encoding; snapshots, and a replay limited by rows or bytes | None documented. It exports its [engine classes](https://github.com/coder/ghostty-web/blob/d38d37652/lib/index.ts) "for advanced usage", and a terminal can give a snapshot | Separate `@xterm/headless`; serialize addon |
| Session integration | Included React component, `attachTerminal` for any other page, protocol, PTY host, geometry arbitration, watchers, slow viewers that skip to the current screen | Terminal API and a demo server | Terminal API and addons; application supplies session integration |
| Shell integration (OSC 133) | The engine's prompt marks: an event for each command that ends, with its exit code; prompt jumps on Ghostty's keys; a command's output as a selection; snapshots keep the marks | Prompt jumps ([`scrollPrompts`](https://github.com/coder/ghostty-web/blob/d38d37652/lib/terminal.ts)); no command events found | Not in the library; applications build it on markers, as VS Code does with its own OSC 633 ([xterm.js#5807](https://github.com/xtermjs/xterm.js/issues/5807)) |
| Ligatures | On by default in both renderers: the sequences VS Code and xterm.js join (Iosevka's `calt` set) are drawn together, so the browser forms the font's ligature; none across a color change, a selection edge or the cursor | None found in its source | `@xterm/addon-ligatures`: the font's tables through Local Font Access (Chromium, with a permission), else the same list; open WebGL defects ([xterm.js#3303](https://github.com/xtermjs/xterm.js/issues/3303)) |
| API approach | Its own, with an explicit grid. `Terminal`, `write` and `onData` have familiar names. The optional `/xterm` adapter has xterm.js's common calls | xterm.js API compatibility: "changing your import" | Established xterm.js API and addon ecosystem |
| Screen-reader support | No equivalent screen-reader mode implemented | [Experimental `screenReaderMode` in the measured prerelease](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/README.md#accessible-output-experimental) | Documented screen-reader mode |

| Claim about this library | Implementation evidence |
|---|---|
| Ghostty's own release, unpatched, and verified upgrades | [Release record](../packages/ghostty-vt-js/wasm/release.json), [update script](../packages/ghostty-vt-js/scripts/update-wasm.ts), [generated ABI](../packages/ghostty-vt-js/src/wasm/abi.ts), [release test](../packages/ghostty-vt-js/test/release.test.mts), [ADR-029](adr/029-track-libghostty-vt-stable-releases.md) |
| WebGL2 with Canvas compatibility path | [Backend selection](../packages/ghostty-vt-js/src/browser-terminal/gpu/create-renderer.ts), [glyph atlas](../packages/ghostty-vt-js/src/browser-terminal/gpu/core/glyph-atlas.ts), [row reader](../packages/ghostty-vt-js/src/engine/vt/row-cells.ts) |
| Headless screen as data, text, HTML and ANSI | [Headless terminal](../packages/ghostty-vt-js/src/headless/index.ts), [tests](../packages/ghostty-vt-js/test/headless.test.ts), [replay tests](../packages/ghostty-vt-js/test/headless-replay.test.ts), [what a bundle contains](../packages/ghostty-vt-js/test/headless-bundle.test.ts) |
| Shared geometry and session integration | [Protocol](../packages/ghostty-vt-js/src/protocol/index.ts), [PTY host](../packages/ghostty-vt-js/src/server/index.ts), [React adapter](../packages/ghostty-vt-js/src/react/index.tsx), [replay tests](../packages/ghostty-vt-js/test/replay.test.mts), [watcher tests](../packages/ghostty-vt-js/test/watchers-and-links.test.mts) |
| Ordered writes and engine effects | [Write queue](../packages/ghostty-vt-js/src/browser-terminal/write-buffer.ts), [callback integration](../packages/ghostty-vt-js/src/engine/vt/effects.ts), [tests](../packages/ghostty-vt-js/test/browser-terminal-effects.test.mts) |
| Remaining feature gaps | [Capability map](capabilities.md), [work queue](../packages/ghostty-vt-js/NEXT.md) |

“Included” means exported by this package; it does not mean another library cannot implement the same integration. The PTY host accepts an application-provided `PtyHandle`; process creation and access policy remain application responsibilities. React reconnects require a server that retains and reattaches sessions; the local demo creates a fresh PTY per WebSocket.

xterm.js has an established API/addon ecosystem, a separate headless package, a WebGL2 addon, and documented accessibility options. Its [README and addon list](https://github.com/xtermjs/xterm.js#readme), [public API](https://github.com/xtermjs/xterm.js/blob/master/typings/xterm.d.ts), and [screen-reader option](https://xtermjs.org/docs/api/terminal/interfaces/iterminaloptions/#screenreadermode) are the sources for those entries. These links follow upstream and may change. This library has no screen-reader mode, and its `/xterm` adapter doesn't run xterm.js's addons.

The prerelease exposes the visible viewport as text and announces changes. Its authors report keyboard testing in Chromium and identify assistive technology testing as outstanding. We haven't evaluated that mode with a screen reader.

## Open xterm.js issues that don't occur here

All of these were open on December 22, 2026.

| xterm.js issue | Here |
|---|---|
| Unicode and emoji widths: [#2668](https://github.com/xtermjs/xterm.js/issues/2668), [#2693](https://github.com/xtermjs/xterm.js/issues/2693) (2020) | Ghostty's grapheme-cluster widths: ZWJ sequences, flags and skin tones take two cells and stay whole |
| Ligatures with WebGL: [#3303](https://github.com/xtermjs/xterm.js/issues/3303) (2021) | Ligatures in both renderers, broken at a color change, a selection edge and the cursor |
| Touch: [#5377](https://github.com/xtermjs/xterm.js/issues/5377) | Pan, fling, tap, long press to select, pinch to zoom |
| IME: [#4486](https://github.com/xtermjs/xterm.js/issues/4486), [#5839](https://github.com/xtermjs/xterm.js/issues/5839), [#6336](https://github.com/xtermjs/xterm.js/issues/6336) | Composition drawn at the cursor; the preedit stays visible at the right edge |
| Keys: [#5823](https://github.com/xtermjs/xterm.js/issues/5823), [#4904](https://github.com/xtermjs/xterm.js/issues/4904) | Ghostty's encoder with the full kitty protocol; `macOptionIsMeta` |
| Wheel: [#6181](https://github.com/xtermjs/xterm.js/issues/6181), [#6105](https://github.com/xtermjs/xterm.js/issues/6105), [#5194](https://github.com/xtermjs/xterm.js/issues/5194) | Fractional wheel deltas accumulate; alternate-scroll mode |
| Shell integration: [#5807](https://github.com/xtermjs/xterm.js/issues/5807) | Prompt jumps, command events with exit codes, output selection |
| Reattach: [#6232](https://github.com/xtermjs/xterm.js/issues/6232), [#6233](https://github.com/xtermjs/xterm.js/issues/6233) | A compatible snapshot preserves state such as saved cursors and pending wraps |
| Many terminals per page: [#4379](https://github.com/xtermjs/xterm.js/issues/4379), [#6258](https://github.com/xtermjs/xterm.js/issues/6258) | A terminal whose WebGL context is reclaimed continues on Canvas |
| Content Security Policy: [#4445](https://github.com/xtermjs/xterm.js/issues/4445) | No inline styles |
| VT correctness: [#6302](https://github.com/xtermjs/xterm.js/issues/6302), [#6304](https://github.com/xtermjs/xterm.js/issues/6304), [#6305](https://github.com/xtermjs/xterm.js/issues/6305), [#6317](https://github.com/xtermjs/xterm.js/issues/6317) | Handled by Ghostty’s VT engine |

How far each is checked:

- Tests in this repository run the engine for the last row, the widths and the reattach row.
- Ligatures, keys, wheel, touch, IME placement and shell integration have tests of their rules. How they behave in a page was checked in desktop Chromium when each was built. Those checks are [not in the repository yet](../packages/ghostty-vt-js/NEXT.md).
- Touch has not been tried on a real phone.

## Performance evidence

The [December 28 comparison](benchmarks/1.19.0.md) checks the VT.js 1.19.0
release against the measured code. The [charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html)
open on default renderers. Choose a specific renderer to see optional setups.
Chrome and headless results cover all four libraries. The Firefox and WebKit
follow-up pairs VT.js with wterm.

| Published package | Default renderer | Other browser path tested | Agent interface |
| --- | --- | --- | --- |
| VT.js 1.19.0 | Automatic, WebGL2 here | OffscreenCanvas or Canvas-only import | `/headless` |
| xterm.js 6.0.0 | DOM | [WebGL addon 0.19.0](https://github.com/xtermjs/xterm.js/blob/6.0.0/addons/addon-webgl/README.md) | `@xterm/headless` |
| ghostty-web 0.4.0 | Canvas 2D | — | `Ghostty.createTerminal` |
| [wterm 0.6.2](https://github.com/vercel-labs/wterm) | DOM | WebGL option | `@wterm/core` |

A [local PTY test](benchmarks/terminals/README.md#a-real-terminal-session) measures
a trusted key through a verified program reply and, in a separate pass, through
receipt of the captured terminal image. The [December 27 archive](benchmarks/terminals.md#browser-api) also tests
direct browser writes through the cursor reply. Agent results include the cost of obtaining
usable UTF-8 bytes. Each test verifies its output.

The [seven-pane study](benchmarks/webgl2-panes/README.md) uses wterm 0.6.1
and the VT.js 1.19.0 release candidate. Its
[charts](https://gkoreli.github.io/ghostty-vt-js/webgl2-panes/) compare
the default WebGL2 surface and the OffscreenCanvas option under load.
Check the program reply, the matching image, CPU time and whether the
other panes kept up.

The [release archive](benchmarks/1.18.0.md) retains the earlier same-engine
Canvas and WebGL2 investigations. Use those for specific implementation questions.
The stable ghostty-web package carries a different engine from its prerelease.

The [engineering notes](performance.md) cover engine startup, session and frame measurements. To run the Canvas and WebGL2 scrolling comparison, start the demo with the performance workload.

```bash
PERF=1 mise run demo
# http://localhost:4200/?left=canvas&right=gpu&scroll=auto
```

Each pane receives 10,000 lines in an independent PTY session. The client scrolls each pane in sequence, reporting render-call CPU durations and page-wide animation-frame cadence/long tasks. See the [scenario](../packages/ghostty-vt-js/demo/app.tsx) and [statistics](../packages/ghostty-vt-js/demo/perf-stats.ts). Leave the optional `handicap` parameter unset for measurements; it deliberately adds CPU work to calibrate the instrument.

The renderer timer measures synchronous work, including submission, but not completion on the GPU. Page cadence is shared by both panes. Neither metric establishes input-to-pixel latency, parsing throughput, or a speedup over a different library. The [renderer showcase](performance.md#read-the-live-showcase-metrics) reports live measurements of a paced workload. Use the same input and timing boundaries for a comparative benchmark.

Before publishing a competitive performance table, record:

1. Exact library versions, Ghostty pins/WASM hashes, OS, CPU/GPU, browser, device-pixel ratio, font, and grid dimensions.
2. Identical byte corpora and scrollback limits, with separate ASCII, SGR-heavy, Unicode, and full-screen redraw workloads. Check final screen correctness before comparing speed.
3. Separate cold initialization, parser throughput, sustained rendering, input-to-pixel latency, and memory growth. Use matching GPU backends and report Canvas separately.
4. Warm-up, repeated trials in isolated pages, randomized library order, and median/p95 plus variation. Separate transport/PTY cost from the emulator and renderer.
5. The runnable harness, raw results, and exact reproduction commands. Measure without video capture or developer tools attached.



## Provenance and maintenance

Coder's ghostty-web was the original inspiration and a source for portions of this browser layer. xterm.js also informs the write queue. Attribution is preserved in source headers and [third-party notices](../THIRD_PARTY_NOTICES.md).

ghostty-web is in active development, so this page can fall behind. It makes no claim about another project's future or its bugs.
