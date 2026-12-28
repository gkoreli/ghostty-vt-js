# How the terminal comparison works

[Results](../terminals.md) · [Interactive charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27) · [Raw observations](2026-12-27/) · [Study design](../../adr/049-end-to-end-terminal-comparisons.md) · [Run it locally](#reproduce)

## Scope

The December 27, 2026 comparison uses the four stable releases selected by
npm's `latest` tags. The [manifest](2026-12-27/manifest.json) records the check time,
package integrities, engine and asset hashes, grid, input sizes and operating
environment. The [package helper](../../../scripts/benchmark-packages.mjs)
verifies each tarball before extraction. No published library code is patched.

| Library | Browser default | Optional comparison | Programmatic API |
| --- | --- | --- | --- |
| Ghostty VT.js 1.18.0 | `auto` selected WebGL2 | `/canvas` | `/headless` |
| [xterm.js 6.0.0](https://github.com/xtermjs/xterm.js/tree/6.0.0) | DOM | [`@xterm/addon-webgl` 0.19.0](https://github.com/xtermjs/xterm.js/blob/6.0.0/addons/addon-webgl/README.md) | `@xterm/headless` 6.0.0 |
| [ghostty-web 0.4.0](https://github.com/coder/ghostty-web/tree/9e4e126d89ac3537d2b2ebec075849851566de9f) | Canvas 2D | — | `Ghostty.createTerminal` |
| [wterm 0.6.1](https://github.com/vercel-labs/wterm) | `@wterm/dom` | `renderer: "webgl"` | `@wterm/core` 0.6.1, `WasmBridge` |

These products support different features. The stable ghostty-web package embeds
an older Ghostty engine. wterm uses its built-in engine. No prerelease, alternate
WASM build or historical VT.js version enters the comparison. Identical bytes can
trigger different amounts of work. The intent is to compare what an application
gets from the published packages.

The browser tests use one foreground 80×20 terminal, 14 px monospace, a 1,000-row
history request, disabled cursor blinking and device scale 1. Each page hosts one
configuration. A dedicated test adds six visible 50×10 neighbors. Fonts, row height,
retained history and internal storage differ. The raw records include dimensions,
backend checks and observed history. Browser engines are separate populations.

In the direct Chrome trials the largest observed retained depths at the
default settings were 1,673 lines for VT.js, 1,000 for xterm.js, 1,148 for
ghostty-web and 1,000 for wterm. The same 80×20 grid occupied surfaces of
720×352, 672×320, 720×260 and 720×340 CSS pixels respectively. This is why
the study includes an alternate screen with zero history. The measured
animation intervals were about 16.7 ms in Chrome and WebKit and 8.3 ms
in Firefox. Chrome exposed an ANGLE Metal renderer on the M5 for VT.js
and the xterm.js addon. Other browsers can limit graphics identification.

## Summary of the December 27 recordings

These figures use the defaults above. The [December 28 session study](../1.19.0.md)
has its own peer versions, sample counts and results.

Chrome 159 timings are medians among captures, with captured and issued counts
in parentheses. A missing final marker can make this median optimistic.

| Key to captured output, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| One-byte echo | 9.25 (256/256) | 20.52 (256/256) | 33.98 (256/256) | 8.85 (256/256) |
| Quiet status response | 9.18 (256/256) | 9.81 (256/256) | 34.27 (256/256) | 10.08 (256/256) |
| Same pane streaming | 30.95 (256/256) | 33.08 (248/256) | 34.76 (256/256) | 32.39 (256/256) |
| Six streaming neighbors | 42.47 (256/256) | 33.72 (256/256) | 35.28 (256/256) | 33.80 (256/256) |
| Plain log | 32.17 (102/128) | 43.60 (128/128) | 49.79 (128/128) | 55.45 (128/128) |
| Styled log | 45.39 (125/128) | 56.46 (128/128) | 62.76 (115/128) | 62.70 (128/128) |
| CJK text | 33.12 (126/128) | 43.62 (128/128) | 48.12 (120/128) | 62.76 (128/128) |
| Synchronized updates | 25.73 (110/128) | 30.84 (128/128) | 34.96 (128/128) | 29.78 (128/128) |

Each Node.js 24.22.2 entry is the median across 24 processes. The first
four rows cover 7.80–7.92 MiB of output through completion. The rest include
a write and a read of the updated text. All results passed output checks.

| Node.js task | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 8.24 ms | 54.99 ms | 85.31 ms | 105.77 ms |
| Styled log | 18.04 ms | 51.91 ms | 90.80 ms | 85.23 ms |
| CJK text | 22.43 ms | 63.23 ms | 90.56 ms | 107.45 ms |
| Full-screen redraws | 7.39 ms | 47.77 ms | 80.79 ms | 94.42 ms |
| One changed cell | 9.03 µs | 1,333.00 µs | 33.33 µs | 59.94 µs |
| Full redraw | 10.89 µs | 1,345.57 µs | 51.44 µs | 80.43 µs |
| Styled redraw | 13.16 µs | 1,355.11 µs | 69.48 µs | 122.33 µs |
| Append and read history | 36.34 µs | 1,461.92 µs | 568.04 µs | 742.76 µs |

## A real terminal session

[Bridge](../../../scripts/peers/pty.mjs) · [Foreground process](../../../scripts/peers/child.mjs) · [Browser client](../../../scripts/peers/client.mjs) · [Recorder](../../../scripts/peers/trial.mjs)

The controller starts a deterministic program in a
[Bun pseudoterminal](https://bun.com/docs/runtime/child-process) on macOS with
echo and line processing disabled. A [Playwright key press](https://playwright.dev/docs/api/class-keyboard#keyboard-press)
must produce a trusted browser event, the correct terminal input and the expected
response from the child. This exercises the actual keyboard handler, which can
affect [xterm.js scheduling](https://github.com/xtermjs/xterm.js/blob/6.0.0/src/common/input/WriteBuffer.ts#L103-L126).
The connection is a loopback WebSocket. The same bridge serves each library.
There is no wide-area network, interactive shell startup, SSH, session mirror
or application think time. Remote sessions can have different bottlenecks.

The controller reassembles operating system reads into 16 KiB binary messages
and one final partial message per transaction. It compares every PTY output byte
against the expected response, verifies WebSocket message boundaries and records
peak socket buffering. A dropped send fails the run. The test uses a finite input
schedule and a 4 MiB [backpressure limit](https://bun.com/docs/runtime/http/websockets#backpressure).
A production host that accepts unbounded output needs its own
[flow control](https://xtermjs.org/docs/guides/flowcontrol/).

### What the timers include

All session tests use a monotonic clock in the controller. Each key timer starts immediately
before issuing the browser command. The open timer starts before navigation on a
fresh browser context with uncached local assets, a running browser and a ready
PTY process. The stream timer starts when the controller requests each status.
Opening uses uncompressed files. The separate download table measures what compression
could save.

1. **Program reply.** The process appends a unique cursor positioning command and
   a [cursor position request](https://ghostty.org/docs/vt/csi/dsr), then restores
   the marker cursor. The controller and child check the expected answer in order.
   The clock stops when the controller receives the child's acknowledgement. No
   screenshot, GPU query or render callback is part of this pass.
2. **Captured output.** The same program omits the query. The last terminal row
   carries sixteen colored blocks encoding a sequence number with a checksum. The
   controller timestamps receipt of [Chrome screencast frames](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-startScreencast)
   before immediately acknowledging them. After capture stops, the
   [decoder](../../../scripts/peers/capture.mjs) locates the initial band and checks
   all sixteen colors. The timer ends at receipt of the first frame with the
   correct code. The RGB samples remain in each record.
3. **One-byte echo.** A [separate program mode](../../../scripts/peers/echo.mjs)
   returns one space byte for each space key. Before the first key, we calibrate
   the cell positions with a marker, clear the row and set a green background.
   We require a blank captured row. Then each echoed space advances the green
   region by one cell. We read each cell and the first cell beyond the expected
   region. One image can confirm several spaces. This checks a minimal input
   round trip without a query, a per-key marker, glyph rasterization or cursor
   drawing. It does not represent the full cost of editing text in a shell.

| Session | First cycle | Second cycle |
| --- | --- | --- |
| Chrome program reply | [Samples](2026-12-27/program-1.jsonl) | [Samples](2026-12-27/program-2.jsonl) |
| Firefox program reply | [Samples](2026-12-27/program-firefox-1.jsonl) | [Samples](2026-12-27/program-firefox-2.jsonl) |
| WebKit program reply | [Samples](2026-12-27/program-webkit-1.jsonl) | [Samples](2026-12-27/program-webkit-2.jsonl) |
| Chrome captured status | [Samples](2026-12-27/capture-1.jsonl) | [Samples](2026-12-27/capture-2.jsonl) |
| Chrome one-byte echo | [Samples](2026-12-27/echo-1.jsonl) | [Samples](2026-12-27/echo-2.jsonl) |

The two image timers include capture, scaling, PNG encoding and delivery to the
controller. A capture can perturb the pipeline, skip an update or combine several.
Chrome can also [synthesize feedback offscreen](https://github.com/chromium/chromium/blob/main/components/viz/service/display_embedder/skia_output_device_offscreen.cc).
The test cannot say when a physical display showed a pixel.
[Event Timing](https://www.w3.org/TR/event-timing/) also cannot identify which
subsequent asynchronous PTY response appeared. Subtracting the program result
from the image result would mix different work and separate runs.

The stage tables split a single transaction into consecutive durations on the
controller clock. Input ends when the bridge receives the terminal key. The
next stage includes the PTY, program and output through the last WebSocket send.
The browser can start parsing earlier packets during that interval. The last
stage includes anything still outstanding until the chosen endpoint. The means
sum to the mean total before rounding. Subtracting medians can give a different answer.

### Offered load

The [schedule](../../../scripts/peers/pty.mjs) sets absolute deadlines within
each group. The next key keeps its deadline even if a previous update has not
appeared. The controller waits for each browser key command to return before
issuing the next one. If the page stalls, actual input can fall behind the
schedule. The controller records the actual launch time and lateness.
The charts offer both actual and scheduled start times for program replies.
Each page excludes three warmup keys from the timing summaries. The one-byte
test records 16 more keys. In the other session tests, each page includes

- 16 keys in each of three conditions, with a quiet terminal, with output in
  that same terminal and with six other terminals streaming. The spacing targets
  73 ms with a rotating offset from 0 to 12 ms. A quiet response writes a prompt
  with a sequence number and a status marker, 370–374 bytes in the image pass.
  The one-byte control uses the same warmup and quiet-key deadlines.
- Eight command keys per workload, about 211 ms apart. Each produces 16,384
  lines of plain logs, styled logs, or Chinese and Japanese text, or 512
  synchronized update sequences. The test times the final marker. The browser may combine updates.
- In the capture pass, 30 updates in one second and then 120 updates in one
  second, each rewriting 17 rows. The test checks the final status and counts
  the distinct markers actually observed.

Background output comes from the WebSocket bridge, independently of foreground
PTY transactions. It starts 200 ms before the first scheduled key and continues
until about 110 ms after the last. The bridge sends 60 scheduled updates per
second. For neighbors, one message feeds the six independent terminals. We
check overlap twice, on the controller clock and on the page clock, and check
the last update in every pane. Observed rates divide the number of intervals by
the time between the first and last browser message callbacks. They do not
establish uniform spacing. No timestamps from different clocks are subtracted.

If a program page falls behind, a key can reach it after the finite background
stream has ended. The recorder marks the affected workload `unmatched`.
The verifier independently reconstructs overlap from each clock. Any disagreement
fails. A single unmatched block removes the entire browser, renderer and
workload combination from the comparison. No subset of faster blocks replaces
it. The raw data still contain the late keys, verified replies and background
messages. [Counts by setup](results.md#did-the-load-cover-the-whole-typing-test)

A separate Chrome window after the program test warms six background panes for 36 updates
and then schedules 120 updates over two seconds. Chrome's main-thread task time is
a fraction of elapsed time. Animation callback gaps describe callback cadence.
After forced garbage collection, [V8 heap and backing storage](https://chromedevtools.github.io/devtools-protocol/tot/Runtime/#method-getHeapUsage)
are isolate counters. They omit some native, compositor and GPU costs. No memory
figures from different sources are added together. These [DevTools counters](https://chromedevtools.github.io/devtools-protocol/tot/Performance/)
and the screencast runs apply to Chrome alone.

### Which pane changes the delay?

The [pane diagnostic](../../../scripts/peers/panes.mjs) uses the same
VT.js root import in every pane. Independently choose `auto` or `canvas` for
the foreground and the six neighbors. Check that each `auto` choice actually
uses WebGL2. Run all combinations with capture off and on in two balanced
eight-block cycles, keeping the keyboard and background schedules.
Each page includes the warmup, quiet keys, same-pane traffic and neighbors.

The browser records keydown, arrival of the matching WebSocket message and
the first `onRender` event that covers the status row with the expected text.
The listener takes its timestamp before reading the row. A separate timer
in the controller includes sending the key command and receiving the matching
screencast image. The listener can add work, and enabling capture can change
the behavior being measured. Use these [records](2026-12-27/panes.jsonl) to
locate a delay, separately from the main runs without a render listener.

A [second control](2026-12-27/contexts.jsonl) keeps WebGL2 in the foreground
and varies how many of the six neighbors also use it. The remaining neighbors
use Canvas 2D. A final set of conditions tests the
[cost of an opaque WebGL context](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices#avoid_alphafalse_which_can_be_expensive).
VT.js [chooses the alpha channel at creation](../../../packages/ghostty-vt-js/src/browser-terminal/gpu/create-renderer.ts).
Opening on translucent black and setting opaque black immediately afterward
keeps the alpha channel. Opening on opaque black omits it. Every pane has
the same opaque theme during input. Read the actual context attributes and
hash the decoded 1,000×760 RGBA image after timing. Within each block compare
the four layouts that use WebGL2 throughout. Fonts can rasterize differently
on Canvas, so configurations containing Canvas do not enter this pixel check.

## Direct browser writes

We also run [the byte fixtures](../../../scripts/canvas-workloads.mjs) directly
through `write(chunk)`. Each burst contains 32 chunks and a marker with a cursor
query. The first timestamp precedes the first call. The two stops are the
return of the last call and the correct reply delivered through the terminal's
data event. For a synchronous terminal the reply can precede the last return.
There are no completion callbacks, PTYs, network transfers, screenshot requests
or renderer timers in this pass.

Each library runs on a fresh page with two warmup bursts per workload. Eight
measured bursts target eight offsets in the measured frame cycle. The workload
order rotates. We check text and wide spacers in all 19 content rows, the
marker, cursor and history depth after each burst. Actual arrival offsets,
browser versions and the graphics adapter where exposed are in the logs.

| Browser | First cycle | Second cycle |
| --- | --- | --- |
| Chrome | [Samples](2026-12-27/chromium-1.jsonl) | [Samples](2026-12-27/chromium-2.jsonl) |
| Firefox | [Samples](2026-12-27/firefox-1.jsonl) | [Samples](2026-12-27/firefox-2.jsonl) |
| WebKit | [Samples](2026-12-27/webkit-1.jsonl) | [Samples](2026-12-27/webkit-2.jsonl) |
| Chrome alternate screen | [Samples](2026-12-27/alternate-1.jsonl) | [Samples](2026-12-27/alternate-2.jsonl) |

The alternate-screen control enters the alternate buffer before the first
warmup, verifies that history stays empty and returns to the empty primary
buffer afterward. This changes the buffer as well as history policy. It
tests whether the comparison survives those changes.

### Does a recent key change the reply?

An [untimed control](../../../scripts/peers/dispatch.mjs) sends a fixed 358-byte
payload either in one write or in two consecutive calls, with only the
four-byte cursor request in the second. We start with a cleared row after the
previous work has settled. In half the cases a trusted key precedes the write.
An observer on the test page records whether the application has already
forwarded the reply via `WebSocket.send` when the last write returns.
The receiver must get exactly the expected inputs and replies, in order.
We also verify the marker and final cursor. [Results](2026-12-27/dispatch.json)
include eight observations per condition and setup on each browser. No timing
trial includes this observer.

### Does the screen agree?

An [independent Chrome control](../../../scripts/peers/surface.mjs) follows up
on missing markers. It uses one balanced eight-block cycle, one page per
condition, with the same opening screen, warmup, quiet keys and command
workloads. A 12×12 pixel square outside the terminal either stays fixed or
moves horizontally. Its position is checked in each requested image. Each
setup runs both ways, alternating the order by block.

For each command, record whether the screencast has delivered the correct
marker before requesting a [surface screenshot](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-captureScreenshot)
125 ms after launch. Inspect that image and verify the resulting terminal
screen before the next command. A forced screenshot can cause a redraw,
and continued screen changes can affect [capture scheduling](https://github.com/chromium/chromium/blob/main/components/viz/service/frame_sinks/video_capture/frame_sink_video_capturer_impl.cc).
This is a separate experiment. Never substitute these images for missing
latency samples. [Observed markers and square positions](2026-12-27/surface.jsonl)

A separate [untimed replay](../../../scripts/peers/proof.mjs) verifies the
instantiated WebAssembly modules. For each setup in each browser it checks
32 plain, 32 styled and 32 Unicode chunks and all 512 individual synchronized
updates. It hashes all twenty text rows at the parse barrier and again after
two animation ticks. It checks bold state in 640 leading cells and eight
distinct foreground colors. It does not require identical font rasterization.

The [recorded evidence](2026-12-27/rendering.json) also includes six samples of
a colored marker. These cover the old state, a held update, release, another
observation after 250 ms, an unrelated write to another row and a final new
marker. This control captures screenshots separately. The added reads and
write completions can change execution. It cannot establish whether each
intermediate update was shown during the timed burst.

## Headless measurements

Use the [same input generator](../../../scripts/peers-node-fixtures.mjs) on
Node 24.22.2 and Bun 1.5.0. A worker loads the library before timing. The
[adapters](../../../scripts/bench-peers-node.mjs) use public APIs to finish the
requested task. VT.js, ghostty-web and wterm have synchronous headless writes.
For xterm.js, only the last chunk needs a [completion callback](https://xtermjs.org/docs/api/terminal/classes/terminal/#write). Awaiting it
includes dispatch delay. No result here measures isolated parser instructions.

- **Sustained output.** The [long profile](2026-12-27/steady.json) sends 128
  messages, about 8 MiB total, on the 100×24 alternate screen. Its one-message
  control uses exactly the first message of each workload. The two sizes
  alternate order by block after a warmup. Check all rows, cursor, designated
  foreground colors and alternate-screen state, then return to the primary
  buffer and check for zero history. Use elapsed time through completion for
  latency and input bytes divided by elapsed time for throughput.
- **Agent reads.** The [short profile](2026-12-27/headless.json) times the
  change, completed write and production of an owned UTF-8 result. Reads
  include one changed cell, a full redraw, a styled redraw and an appended
  line with history. VT.js uses `formatBytes`. xterm.js uses its buffer lines
  and UTF-8 encoding. ghostty-web and wterm expose cells, which the harness
  converts to the same UTF-8 bytes. Check the output against an independent
  expectation after the timer. Fixtures avoid soft wrapping. Physical rows
  have trailing spaces trimmed and are separated by line feeds.
  A task that needs styles and per-cell positions would have a different cost.
- **Resident memory.** Use the separate memory workers in the long profile.
  After loading the API and preparing the inputs, force garbage collection,
  measure resident set size, create and populate twelve panes with different
  384-line inputs, then collect and measure again. Divide the signed difference
  by twelve. Verify all twelve histories afterward. The short profile also
  records readings after substantial parser activity. Previously resident
  storage can be reused in that case. Those readings are excluded from the
  fresh-process comparison.
- **Lifecycle.** A separate correctness probe writes to one terminal, frees it
  where supported, creates another through the same factory and checks a
  different transcript with a shorter final prompt. Each timed ghostty-web
  terminal instead starts with a clean engine loaded outside the timer.
  Memory workers share its instance across simultaneously live terminals.
  The tested wterm `WasmBridge` exposes no explicit disposal method. Its
  factory loads a new bridge and the process releases the previous one.
  The lifecycle operations therefore differ by library.

## Statistics and limitations

The browser order uses two [seeded designs](../../../scripts/peers/profiles.mjs).
Each cycle has eight blocks. A new browser launches for each block, which
contains all seven setups plus a second copy of the same VT.js default.
Each setup occupies each slot once per cycle and follows every other setup
once. The duplicate checks how much results vary even with identical software.
It never counts as another product. The headless study uses 24 blocks with a
fresh process for each of eight library/runtime combinations per block.

Browser medians and 95th percentiles pool observations for the named setup,
workload and endpoint. A timing needs a matching marker. All issued samples
count toward the denominator for coverage and for the 33.33 ms budget, which
includes launch lateness. Streaming status capture measures the fraction of
distinct states received. At a 120 Hz offered rate, a 60 Hz browser is expected
to combine updates. A missing marker cannot be assigned a latency.

For an additional check on incomplete capture, use the **time to cover a
share of all inputs**. Sort the observed latencies but compute the nearest
rank from the total issued. With 128 commands we need 64 matching images
to report the 50% threshold and 122 to report 95%. Show an unreached target
if the rank exceeds the number of observed responses. This differs from the
median or p95 conditional on a capture. These latencies start at actual launch.
The scheduled 33.33 ms budget separately accounts for lateness.

The paired tables match by block, workload and sample position. Compute the
difference for each pair with both values available, the median difference
in each block, then the median of those block medians. Counts are the blocks
with a strictly smaller median for VT.js. We round each block difference
to six decimal places in milliseconds before counting. This preserves ties
when subtracting the recorded three-decimal times in floating point.
A separate table of marginal medians
can give a different ordering. See [the calculation](../../../scripts/peers/summarize.mjs).

For headless write trials, each block contributes one observation for each
volume and workload. For agent reads, each block contributes the process median
of 32 timed samples after three warmups. Memory contributes one delta per
block. Use the midpoint of the middle observations and the nearest rank for
p95. With just 16 opens per setup, p95 is the largest observation. The reported
tails are descriptive. A block contains correlated observations. Hardware,
load, power policy, fonts, drivers, implementation features and network behavior
can all change the outcome. These numbers cover one Apple M5 host.

### Recorder revisions

Each timed series used fixed recorder code. The same pinned package and
browser asset hashes apply across the following stages. For an exact
historical rerun, use the linked scripts for that stage. The current
verifier checks the original data together.

| Stage | Recorder source |
| --- | --- |
| Headless workers and inputs | [be8fde5](https://github.com/gkoreli/ghostty-vt-js/tree/be8fde5cf3608c30287944b97a916157ecc05596/scripts) |
| Chrome, Firefox and WebKit direct writes | [052927f](https://github.com/gkoreli/ghostty-vt-js/tree/052927ff8708c2da9779b3974e20727d63e2dfa5/scripts) |
| Chrome alternate screen, PTY replies and screencast | [ebf1740](https://github.com/gkoreli/ghostty-vt-js/tree/ebf17402728d01f2c9683d801cfc6afeb878c02b/scripts) |
| Intermediate state and synchronized output | [a83130b](https://github.com/gkoreli/ghostty-vt-js/tree/a83130baaf3aa72411da45936dfe078f2c6d22af/scripts) |
| Reply dispatch after a key | [b8770ba](https://github.com/gkoreli/ghostty-vt-js/tree/b8770ba5f7198a80d8d4a814b82a49b7302952be/scripts) |
| One-byte echo, mixed panes, screenshot control, Firefox and WebKit PTY | [b38b3d6](https://github.com/gkoreli/ghostty-vt-js/tree/b38b3d65aa313cabceda2d337e148720560d4717/scripts) |
| Context count and alpha control | [1dcd7f9](https://github.com/gkoreli/ghostty-vt-js/tree/1dcd7f9bcc6e5f791cd43d52078238f13135361c/scripts) |

The original design covered direct writes, program replies, capture and
headless tasks. We added controls for marker overhead, recent input,
missing captures and multiple panes as specific questions arose. The
[decision record](../../adr/049-end-to-end-terminal-comparisons.md)
explains each choice. The diagnostic runs do not replace the first samples.

## Reproduce

Use Bun 1.5.0, Node 24.22.2, Git and tar. Run in a checkout with these scripts,
from the repository root. The recorded checks need no network after installation.

```sh
bun install --frozen-lockfile
bun run check:benchmarks
bun scripts/check-peers.mjs
bun scripts/peers/tables.mjs
```

The [chart data](charts.json) are a projection of the verified sample files.
Pages builds read this small file. Both the publication check and the browser
test independently compare it with the measurements. After changing an input
or calculation, generate the chart data again and review the table changes.

```sh
bun scripts/check-peers.mjs --json > docs/benchmarks/terminals/charts.json
bun scripts/peers/tables.mjs
bun run check:benchmarks
```

This is the December 27 archive. The commands below use the [original recorder](https://github.com/gkoreli/ghostty-vt-js/tree/2f6a5f8fbce398a00201593af44489ce8282a0e4).
Check out that revision for an independent run with these versions. For
new measurements on `main`, use the [current protocol](../1.19.0.md#verify-the-results).

Install the Playwright browsers and use an idle machine
with WebGL2, loopback sockets and a raw PTY. The published run used macOS arm64
and system Chrome 159.0.8154.113. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE`,
`PLAYWRIGHT_FIREFOX_EXECUTABLE` or `PLAYWRIGHT_WEBKIT_EXECUTABLE` to override
the respective executables. Different software or browser builds can fail the
backend checks.

```sh
set -eu
bun run playwright install chromium firefox webkit
work=$(mktemp -d)
bun scripts/bench-peers-node.mjs "$work/headless.json"
bun scripts/bench-peers-node.mjs --steady "$work/steady.json"
bun scripts/check-peer-rendering.mjs "$work/rendering.json"
bun scripts/check-peer-dispatch.mjs "$work/dispatch.json"
bun scripts/check-peer-surface.mjs "$work/surface.jsonl"
bun scripts/check-peer-panes.mjs "$work/panes.jsonl"
bun scripts/check-peer-panes.mjs "$work/contexts.jsonl" --contexts
bun scripts/bench-peers.mjs "$work"
bun scripts/check-peers.mjs "$work" --only chromium,firefox,webkit,alternate,program,program-firefox,program-webkit,capture,echo --json > "$work/summary.json"
```

The `--latest` check fails if any npm tag has moved. Use the archived observations
for the published comparison. The full report requires its original tag check.
For a fresh run with frozen peers after a tag moves, use `--only` with the verifier.
For a quick installation test use a separate directory and `--smoke` on both
browser commands. The full report rejects abbreviated runs. Results are never
written over existing recordings.

```sh
smoke=$(mktemp -d)
bun scripts/bench-peers.mjs "$smoke" --only program,capture,echo --smoke
bun scripts/check-peers.mjs "$smoke" --only program,capture,echo --smoke
```
