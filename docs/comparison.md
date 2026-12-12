# Comparing web terminal libraries

The original comparison dates to September 28, 2026. We updated the libghostty-vt information on December 11, 2026. This comparison describes the integrations exposed by this repository and the upstream sources below. It does not certify full VT conformance or rank runtime performance.

## The architectural difference

Both ghostty-vt-js and Coder's ghostty-web bring Ghostty's VT engine to the browser through WebAssembly. The distinction is the embedding contract.

ghostty-vt-js runs libghostty-vt [1.1.0](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0) as Ghostty builds, signs and publishes it, and calls it through the public C ABI. The TypeScript declarations, enums and struct layouts are generated from that release's own ABI manifest (`ghostty_type_json()`) and headers; callbacks use the exported function table. Browser and headless surfaces share the WASM integration. See the [architecture](architecture.md), the [generated ABI](../packages/ghostty-vt-js/src/wasm/abi.ts), the [release record](../packages/ghostty-vt-js/wasm/release.json) and [ADR-029](adr/029-track-libghostty-vt-stable-releases.md).

Coder's implementation uses a [custom WASM API patch](https://github.com/coder/ghostty-web/blob/1858a5947767a3e1c9e98dbf53b2ff87fedb2aab/patches/ghostty-wasm-api.patch), a [Canvas renderer](https://github.com/coder/ghostty-web/blob/1858a5947767a3e1c9e98dbf53b2ff87fedb2aab/lib/renderer.ts), and a [public API](https://github.com/coder/ghostty-web/blob/1858a5947767a3e1c9e98dbf53b2ff87fedb2aab/lib/index.ts) organized around xterm.js compatibility. Its [README](https://github.com/coder/ghostty-web/tree/1858a5947767a3e1c9e98dbf53b2ff87fedb2aab#readme) describes that direction. These links pin the reviewed implementation, rather than assuming future releases keep the same design. On December 3, 2026, its `main` branch pinned Ghostty at [`5714ed07a`](https://github.com/ghostty-org/ghostty/commit/5714ed07a1012573261b7b7e3ed2add9c1504496) (December 1, 2025), 5,708 commits before libghostty-vt 1.0.2 and before the first stable libghostty-vt release.

Using the public ABI removes this project's need to maintain a custom Ghostty API patch. Since libghostty-vt 1.0 the ABI is stable within a major version: a minor release only adds functions, types, enum values and sized-struct fields (`stability.md` in Ghostty's libghostty-vt documentation). An upgrade within 1.x is `mise run wasm:update` and the tests; new engine features still need browser-side implementation. See the [upstream update process](../AGENTS.md#upstream-changes).

## What the README table means

| Area | ghostty-vt-js | coder/ghostty-web | xterm.js |
|---|---|---|---|
| Engine and its source | libghostty-vt 1.1.0, Ghostty's signed release module, recorded in `wasm/release.json` | Ghostty `5714ed07a`, built from source with Zig and [a patch](https://github.com/coder/ghostty-web/blob/835eb2749f640a139693bb64fd67de3c1b50a598/patches/ghostty-wasm-api.patch); its README says it "will eventually consume a native Ghostty WASM distribution once available" | Its own TypeScript engine |
| Engine upgrades | `mise run wasm:update` verifies the release's minisign signatures and checksum, moves the Ghostty pin to its tag and regenerates the bindings; `test/release.test.mts` checks the result | Rebuild with Zig and carry the patch | — |
| Renderer | WebGL2 and Canvas 2D | Canvas 2D ([`lib/renderer.ts`](https://github.com/coder/ghostty-web/blob/835eb2749f640a139693bb64fd67de3c1b50a598/lib/renderer.ts)) | DOM, WebGL2 addon |
| Headless surface | Included; text, HTML, ANSI, and a replay with modes and cursor | Browser-focused public API, one entry point | Separate `@xterm/headless`; serialize addon |
| Session integration | Included React adapter, protocol, PTY host, geometry arbitration, watchers | Terminal API and a demo server | Terminal API and addons; application supplies session integration |
| Shell integration (OSC 133) | The engine's prompt marks: an event for each command that ends, with its exit code; prompt jumps on Ghostty's keys; a command's output as a selection; snapshots keep the marks | No API; "prompt" appears only in its engine patch (GitHub code search, `835eb27`) | Not in the library; applications build it on markers, as VS Code does with its own OSC 633 ([xterm.js#5807](https://github.com/xtermjs/xterm.js/issues/5807)) |
| Ligatures | On by default in both renderers: the sequences VS Code and xterm.js join (Iosevka's `calt` set) are drawn together, so the browser forms the font's ligature; none across a color change, a selection edge or the cursor | None found (GitHub code search for "ligature" in the repository: no results, `835eb27`) | `@xterm/addon-ligatures`: the font's tables through Local Font Access (Chromium, with a permission), else the same list; open WebGL defects ([xterm.js#3303](https://github.com/xtermjs/xterm.js/issues/3303)) |
| API approach | Familiar `Terminal`, `write`, `onData`; explicit geometry protocol | xterm.js API compatibility: "change your import" | Established xterm.js API and addon ecosystem |
| Screen-reader support | No equivalent screen-reader mode implemented | No equivalent mode documented in reviewed API | Documented screen-reader mode |

| Claim about this library | Implementation evidence |
|---|---|
| Ghostty's own release, unpatched, and verified upgrades | [Release record](../packages/ghostty-vt-js/wasm/release.json), [update script](../packages/ghostty-vt-js/scripts/update-wasm.ts), [generated ABI](../packages/ghostty-vt-js/src/wasm/abi.ts), [release test](../packages/ghostty-vt-js/test/release.test.mts), [ADR-029](adr/029-track-libghostty-vt-stable-releases.md) |
| WebGL2 with Canvas compatibility path | [Backend selection](../packages/ghostty-vt-js/src/browser-terminal/gpu/create-renderer.ts), [glyph atlas](../packages/ghostty-vt-js/src/browser-terminal/gpu/core/glyph-atlas.ts), [row reader](../packages/ghostty-vt-js/src/browser-terminal/vt/row-cells.ts) |
| Headless text, HTML, and ANSI | [Headless API](../packages/ghostty-vt-js/src/terminal-screen-emulator/index.ts), [tests](../packages/ghostty-vt-js/test/terminal-screen-emulator.test.mjs) |
| Shared geometry and session integration | [Protocol](../packages/ghostty-vt-js/src/protocol/index.ts), [PTY host](../packages/ghostty-vt-js/src/server/index.ts), [React adapter](../packages/ghostty-vt-js/src/react/index.tsx), [replay tests](../packages/ghostty-vt-js/test/replay.test.mts), [watcher tests](../packages/ghostty-vt-js/test/watchers-and-links.test.mts) |
| Ordered writes and engine effects | [Write queue](../packages/ghostty-vt-js/src/browser-terminal/write-buffer.ts), [callback integration](../packages/ghostty-vt-js/src/browser-terminal/vt/effects.ts), [tests](../packages/ghostty-vt-js/test/browser-terminal-effects.test.mts) |
| Remaining feature gaps | [Capability map](../packages/ghostty-vt-js/src/browser-terminal/AGENTS.md#capability-map--where-to-look-when-building-further), [work queue](../packages/ghostty-vt-js/NEXT.md) |

“Included” means exported by this package; it does not mean another library cannot implement the same integration. The PTY host accepts an application-provided `PtyHandle`; process creation and access policy remain application responsibilities. React reconnects require a server that retains and reattaches sessions; the local demo creates a fresh PTY per WebSocket.

xterm.js has an established API/addon ecosystem, a separate headless package, a WebGL2 addon, and documented accessibility options. Its [README and addon list](https://github.com/xtermjs/xterm.js#readme), [public API](https://github.com/xtermjs/xterm.js/blob/master/typings/xterm.d.ts), and [screen-reader option](https://xtermjs.org/docs/api/terminal/interfaces/iterminaloptions/#screenreadermode) are the sources for those entries. These links follow upstream and may change. Accessibility and existing addon compatibility can be decisive reasons to choose xterm.js.

The “no equivalent mode documented” entry for ghostty-web is limited to the reviewed public API; it is not an accessibility audit. This project has not established screen-reader parity either.

## Performance evidence

This repository has a parser benchmark against xterm.js's engine and a Canvas-versus-GPU scroll harness. The parser benchmark's results, method and raw data are in [the numbers](performance.md#the-numbers); it meets the list below for parser throughput. The scroll harness:

```bash
PERF=1 mise run demo
# http://localhost:4200/?left=canvas&right=gpu&scroll=auto
```

Each pane receives 10,000 lines in an independent PTY session. The client scrolls each pane in sequence, reporting render-call CPU durations and page-wide animation-frame cadence/long tasks. See the [scenario](../packages/ghostty-vt-js/demo/app.tsx) and [statistics](../packages/ghostty-vt-js/demo/perf-stats.ts). Leave the optional `handicap` parameter unset for measurements; it deliberately adds CPU work to calibrate the instrument.

The renderer timer measures synchronous work, including submission, but not completion on the GPU. Page cadence is shared by both panes. Neither metric establishes input-to-pixel latency, parsing throughput, or a speedup over a different library. The README recording is paced for readability; its [live metrics](performance.md#read-the-live-showcase-metrics) describe that capture and supply no comparative benchmark evidence.

Before publishing a competitive performance table, record:

1. Exact library versions, Ghostty pins/WASM hashes, OS, CPU/GPU, browser, device-pixel ratio, font, and grid dimensions.
2. Identical byte corpora and scrollback limits, with separate ASCII, SGR-heavy, Unicode, and full-screen redraw workloads. Check final screen correctness before comparing speed.
3. Separate cold initialization, parser throughput, sustained rendering, input-to-pixel latency, and memory growth. Use matching GPU backends and report Canvas separately.
4. Warm-up, repeated trials in isolated pages, randomized library order, and median/p95 plus variation. Separate transport/PTY cost from the emulator and renderer.
5. The runnable harness, raw results, and exact reproduction commands. Measure without video capture or developer tools attached.

The supported cross-library claim is parsing time against `@xterm/headless`, as measured there: 1.7× to 4.5× faster in Node (V8). Drawing, input-to-pixel latency and memory have no comparative evidence yet, so there is no claim about them. The case for this library rests on that measured parser, its upstream C-ABI integration, and the browser, headless and session surfaces built around it.

## Provenance and maintenance

Coder's ghostty-web was the original inspiration and a source for portions of this browser layer. xterm.js also informs the write queue. Attribution is preserved in source headers and [third-party notices](../THIRD_PARTY_NOTICES.md).

On December 3, 2026, ghostty-web's main branch ended at [835eb27, November 18, 2026](https://github.com/coder/ghostty-web/commit/835eb2749f640a139693bb64fd67de3c1b50a598). The engine versions above describe what each project runs today; this comparison makes no claim about another project's future maintenance or bug count.
