# Why the terminal stays responsive

[← Project overview](../README.md) · [Comparison and benchmark methodology](comparison.md#performance-evidence)

Responsiveness comes from how work is scheduled, how much data is rebuilt, and how scrolling responds to input. Compiling an engine to WASM alone does not establish a performance advantage. These are the concrete choices in ghostty-vt-js.

![Rendering pipeline and scrolling design](media/rendering-pipeline.svg)

## The numbers

Measured on one machine: Linux x64, Intel Xeon Platinum 8488C, 32 cores. Every figure below is reproducible with the command beside it.

### Parsing, against xterm.js's engine

| Time to parse 8 MiB, ms, lower is better (median; range over 3 rounds) | ghostty-vt-js (libghostty-vt 1.0.2) | xterm.js (`@xterm/headless` 6.0.0) | Faster by |
|---|---|---|---|
| Plain lines (a build log) | 27 (27–29) | 123 (120–124) | 4.5× |
| A color per word (SGR-heavy) | 82 (81–84) | 141 (138–146) | 1.7× |
| CJK, emoji and combining marks | 47 (47–52) | 116 (107–129) | 2.5× |
| Full-screen redraws (a TUI's frames) | 59 (58–60) | 113 (111–139) | 1.9× |

Node 24.22.1, V8, the JavaScript engine Chrome and Edge run. Under Bun 1.4.5 (JavaScriptCore, Safari's engine) ghostty-vt-js takes about the same time, 28 to 85 ms, and xterm.js 94 to 164 ms: 1.9× to 3.4× faster. As throughput (higher is better), ghostty-vt-js parses 102 to 308 MB/s in Node and xterm.js 60 to 74 MB/s.

How: `bun scripts/bench-parse.ts` in `packages/ghostty-vt-js` (with `node` on PATH; Node runs the same TypeScript sources, no build needed). Each corpus is 8 MiB of UTF-8, rounded up to a whole line, the same bytes for both engines, written in 64 KiB chunks as a PTY delivers them into a 200×50 terminal with 10,000 lines of scrollback. A run is timed from the first write until the engine has parsed the last byte. Each engine runs in a fresh process, which does one warm-up and then takes the median of 7 runs. That is repeated over 3 rounds, alternating which engine goes first. Before any speed is compared, both engines must end on the same screen, cell by cell; the script refuses to report otherwise. Each run also records the process's CPU time, which a busy machine does not raise, and the record keeps the load average. Raw results: [`benchmarks/parse.json`](benchmarks/parse.json).

This measures parsing, the engine's work. It does not measure drawing, input latency or memory.

### Reading a frame for the GPU

A full 200×50 frame is read out of the engine in 0.13 ms (plain text) to 0.70 ms (a style per word): see [below](#avoid-repeated-work-in-the-rendering-path).

### Size and start-up

| | |
|---|---|
| Engine module | 839 KB; 297 KB gzip, 233 KB brotli |
| Fetch and compile, Chrome 156 (from a local server) | 14.7 ms |
| Instantiate, Chrome 156 | 0.6 ms |

Median of 9 page loads, each fetching the module afresh and compiling it with `WebAssembly.compileStreaming`.

## Avoid repeated work in the rendering path

The [GPU frame](../packages/ghostty-vt-js/src/browser-terminal/gpu/core/frame.ts) uses packed typed arrays and a codepoint sidecar rather than constructing one JavaScript object per cell. The [adapter](../packages/ghostty-vt-js/src/browser-terminal/gpu/adapter.ts) reads a shared Ghostty render-state snapshot. This is a data layout intended to reduce object churn in a frequently executed path.

Each row comes out of the engine in one call. libghostty-vt 1.0's `GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW` hands over a row's packed cells, and the [row reader](../packages/ghostty-vt-js/src/browser-terminal/vt/row-cells.ts) decodes them with the bit positions the loaded module's own manifest gives. Only what a packed cell cannot answer costs another call: a style's resolved colors and flags (once per style in a row), a background-only cell's color, and extra codepoints. The GPU frame and the Canvas rows share this reader.

Reading a full 200×50 frame, measured with `bun scripts/bench-render-state.ts` in `packages/ghostty-vt-js` (Bun 1.4.5, Linux x64, Intel Xeon Platinum 8488C; median of 7 runs of 400 frames, parsing excluded):

| Screen | 0.9.0, cell by cell | Row by row | Per frame now |
|---|---|---|---|
| Plain text | 144.8 ns/cell | 13.3 ns/cell | 0.13 ms |
| A style per word | 196.7 ns/cell | 70.1 ns/cell | 0.70 ms |
| Agent UI: styles, wide characters, graphemes, background runs | 151.6 ns/cell | 44.2 ns/cell | 0.44 ms |

These figures time this library's read of the engine's snapshot on one machine. They are not a comparison with another library.

The [glyph atlas](../packages/ghostty-vt-js/src/browser-terminal/gpu/core/glyph-atlas.ts) caches rasterized glyphs. The [WebGL2 renderer](../packages/ghostty-vt-js/src/browser-terminal/gpu/core/webgl2-renderer.ts) draws rectangles and glyphs with instanced draw calls and skips GPU drawing when the frame has no dirty rows and no forced redraw. A change may still require rebuilding and drawing the visible frame; this is not a promise of per-cell incremental GPU uploads.

Canvas 2D remains available. `auto` chooses WebGL2 when context acquisition succeeds; it falls back at acquisition time when WebGL2 is unavailable. Runtime renderer failures are reported to the host, rather than silently promising that every GPU failure recovers automatically.

## Keep output ordered and give other work a turn

The [write queue](../packages/ghostty-vt-js/src/browser-terminal/write-buffer.ts) preserves FIFO ordering and yields between time slices. Output triggered during an engine callback is queued instead of recursively entering the parser. A slice can still exceed its target when a single chunk takes longer to parse; this is cooperative scheduling, not a hard latency bound or background-worker parsing.

Ghostty's [render-state wrapper](../packages/ghostty-vt-js/src/browser-terminal/vt/render-state.ts) provides a shared snapshot for the renderer. The [frame scheduler](../packages/ghostty-vt-js/src/browser-terminal/terminal.ts) respects synchronized output (`DEC 2026`) so an application can finish a logical update before it appears. A [150 ms safety limit](../packages/ghostty-vt-js/src/browser-terminal/frame-hold.ts) releases a stuck hold.

## Make scrolling continuous

The [viewport scroller](../packages/ghostty-vt-js/src/browser-terminal/viewport-scroller.ts) keeps a fractional position during animation. New wheel input changes the existing destination without restarting the animation. Continuous input therefore steers the motion rather than repeatedly starting it from rest.

When output arrives while a user is reading history, the scroller adjusts both the current position and the active destination by the scrollback growth. That preserves the reading position instead of pulling the viewport toward live output. The browser input path also accepts pixel wheel deltas, preserving trackpad precision. `smoothScrollDuration` controls the behavior; `0` selects instant scrolling.

These are implementation properties, not a measured claim that scrolling is smoother than every competing library.

## Read the live showcase metrics

The [showcase](../packages/ghostty-vt-js/demo/showcase.ts) opens with 10,000 styled lines, then demonstrates continuous wheel input, animated true color/Unicode, and synchronized alternate-screen redraws. Every displayed metric is sampled during the run:

| Metric | What it measures | What it does not measure |
|---|---|---|
| Browser frame cadence (fps) | Frequency of `requestAnimationFrame` callbacks in this page | Video FPS, completed GPU frames, or input-to-pixel latency |
| Render CPU p95 (ms) | 95th percentile of synchronous render-call durations in the last roughly 0.5 seconds; includes unchanged-frame checks | Parsing cost, GPU completion time, or total frame cost |
| Styled lines fed to WASM | Completed writes from the opening 10,000-line corpus | Maximum throughput or all historical lines retained |

Cadence depends on the browser, refresh rate, scheduling, and recording overhead. The workload is deliberately paced to be watchable, so lines per second would mostly report the demo's pacing. That is why the overlay shows actual volume rather than advertising throughput. The last displayed window remains visible on the closing card; sampling stops when the active demonstration ends.

The checked-in [recording metadata](media/recording.json) records the browser, backend, WASM hash, and per-chapter measurements. Chapter summaries cover each full chapter; the onscreen numbers cover rolling windows. The MP4 and GIF are encoded at lower frame rates than the browser's cadence, so watch the live page to assess motion at your display's refresh rate.

For measurements without recording, use the [Canvas/GPU scroll harness](comparison.md#performance-evidence). For cross-library claims, follow the reproducible methodology there and publish the raw results. No competitive speed ranking has been established yet.
