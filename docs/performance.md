# Why the terminal stays responsive

[← Project overview](../README.md) · [Comparison and benchmark methodology](comparison.md#performance-evidence)

Responsiveness comes from how work is scheduled, how much data is rebuilt, and how scrolling responds to input. Compiling an engine to WASM alone does not establish a performance advantage. These are the concrete choices in ghostty-vt-js.

![Rendering pipeline and scrolling design](media/rendering-pipeline.svg)

## The numbers

### Stable browser and headless terminals on an Apple M5

[Four-library results](benchmarks/1.19.0.md) · [Interactive charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html) · [Protocol and raw evidence](benchmarks/1.19.0.md#verify-the-results) · [ADR-049](adr/049-end-to-end-terminal-comparisons.md)

Choose the endpoint your application cares about. For a TUI waiting for the
terminal, measure the correct reply reaching the process. For an interactive
viewer, check whether a marker reached the captured browser image. For a headless
agent, include serialization to usable bytes. An optimization can reduce the cost
of drawing without moving the work into an earlier rendering opportunity.

The browser defaults to `auto`, which tries WebGL2 first. The two renderers share
the input queue, terminal core, replies, frame scheduling and row reader. Canvas
can combine background fills. WebGL2 maintains row geometry and a glyph atlas.
Visible buffer rows come from a frame snapshot. The write callback signals
parsing. Wait for `onRender` to place an overlay on the newly drawn rows.

### Browser download

[Where the bytes go](benchmarks/browser-downloads.md) compares the full download with the
smaller script needed for initialization. It breaks down the signed engine, checks wterm with
both its built-in and optional Ghostty cores and shows how to [defer a terminal](getting-started.md#load-a-terminal-on-demand).
The static inspection reuses the existing peer measurements. It makes no new latency claim.

### Six terminals streaming beside a seventh

With six neighboring streams, Chrome 159 on an Apple M5 captured
the answer in **18.41 ms** at the median with VT.js OffscreenCanvas,
33.83 ms with default WebGL2, 33.35 ms with xterm.js WebGL2 and
34.92 ms with wterm WebGL2. The default and the xterm.js addon were close
enough to change order between cycles. All four captured 320/320 answers.

In a separate pass the program received a verified cursor reply in
**1.57 ms** with OffscreenCanvas, 10.03 ms with default VT.js, 9.52 ms
with xterm.js WebGL2 and 10.40 ms with wterm WebGL2. OffscreenCanvas
used more main-thread CPU than default VT.js, 12.88% versus 8.61% of
a core. See the [1.19.0 results with wterm 0.6.2](benchmarks/1.19.0.md)
for 95th percentiles, repeats and the DOM and Canvas alternatives.

The [renderer decision](adr/050-webgl2-streaming-panes.md) explains how the
terminal handles the initial resize notification, avoids layout for a hidden
cursor in an inactive pane and grows glyph storage without discarding clean rows.

The browser can postpone delivery of output to JavaScript when a window
frame is pending after a key. An [opt-in WebGL2 surface](adr/051-offscreen-webgl2.md)
lets the renderer submit a draw after a completed drain without always
requesting that window frame. `offscreenCanvas` defaults to `false`.

The [earlier WebGL2 investigation](https://gkoreli.github.io/ghostty-vt-js/webgl2-panes/)
used wterm 0.6.1. Its [traces](benchmarks/webgl2-panes/results.md#separate-chrome-traces)
follow socket delivery and drawing. Independent markers measure how
current each neighboring pane was when the next key went out.

The transferred surface also helped when the active pane itself
streamed. The default reached half the responses sooner for four
large commands. A second submission at the same document time can
keep log images fresh under a faster stream. It sends more data to the
GPU. See the [controlled measurement](benchmarks/webgl2-panes/results.md#what-did-the-second-submission-cost).

A host that continuously requests animation frames can change which
setup works best. In [the placement test](benchmarks/webgl2-panes/results.md#how-did-each-layout-compare-with-the-other-libraries)
with this loop running, Chrome captured half the answers by 24.88 ms
with only the active pane transferred and 33.97 ms with only the six
logs transferred. Without that loop the same two times were 27.15 and
18.47 ms. Check the [setup and timing limits](benchmarks/webgl2-panes/README.md#when-to-use-offscreencanvas)
using your own page.

### Historical measurements

The [1.18.0 archive](benchmarks/1.18.0.md) separates
[Canvas paint and reply work](benchmarks/1.18.0.md#canvas) and
[WebGL2 renderer calls and GPU queries](benchmarks/1.18.0/webgl/README.md).
See [ADR-047](adr/047-queued-output-and-canvas.md) and
[ADR-048](adr/048-input-views-and-reply-delivery.md) for the implementation.
The [development controls](benchmarks/canvas.md) preserve earlier experiments.

<details>
<summary>Earlier Apple M5 measurements and the workloads behind them</summary>

### Version 1.17.0 on an Apple M5

[Tables, raw samples, controls and commands](benchmarks/1.17.0.md)

Using the packed headless API, an 8 MiB build log took 9.51 ms on Node 24.22.2 and 8.69 ms
on Bun 1.5.0. The same bytes took 57.68 and 38.89 ms with `@xterm/headless` 6.0.0.
With a color per word the Node gap narrowed to 45.30 versus 73.67 ms. All four corpora use
the same [public write harness](../packages/ghostty-vt-js/scripts/bench-parse.ts).
See the [release report](benchmarks/1.17.0.md) for agent reads, process and engine memory,
tree shaking, session handoff and which Canvas workloads favored each package.

Keep the older samples below as historical measurements. In particular, the older parser
benchmarks used the low-level Ghostty terminal. They omitted the public headless effects
and tracking of unfinished input. Comparing their elapsed times with 1.17.0 would mix two
different operations.

### Version 1.12.0 on an Apple M5

Each cell gives the median time in milliseconds to parse **8 MiB** and the range of three round medians. Lower is better. [The method is below](#parsing-against-xtermjss-engine). [Raw results](benchmarks/parse-1.12.0.json)

| Runtime | Output | ghostty-vt-js | `@xterm/headless` 6.0.0 | Ratio |
|---|---|---:|---:|---:|
| Node 24.22.2 | Plain lines | 8.3 (8.3–8.4) | 56.2 (55.8–57.2) | 6.7× |
| Node 24.22.2 | A color per word | 43.1 (42.5–43.4) | 72.0 (71.8–72.9) | 1.7× |
| Node 24.22.2 | CJK and combining marks | 26.2 (26.1–26.3) | 51.5 (51.0–51.6) | 2.0× |
| Node 24.22.2 | Full-screen redraws | 28.9 (28.7–29.0) | 52.9 (52.8–54.0) | 1.8× |
| Bun 1.4.5 | Plain lines | 7.6 (7.4–7.6) | 39.0 (38.7–41.4) | 5.2× |
| Bun 1.4.5 | A color per word | 38.7 (38.3–38.8) | 59.6 (59.1–60.2) | 1.5× |
| Bun 1.4.5 | CJK and combining marks | 25.5 (25.3–25.6) | 42.7 (42.3–43.2) | 1.7× |
| Bun 1.4.5 | Full-screen redraws | 27.9 (27.7–29.3) | 69.0 (68.7–69.3) | 2.5× |

[The session benchmark](#session-ingest-and-reattach) on the same machine took 4.97 ms to ingest, 0.16 ms to attach by snapshot and 0.15 ms by replay. [Raw results](benchmarks/session-1.12.0.json). Version 1.11.1 took 4.9–5.1, 0.15 and 0.11–0.12 ms there. The later replay carried more data, including the cursor's shape, the title and lines that stay joined.

### The path a person sees

Three pairs of runs, 1.13.0 and [the change after it](adr/040-pay-for-what-changed.md) in turns. Each value is the median of the three. Chrome 159 on an Apple M5, WebGL2, 160×48. [Raw results](benchmarks/path.json)

| | 1.13.0 | After ADR-040 |
|---|---:|---:|
| Page thread busy, one streaming pane | 8.6% | 2.4% |
| Page thread busy, six streaming panes | 40.4% | 5.0% |
| Drawing one frame of a streaming pane, CPU | 1.2 ms | 0.1 ms |
| A key press until its frame is drawn, median and p95 | 4.7 and 17.7 ms | 4.1 and 18.7 ms |
| The same beside six streaming panes | 10.9 and 18.8 ms | 9.1 and 17.2 ms |

A key press mostly waits for the next frame of a 60 Hz display, so less work does not make it faster. It leaves the thread free for the rest of your page.

Run `bun scripts/bench-path.mjs` from the repository root. A real session host and a page talk over a WebSocket on one machine. The program answers at once, so the time is ours: encoding the key, the host, the socket, the write queue, the wait for a frame and the draw call. It leaves out the network, a real program, GPU completion and the display. Each streaming pane redraws a coding agent's last rows as a synchronized update. The machine was compiling something else during these runs, which is why the versions took turns.

**Ctrl+C at a flood** took 1,172 ms (930 to 1,635) to show its effect before the session host skipped ahead for a slow viewer, and 45 ms (42 to 61) after ([ADR-041](adr/041-a-session-keeps-its-viewers-pace-and-size.md)). The program printed faster than the page could parse, for two seconds. Median and range of five pairs of runs in turns, on an idle machine. [Raw results](benchmarks/flood.json)

A hidden tab was measured apart, because automation keeps a page looking visible. A Chrome tab behind another was given 44.7 MiB. In 1.13.0 it had parsed 6 to 12 MiB after 10 seconds in five runs. After ADR-040 it finished in 0.9 to 4 seconds in six of seven runs. In the seventh, on an overloaded machine, it had parsed 16.5 MiB after 10 seconds.

### Reading the screen from a program

`HeadlessTerminal.screen()` on 160×48 styled text, median in milliseconds. [Raw results](benchmarks/screen.json)

| Since the last call | 1.13.0 | After ADR-040 |
|---|---:|---:|
| Nothing changed | 0.71 | 0.005 |
| One character changed | 0.72 | 0.015 |
| A six-row footer was redrawn | 0.65 | 0.025 |
| The screen scrolled by a line | 0.73 | 0.24 |
| Any change, read with 1,000 rows of history | 15.8 | 5.6 |

Run `bun scripts/bench-screen.ts <another checkout's packages/ghostty-vt-js>` in `packages/ghostty-vt-js`. The packages take turns in one process. These times are from the same busy machine. On a quieter one both were about half as long.

</details>

### Joining over a network

The first frame of a viewer that joins a session, as it is and compressed by the WebSocket. The session shows this repository's history as git prints it, in color. [Raw results](benchmarks/join.json)

| History | Snapshot | Compressed | At 10 Mbit/s |
|---:|---:|---:|---:|
| None | 9.9 kB | 3.5 kB | 0.01 s, 0.003 s |
| 1,000 rows | 179 kB | 41 kB | 0.14 s, 0.03 s |
| 10,000 rows | 2,325 kB | 345 kB | 1.86 s, 0.28 s |

Compressing the largest took the server 37 ms on that busy machine, and 17 ms on a quieter one. The sizes are counted on the connection. The times are calculated from them and leave out latency. A replay is a third of a snapshot's size, and compresses as well. Run `bun scripts/bench-join.ts` in `packages/ghostty-vt-js`. [The guide](getting-started.md#react-and-pty-sessions) has the server's options.

<details>
<summary>Earlier Linux measurements on an AMD EPYC</summary>

### An earlier version on an AMD EPYC

We measured [the source at `9de9d4e`](https://github.com/gkoreli/ghostty-vt-js/commit/9de9d4efd7e78a71bfd337c07a7bab0b82045455) on Linux x64 with an AMD EPYC 9V74 and nine logical CPUs available. It uses the signed libghostty-vt 1.1.0 module. The manifest still reads 1.8.1 in these records. The published 1.8.1 package used the older engine. Each recording includes the WASM hash.

### Compared with 1.8.1

We ran [six alternating pairs on each runtime](benchmarks/compare-181.md) using the same parser harness and input bytes on a single CPU. Median paired changes ranged from 3.4% less time to 3.0% more. Every workload moved in both directions. This sample shows no clear overall parser speedup or slowdown. The session fixes change what programs can do while disconnected.

### Parsing, against xterm.js's engine

Each cell gives the median time in milliseconds to parse **8 MiB** and the range of three round medians. Lower is better. The ratio divides xterm.js time by ghostty-vt-js time using unrounded medians.

| Runtime | Output | ghostty-vt-js | `@xterm/headless` 6.0.0 | Ratio |
|---|---|---:|---:|---:|
| Node 24.24.0 | Plain lines | 25.1 (24.5–25.2) | 174.4 (156.9–177.6) | 6.9× |
| Node 24.24.0 | A color per word | 87.4 (86.8–89.3) | 177.2 (169.7–192.9) | 2.0× |
| Node 24.24.0 | CJK and combining marks | 66.8 (64.2–67.5) | 174.8 (151.5–188.2) | 2.6× |
| Node 24.24.0 | Full-screen redraws | 61.7 (61.1–61.8) | 130.7 (116.4–153.7) | 2.1× |
| Bun 1.4.5 | Plain lines | 25.5 (24.4–25.9) | 136.7 (132.0–154.4) | 5.4× |
| Bun 1.4.5 | A color per word | 88.1 (84.5–93.1) | 142.7 (138.2–156.3) | 1.6× |
| Bun 1.4.5 | CJK and combining marks | 64.9 (60.9–65.5) | 128.0 (124.2–131.4) | 2.0× |
| Bun 1.4.5 | Full-screen redraws | 64.3 (62.5–67.9) | 152.4 (139.5–159.6) | 2.4× |

**What changed with the upgrade?** We also ran the same parser harness on [the previous source](https://github.com/gkoreli/ghostty-vt-js/commit/94fc69ec625cc261c98cd580982746d876253159) with libghostty-vt 1.0.2 ([raw baseline](benchmarks/parse-1.0.2.json)). Under Node, plain lines went from 25.7 to 25.1 ms, styled output from 81.6 to 87.4 ms, Unicode from 61.8 to 66.8 ms, and redraws from 60.1 to 61.7 ms. The two builds ran separately and the unchanged xterm.js timings varied too. These measurements support the comparison within each run. They do not establish a speedup from the engine upgrade.

The historical harness ran the same TypeScript sources under both runtimes. Each engine receives the same UTF-8 corpus (8 MiB rounded up to a complete line or frame), in 64 KiB chunks, at 200×50 with 10,000 lines of scrollback. The historical timer covered the low-level Ghostty writes and xterm.js writes through their final callback, including scheduling. It excludes startup and drawing.

Each of three rounds alternated which engine goes first. Each engine gets a fresh process per round, one warm-up per corpus and seven timed runs on fresh terminals. The table reports the median and range of round medians. [Raw results](benchmarks/parse.json) include individual wall times, nearest-rank p95 across the 21 runs, process CPU time per round and machine load.

The last run of every corpus in each round must agree on the full grapheme in every visible column, including the positions of wide-character spacers. This checks text and layout only. The Unicode corpus uses CJK and decomposed accents because the default width tables disagree on some emoji. Earlier Unicode timings used a different corpus.

### Session ingest and reattach

| Bun 1.4.5 on a 200×50 grid | Median | p95 | JSON frame |
|---|---:|---:|---:|
| Ingest 8,192 styled lines (1,158,825 UTF-8 bytes) | 12.43 ms | 13.96 ms | — |
| Attach by Ghostty snapshot | 0.60 ms | 0.88 ms | 57,331 bytes |
| Attach by VT replay | 0.40 ms | 0.66 ms | 10,022 bytes |

Replay was smaller and faster on this screen. When we split a cursor move across the join, only the snapshot placed the next text in the same cells as the uninterrupted terminal. A replay has carried unfinished input too since this measurement. Applications retaining scrollback should measure their own payloads.

Run `bun scripts/bench-session.ts` in the same directory. A running 200×50 host with no scrollback ingests 128 strings of 64 styled log lines each, including CJK, combining marks and emoji. One attached client counts output frames. Both clients delegate query replies to the host and report 8×16 pixel cells. A second client then attaches by same-version snapshot or by VT replay, alternating order. The timer for each attach includes host serialization, UTF-8 JSON encoding and decoding in memory, and reconstruction in a fresh terminal on an already loaded engine. Frame sizes count the entire uncompressed JSON message. The [session results](benchmarks/session.json) report median and nearest-rank p95 over 21 runs after three warm-ups. These timings exclude PTY, network and rendering costs.

Both paths must reproduce the uninterrupted terminal's styled screen before and after the next write. A separate untimed check interrupts a cursor movement between writes. Run either script with `--smoke` for a short correctness check that leaves the saved results alone.

</details>

### Size and start-up

With Node 24.24.0 the 875,305-byte module compressed to 314,287 bytes with gzip level 9 or 245,081 bytes with Brotli quality 11. In Chromium 158 the median local fetch plus streaming compile took **8.9 ms**. Instantiating the module took **0.4 ms**.

Run `bun scripts/bench-startup.mjs` from the repository root with Playwright Chromium installed or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to an existing executable. Use `node scripts/bench-startup.mjs` to reproduce the [nine Node samples](benchmarks/startup.json). Both runs use one browser, a fresh context and page per measurement, and uncompressed HTTP on loopback with caching disabled. They exclude browser launch, terminal setup and paint. Browser-level compiler caches may persist across contexts. Compare byte counts with the same encoder and quality setting.

The [Bun demo route](../packages/ghostty-vt-js/demo/wasm-response.ts) prepares the compressed variants
once at startup. Bun 1.4.5 produced 272,846 bytes with Brotli quality 9 and 313,731 with `Bun.gzipSync`
level 9 on macOS arm64. Bun 1.5.0 produced 271,398 and 306,046 bytes respectively at those settings
and 244,682 bytes with Brotli quality 11. Quality 11 takes substantially longer
to encode. Use it at build time for a static deployment. The signed module is identical after decoding.

The [Bun demo server](../packages/ghostty-vt-js/demo/server.ts) serves two URLs for the same bytes.
The default `/ghostty-vt.wasm` revalidates with an ETag specific to the negotiated encoding.
The second URL includes the SHA-256 of the uncompressed engine. An application can call
`setGhosttyWasmUrl()` with that path before `init()` and let the browser reuse a fresh cached
response across JavaScript updates. Keep old hashed assets available to clients running old scripts.

`bun scripts/check-scrollback.mjs` opens four documents on loopback HTTP in Chromium. For the
default URL it expects a full response followed by a bodyless 304. For the hashed URL it expects
one full response and no second request. In each document two concurrent calls to `init()` must
share one streaming compilation. A cache can evict entries or decline to store them. Check the
headers and transferred bytes on the actual host, especially on static platforms that select
their own compression and cache policy.

## Avoid repeated work in the rendering path

The [GPU frame](../packages/ghostty-vt-js/src/browser-terminal/gpu/core/frame.ts) uses packed typed arrays and a codepoint sidecar rather than constructing one JavaScript object per cell. The [adapter](../packages/ghostty-vt-js/src/browser-terminal/gpu/adapter.ts) reads a shared Ghostty render-state snapshot. This is a data layout intended to reduce object churn in a frequently executed path.

Each row comes out of the engine in one call. libghostty-vt 1.0's `GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW` hands over a row's packed cells, and the [row reader](../packages/ghostty-vt-js/src/engine/vt/row-cells.ts) decodes them with the bit positions the loaded module's own manifest gives. Only what a packed cell cannot answer costs another call: a style's resolved colors and flags (once per style in a row), a background-only cell's color, and extra codepoints. The GPU frame and the Canvas rows share this reader.

Run `bun scripts/bench-render-state.ts --save` in `packages/ghostty-vt-js` to measure a full 200×50 frame. Bun 1.4.5 reads all rows on every iteration. The [raw measurements](benchmarks/render-state.json) include seven runs of 400 frames per screen after 50 warm-up frames.

| Screen | Median per cell | Median per frame |
|---|---:|---:|
| Plain text | 13.1 ns | 0.13 ms |
| A style per word | 75.6 ns | 0.76 ms |
| Agent UI with styles, wide characters, graphemes and background runs | 52.7 ns | 0.53 ms |

This measures copying the engine's render state into the renderer's frame data. It excludes parsing, drawing and GPU completion.

The [glyph atlas](../packages/ghostty-vt-js/src/browser-terminal/gpu/core/glyph-atlas.ts)
caches rasterized glyphs. The [WebGL2 renderer](../packages/ghostty-vt-js/src/browser-terminal/gpu/core/webgl2-renderer.ts)
keeps each row's quads. It [rebuilds changed rows](adr/040-pay-for-what-changed.md),
then uploads and draws the whole view. The cursor, a selection or a search
result can change the image even when the engine reports no cell damage.
Scrolling, link hover and changes of font or theme can rebuild the whole view.
A clean screen with no visible change needs no draw.

When you stop scrolling, the WebGL2 adapter checks for changes **before** asking Ghostty to move its viewport into history. Visiting a historical row and returning to the live screen would itself mark the frame for redraw. For partial changes the adapter reads only the rows Ghostty reports through `ghostty_render_state_row_iterator_next_dirty`. A complete frame is acknowledged with `ghostty_render_state_clean`.

Run `bun scripts/check-scrollback.mjs` with Playwright Chromium. With cursor blinking disabled, both Canvas and WebGL2 must request zero animation frames and perform zero scheduled renders over 60 display ticks. The test checks the live view and a view scrolled up 100 rows after the scrollbar fades. It also counts WebGL2 draws and checks that selection, output, scrolling and supported context restoration wake the renderer.

On the object path, the engine still captures a coherent screen. JavaScript decodes only the rows a reader asks for. The [counting tests](../packages/ghostty-vt-js/test/gpu-render-state.test.mts) verify the calls on a 200×50 screen, including a clean snapshot, two changed rows and one line inspected after a packed GPU frame.

A fresh [WebGL2 texture](https://registry.khronos.org/webgl/specs/latest/2.0/#3.7.6)
already has zeroed storage. Clearing a reused layer shares at most 1 MiB
of zeroes across renderers in a module instance. Since 1.19.0, WebGL2
requests the first glyph texture on demand. One 512 × 512 RGBA8 layer
is 1 MiB. If a second layer is needed, the renderer reserves all four.
Growth can briefly require both allocations.

A glyph instance carries 24 bytes of position,
source rectangle, color and page information. If the visible glyphs exceed
the texture capacity, the renderer draws them in batches before recycling
pages. The [seven-pane study](benchmarks/webgl2-panes/results.md#how-much-data-reached-the-webgl2-api)
counts the data passed to the actual buffer upload calls.

`auto` tries WebGL2 first. Canvas 2D keeps a session visible when WebGL2
is unavailable or the browser takes its context. Since 1.19.0, it
also uses Canvas if glyph storage fails twice. An explicit `gpu` pane
reports repeated failures through `onRendererFailure`.

## Count work across the WebAssembly boundary

Start with the [1.1.0 API](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/release-notes.md) and the exact module in [release.json](../packages/ghostty-vt-js/wasm/release.json). A cheap native call can become expensive when the wrapper allocates, copies and frees for every cell, key or chunk. Keep scratch storage bounded, local to the owner and scoped to a synchronous operation. Reacquire views after growth. Copy results that outlive the call.

- **Drawing and inspection have different lifetimes.** Use [bulk render rows](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/rendering.md) for the viewport. A buffer consumer can request any [history point](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/grid.md) without moving that viewport. Resolve each borrowed reference, read its packed cell using the same manifest as the renderer, and fetch only the missing information. Style IDs are page-local. A row is safe for reuse of decoded styles.
- **Keep event handles and reset their fields.** [Ghostling](https://github.com/ghostty-org/ghostling/blob/63842bf8e5e481160f81d348da9ff6fd27986798/main.c#L1367-L1409) creates its keyboard and mouse events once. It [pins a different revision](https://github.com/ghostty-org/ghostling/blob/63842bf8e5e481160f81d348da9ff6fd27986798/CMakeLists.txt#L38-L41). Follow [our engine's text ownership rules](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/key/event.h#L542-L570) and clear borrowed key text before returning the buffer, including on errors.
- **Batch related reads.** [Search](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/search.h#L434-L470) returns the number of fields read before a missing value. Read the total before the optional index and selection. Keep running the live search as new output arrives even when the query stays the same.

The [boundary tests](../packages/ghostty-vt-js/test/boundary.test.ts) count calls into the real module, exercise memory growth and compare history with visible cells. Count host requests to the WASM allocator separately from internal engine work and JavaScript allocations. Keep timing out of correctness tests.

Run these from `packages/ghostty-vt-js` under Node 24. Use the host's xterm.js browser build. The history benchmark clears the JavaScript row cache before each sample. The write benchmark alternates engines, includes a separate idle queue case and checks the last screen and first retained row after timing. Neither measures UI latency.

```sh
node scripts/bench-history.ts
node scripts/bench-write-bursts.ts /path/to/@xterm/xterm/lib/xterm.js
```

To reproduce a release comparison, use the script at the release tag and pass the unpacked VT package
directory as a second argument. This loads the published JavaScript and WASM together. Both engines
receive identical chunks with newline conversion enabled. Ghostty uses ANSI mode 20, as in the browser.
The benchmark times the Ghostty write queue and VT handle against xterm.js writes through the last
parse callback. It omits browser event handling, rendering and transport.

```sh
for run in 1 2 3 4 5 6 7; do
  node scripts/bench-write-bursts.ts /path/to/@xterm/xterm/lib/xterm.js /path/to/package > "run-$run.jsonl"
done
```

For each workload, take the median of each engine's seven process medians and divide the xterm.js
time by Ghostty's time. Each process runs two warmups and nine measured trials in alternating order.

## Keep output ordered and give other work a turn

The [write queue](../packages/ghostty-vt-js/src/browser-terminal/write-buffer.ts) preserves FIFO ordering and yields between time slices. Output triggered during an engine callback is queued instead of recursively entering the parser. A slice can still exceed its target when a single chunk takes longer to parse; this is cooperative scheduling, not a hard latency bound or background-worker parsing. In a hidden page the queue goes on by messages instead of timers, which browsers hold back there, so a session in a background tab keeps up.

The queue copies each byte view before returning. It reuses only private storage from a finished parse, including when a listener enqueues more output. Each queue keeps a [weak reference](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/WeakRef) to at most 2 MiB of spare arrays between 4 and 64 KiB. A collection can drop all spares between tasks. Pending output stays strongly owned regardless of its size.

Within a drain, queued byte chunks over 4 KiB can share a temporary [WebAssembly input window](../packages/ghostty-vt-js/src/wasm/terminal.ts). It grows on demand and is freed in a microtask or on disposal. The [signed allocator probe](../packages/ghostty-vt-js/test/input-window.test.ts) checks why the largest queued window is 65,528 bytes. In libghostty-vt 1.1.0 that request grows fresh linear memory by one 64 KiB page. A request for one more byte grows it by two. Freeing the window lets the allocator reuse storage. The instance's linear memory stays at its high-water mark.

The browser reserves a frame at enqueue so host overlays registered after
`write()` can see the new screen when parsing finishes in time. The default
uses a window animation callback. A transferred
surface can reserve submission after the writer drains. That reservation
survives a search or renderer change. A callback that arrives too soon
leaves the queue alone. Use the write callback for completion and `onRender`
for the rows submitted to the renderer.

Ghostty's [render-state wrapper](../packages/ghostty-vt-js/src/engine/vt/render-state.ts) provides a shared snapshot for the renderer. The [frame scheduler](../packages/ghostty-vt-js/src/browser-terminal/terminal.ts) respects synchronized output (`DEC 2026`) so an application can finish a logical update before it appears. A [150 ms safety limit](../packages/ghostty-vt-js/src/browser-terminal/frame-hold.ts) releases a stuck hold.

## Make scrolling continuous

The [viewport scroller](../packages/ghostty-vt-js/src/browser-terminal/viewport-scroller.ts) keeps a fractional position during animation. New wheel input changes the existing destination without restarting the animation. Continuous input therefore steers the motion rather than repeatedly starting it from rest.

While a user reads history, the browser tracks the first visible cell across each write or reflow. It shifts the
viewport and any smooth-scroll destination by that cell's displacement. If the engine evicts the cell, the view
clamps to the oldest surviving row. Following live output needs no tracked reference.

The `scrollback` option is a target in physical rows. Zero disables history. A positive target is approximate because
Ghostty [prunes complete pages](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/terminal.h#L2349-L2373).
The SDK adds room for one page at the current width so a page eviction during sustained output
does not eat into a small history target. The reserve changes on resize and after snapshot restore.
It can retain extra rows, especially on narrow terminals. A binding byte budget, reflow, explicit clears and resets can reduce history.
One write can append a row and evict hundreds. Use `buffer.active.baseY` for the actual history depth and
`buffer.active.viewportY` for the first visible row, both counted from the oldest row. They coincide at the live
screen. `terminal.viewportY` measures the distance in the opposite direction and can be fractional.
Applications promising an exact number of log records need to keep those records at the source.

The browser input path also accepts pixel wheel deltas, preserving trackpad precision. `smoothScrollDuration` controls the behavior; `0` selects instant scrolling.

### Scrollback memory

Run `bun scripts/bench-scrollback.mjs` to reproduce the [native page measurements](benchmarks/scrollback.json).
Each fresh terminal received 12,000 short lines in batches of 500, with 24 rows on screen. The table shows
retained history rows and primary grid allocation, including the active screen. The signed libghostty-vt
1.1.0 module used 384 KiB per page here.

| Row target | Byte budget | 80 columns, rows | 80 columns, KiB | 200 columns, rows | 200 columns, KiB |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10,000 | Unlimited | 10,258 | 6,912 | 10,129 | 16,896 |
| 10,000 | 4 MiB | 5,674 | 3,840 | 2,275 | 3,840 |
| 1,000 | 4 MiB | 1,663 | 1,152 | 1,120 | 1,920 |
| 10,000 | 1 MiB | 1,090 | 768 | 427 | 768 |
| 10,000 | 1 byte | 1,090 | 768 | 427 | 768 |
| 10,000 | 0 | 0 | 384 | 0 | 384 |

At 200 columns, trimming the unlimited case to 1 MiB removed 42 of 44 pages immediately. WASM capacity
stayed at 18,874,368 bytes. Starting with that budget kept capacity at 1,900,544 bytes on the same input.
Set [the budget](getting-started.md#limit-scrollback-memory) before output begins to limit growth.
The engine reports grid pages separately from input buffers, JavaScript, renderer resources and other allocations.

### Wheel input to a program

One event can cross several cells. For each moving axis, Ghostty encodes the first press and we repeat its
bytes for the remaining cells. [Ghostty filters motion by the last cell](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/input/mouse_encode.zig#L106-L119).
Repeated wheel presses leave that state unchanged after the first. A different event always gets a fresh
encoding. Waiting for output would allow a later key to overtake a press, and a program can print for unrelated reasons.

Run `bun scripts/bench-wheel.mjs` to compare producing identical byte batches with and without reuse.
Here are median microseconds per SGR event across nine rounds after warmup on an Apple M5 with Bun 1.4.5
and libghostty-vt 1.1.0. Both paths use the same configured encoder. The timer includes batch construction
and excludes browser dispatch, transport and rendering. [All samples and formats](benchmarks/wheel-encoding.json)

| Steps | Encode each press | Reuse within event |
|---:|---:|---:|
| 1 | 0.216 | 0.235 |
| 3 | 0.700 | 0.266 |
| 12 | 2.814 | 0.321 |
| 48 | 11.109 | 0.617 |

The single-step case pays a small overhead. For the transport check, `bun scripts/check-sessions.mjs`
sends 30 three-step events from Chromium over a WebSocket and checks that a raw PTY receives all 90 reports
in 30 writes. The check also covers interleaved typing, both axes, modifiers and non-ASCII legacy bytes.

These are implementation properties, not a measured claim that scrolling is smoother than every competing library.

## Cost of observation

Run `bun scripts/bench-observation.mjs` from the repository root. These are medians of five trials
after a warm-up on macOS arm64, Bun 1.4.5, libghostty-vt 1.1.0. The order alternates between
trials. [Raw samples](benchmarks/observation.json) show the timing variation.

| Operation on a 120 × 32 terminal | Median per operation |
| --- | ---: |
| One OSC 133 command with tracking off | 1.25 µs |
| Same command with a 32-entry metadata index | 1.97 µs |
| Same command with a 4,096-unit output limit | 10.29 µs |
| Session ingest with no viewer | 0.29 µs |
| Session ingest with two named viewers | 0.35 µs |
| Width change between 120 and 100 columns with 5,000 short lines | 0.78 ms |

Each command trial writes 1,000 complete commands with a two-character answer, one per write.
Metadata stays on the ordinary parser path. Capture pays for OSC boundaries, the initial clean-area
probe, a tracked cell and final formatting. The probe avoids a JS copy, but Ghostty still examines
the range. Output limits bound stored text. They do not cap peak formatter memory or execution time.
Session trials use 1,000 short log writes with in-process receivers. Resize trials time 20 changes
after populating history, including native reflow and the SDK's scan for erased continuations.
These numbers exclude terminal construction, network transport and painting. Use them for comparing
the modes on the same machine. They are not browser latency estimates.

## Search while typing

[Incremental search](getting-started.md#search-as-you-type) gives history a nominal 3 ms on each
animation frame. A native call already in progress runs to completion. The browser reads the pages
covering the visible grid separately, so it can mark matches before the history count settles.

Run `bun scripts/bench-search.mjs` to time those operations in isolation. These are medians from five
runs after one warmup on an Apple M5 with Bun 1.4.5 and the signed 1.1.0 module. Each run starts
a fresh 120 × 32 terminal with 10,000 lines. [Samples](benchmarks/search.json)

| Workload | History steps | Total history work | Longest step | Refresh at top of history | Read top highlights |
|---|---:|---:|---:|---:|---:|
| One hit per row | 2 | 5.73 ms | 3.09 ms | 0.24 ms | 0.08 ms |
| 79 hits per row | 15 | 93.07 ms | 17.92 ms | 10.14 ms | 3.35 ms |

History work includes the final synchronous reconciliation of full and viewport results
([ADR-044](adr/044-observation-independence.md)). It can exceed the time budget for a tick.
The benchmark runs the steps back to back. A browser spreads them over frames, increasing time to the
final count. A very common needle can still cost a frame. The Chromium check in `scripts/check-search.mjs`
measures the time to return from the initial call separately from the time to a complete count and checks
the pixels in both renderers. See [ADR-031.1](adr/031.1-incremental-search.md) for the engine limitations.

## Read the live showcase metrics

The [showcase](../packages/ghostty-vt-js/demo/showcase.ts) opens with 10,000 styled lines, then demonstrates continuous wheel input, animated true color/Unicode, and synchronized alternate-screen redraws. Every displayed metric is sampled during the run:

| Metric | What it measures | What it does not measure |
|---|---|---|
| Browser frame cadence (fps) | Frequency of `requestAnimationFrame` callbacks in this page | Video FPS, completed GPU frames, or input-to-pixel latency |
| Render CPU p95 (ms) | 95th percentile of synchronous render-call durations in the last roughly 0.5 seconds; includes unchanged-frame checks | Parsing cost, GPU completion time, or total frame cost |
| Styled lines fed to WASM | Completed writes from the opening 10,000-line corpus | Maximum throughput or all historical lines retained |

Cadence depends on the browser, refresh rate, scheduling, and recording overhead. The workload is deliberately paced to be watchable, so lines per second would mostly report the demo's pacing. That is why the overlay shows actual volume rather than advertising throughput. At the end of the live demo, the terminal prints all four scene summaries. The counters below it switch to browser cadence and render CPU p95 over the entire run. Sampling stops before the report is drawn.

[Run the renderer showcase](https://gkoreli.github.io/ghostty-vt-js/showcase.html) to assess motion on your display. The [archived recording](media/README.md) preserves the original Mac capture and its per-scene timings. A [second demo](https://gkoreli.github.io/ghostty-vt-js/#sessions) covers session continuity.

For measurements without recording, use the [Canvas/GPU scroll harness](comparison.md#performance-evidence). The [WebGL2](benchmarks/1.18.0/webgl/README.md) and [Canvas](benchmarks/1.18.0.md#canvas) comparisons separate parser replies from pixel readback. Neither measures when a physical display scans out the frame.

## Measure browser downloads and engine memory

Run `bun run build && bun scripts/bench-footprint.ts` from `packages/ghostty-vt-js` with Node 24 on PATH. The JSON report gives bytes before and after Brotli quality 11. Each minified Bun browser build exports `Terminal` and `init` and configures the WASM URL. Compare the native root, the fixed `/canvas` entry and the optional `/xterm` adapter, adding the separate WASM once per application. The Canvas build must contain no GPU modules. The script checks the module graph for adapter isolation and verifies all emitted WASM files against the signed release's recorded SHA-256.

The [benchmark](../packages/ghostty-vt-js/scripts/bench-footprint.ts) starts a fresh Node process for each group of one or ten native terminals. They share one engine per process, with a 120×32 grid and a 1,000-row history target per terminal. Compare each group's loaded engine baseline with its post-GC samples at the prompt, after reading one row and after draining 2,048 styled writes per terminal. The script checks the last line and reports the retained history.

RSS includes Node and the harness. JavaScript heap use and WASM linear memory capacity are separate diagnostics and should not be added to RSS. Repeat runs to assess variation. These samples exclude the DOM, drawing and GPU memory.

### Separate live engine pages from display resources

The report reads [libghostty-vt 1.1 memory usage](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/terminal.h#L449-L531)
between phases. It checks that every pane in a group agrees before reporting `perTerminal`. Add primary
and alternate resident bytes for the page budget. Compressed bytes are already included. Reserved bytes
include spare pages. Image bytes are separate. These are engine counters inside the WASM allocation.

With the signed 1.1.0 small module, Node 24.22.2 and Bun 1.4.5 on macOS arm64, the one- and ten-pane
runs gave the following counts. The module reported `compressionSupported: false`.

| Phase | Primary pages per pane | Page bytes per pane | WASM capacity, one pane | WASM capacity, ten panes |
| --- | ---: | ---: | ---: | ---: |
| Prompt | 1 | 384 KiB | 1,408 KiB | 4,928 KiB |
| First row read | 1 | 384 KiB | 1,728 KiB | 7,616 KiB |
| After burst | 3 | 1,152 KiB | 2,496 KiB | 15,360 KiB |

The empty engine started at 512 KiB. This workload retained 868 history rows per pane at a 1,000-row target
and never entered the alternate screen. A different grid or workload can change these numbers.

Run `bun scripts/check-scrollback.mjs` from the repository root with Playwright Chromium for the display
checks. They count backing pixels, frame requests and actual paints, and verify that a retired WebGL context
is lost when supported. A hidden pane still needs its terminal pages. Browser and GPU allocators decide when
to return memory to the OS, so a zero-sized surface gives no exact process RSS saving.

### Inspecting a large history

The `retainedRows` fixture in the same benchmark keeps one terminal wrapper reachable throughout. It
writes 2,200 lines to a 200×40 terminal, reads 2,000 history rows, releases cached rows as a hidden
pane does, then reads them again before disposal. The checks count cells held by the history cache.
They also record Bun's whole JS heap after forced collection. This deliberately fills the cache and
does not represent an untouched prompt.

Since 1.17.0 the display cache holds up to two viewports, 256 rows or 32,768 cells, whichever
is smallest. The [packed comparison](benchmarks/1.17.0.md#memory) retained 16,000 decoded cells
for this 200×40 fixture and all 2,161 rows remained available from Ghostty.

Before that bound, on Bun 1.4.5, macOS arm64, three runs went from 400,000 cached cells to zero on suspension and again
on disposal. Median heap use went from 64.1 MB after inspection to 15.5 MB after suspension. All 2,161
retained history rows remained available on suspension and WASM capacity stayed at 5.5 MiB. A caller
holding a line keeps that line alive. Reading the buffer while hidden can populate the cache again.
