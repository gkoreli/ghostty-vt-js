# WebGL2 in Ghostty VT.js 1.18.0

[Interactive charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#webgl) · [Release report](../../1.18.0.md) · [GPU timers](#gpu-timers) · [Sessions](#sessions) · [Reproduce](#reproduce)

**Both VT.js versions reached the render event sooner than xterm.js at the median
on all four bursts in both runs.** The size of that lead varied. The change from
1.17.0 to 1.18.0 was smaller and depended on the workload. The two VT.js releases
had very similar median GPU times. xterm.js spent less time inside its renderer
methods on all four bursts.

The tests used the published npm packages on December 27, 2026, on an Apple M5
running macOS arm64, Chrome 159.0.8154.113 with ANGLE Metal and Bun 1.5.0.
The first run and an independent repeat used identical package files, browser
builds and inputs. The charts open on the repeat. Both runs are shown below.

## What the default browser terminal does

- The [root entry](../../../../packages/ghostty-vt-js/src/browser-terminal/interfaces.ts#L17-L19)
  defaults to `renderer: "auto"`. It [tries WebGL2 first](../../../../packages/ghostty-vt-js/src/browser-terminal/gpu/create-renderer.ts)
  and uses Canvas 2D if it cannot acquire a WebGL2 context. The
  [Canvas entry](../../../../packages/ghostty-vt-js/src/canvas/index.ts) always uses Canvas.
  These tests omitted the option on both VT.js versions and checked that WebGL2 was active.
- xterm.js 6.0.0 [starts with a DOM renderer](https://github.com/xtermjs/xterm.js/blob/6.0.0/src/browser/CoreBrowserTerminal.ts#L583-L585).
  We loaded [`@xterm/addon-webgl` 0.19.0](https://github.com/xtermjs/xterm.js/blob/6.0.0/addons/addon-webgl/README.md)
  for this comparison. [Canvas measurements](../../1.18.0.md#canvas) use Coder's
  ghostty-web because it [draws with Canvas 2D](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/lib/apprt/mount.ts#L597).
- Every timed burst used `write(chunk)` without a completion callback. In VT.js the
  [write queue](../../../../packages/ghostty-vt-js/src/browser-terminal/write-buffer.ts)
  copies byte input and drains it asynchronously on both renderers. An optional
  `write(chunk, callback)` tells the caller when parsing finishes. A program's
  cursor query and the browser's render event work without that callback.

Both VT.js renderers share the [browser terminal](../../../../packages/ghostty-vt-js/src/browser-terminal/terminal.ts),
the headless core, the signed libghostty-vt 1.1.0 WebAssembly module, reply delivery,
frame scheduling and [row decoding](../../../../packages/ghostty-vt-js/src/engine/vt/render-state.ts).
The paths diverge when they prepare and paint rows.
[Canvas](../../../../packages/ghostty-vt-js/src/browser-terminal/renderer.ts) can combine adjacent
background fills. [WebGL2](../../../../packages/ghostty-vt-js/src/browser-terminal/gpu/core/webgl2-renderer.ts)
uses typed buffers, a glyph atlas and instanced draws. A saving in Canvas fills
has no direct counterpart in the GPU path.

## Time to the render event

[First run](public.jsonl) · [Repeat](repeat/public.jsonl)

The clock starts at the first write and stops at the first public `onRender`
covering the final marker row after a correct cursor reply. This includes input
handling, parsing, waiting for a frame and draw submission. The browser can
present the image later. [VT.js emits the drawn row range](../../../../packages/ghostty-vt-js/src/browser-terminal/terminal.ts#L1897).
In xterm.js the public event [forwards viewport changes](https://github.com/xtermjs/xterm.js/blob/6.0.0/src/browser/CoreBrowserTerminal.ts#L478-L480)
that the [render service emits after drawing](https://github.com/xtermjs/xterm.js/blob/6.0.0/src/browser/services/RenderService.ts#L189-L203).
A redraw alone need not trigger that public event.

Each timing cell gives the **median / 95th percentile** of 48 bursts per build.
We average the two middle observations and use nearest rank for p95.
Times are in milliseconds (ms) or microseconds (µs), as marked.

| Run | Burst, ms | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | --- | ---: | ---: | ---: |
| First | Plain log | 11.33 / 17.25 | 9.99 / 17.44 | 12.41 / 23.35 |
| First | Styled log | 11.66 / 18.45 | 11.28 / 16.82 | 16.72 / 27.68 |
| First | CJK text | 9.52 / 16.94 | 9.29 / 16.89 | 12.08 / 19.29 |
| First | Synchronized redraws | 10.33 / 16.85 | 9.73 / 16.80 | 10.99 / 17.01 |
| Repeat | Plain log | 10.26 / 17.47 | 10.17 / 17.38 | 19.91 / 27.80 |
| Repeat | Styled log | 11.69 / 17.41 | 11.76 / 16.89 | 19.74 / 28.05 |
| Repeat | CJK text | 10.11 / 17.22 | 10.51 / 16.90 | 17.11 / 28.04 |
| Repeat | Synchronized redraws | 10.16 / 17.04 | 9.56 / 17.16 | 11.80 / 17.47 |

Relative to xterm.js, 1.18.0 took **11–33% less time** at the median in the first
run and **19–49% less** in the repeat. The plain log illustrates the variation.
VT.js moved from 9.99 to 10.17 ms while xterm.js moved from 12.41 to 19.91 ms.
These two runs cannot identify the cause of that change.

Relative to 1.17.0, 1.18.0 reached this event sooner at the median on four
bursts in the first run and two in the repeat. On the repeat, styled output
and CJK text took 0.07 and 0.39 ms longer respectively, using unrounded medians.
An earlier event can come from finishing parsing in time for a frame even
when the renderer itself costs more.

### How often the same result held

Each comparison counts how often the first package took strictly less time
than the second. **First run → repeat**, out of 192 comparisons per run.
Ties count for neither. Each page runs the three builds in turn, so
pairs from that page share timing conditions.

| Out of 192 | 1.17 vs xterm.js | 1.18 vs xterm.js | 1.18 vs 1.17 |
| --- | ---: | ---: | ---: |
| Render event | 127 → 140 | 137 → 143 | 111 → 108 |
| Cursor reply | 192 → 192 | 192 → 192 | 88 → 92 |
| Write return | 0 → 0 | 0 → 0 | 103 → 110 |
| Renderer calls | 28 → 20 | 50 → 44 | 139 → 148 |
| GPU timer | 91 → 83 | 93 → 90 | 122 → 101 |
| Readback | 140 → 148 | 146 → 149 | 105 → 104 |

The harness targets the same point in separate frames. Actual arrival relative
to the frame start differed by over 1 ms in 32 of 192 VT.js 1.18.0 and xterm.js
pairs in the first run and 24 in the repeat. Restricting the comparison to
arrivals within 1 ms of each other, VT.js had the earlier event in **109/160**
and **119/168** pairs. The tables above retain every measured burst.

## Write return and cursor reply

[First run](public.jsonl) · [Repeat](repeat/public.jsonl)

**Return to caller** measures all 33 write calls. xterm.js can
[retain the byte arrays](https://github.com/xtermjs/xterm.js/blob/6.0.0/src/common/input/WriteBuffer.ts#L108-L130).
VT.js takes its own copy so the caller can reuse the bytes immediately.
The test leaves the arrays unchanged for all three libraries.

| Run | Burst, µs | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | --- | ---: | ---: | ---: |
| First | Plain log | 122.5 / 175.0 | 110.0 / 245.0 | 15.0 / 30.0 |
| First | Styled log | 102.5 / 165.0 | 105.0 / 170.0 | 10.0 / 20.0 |
| First | CJK text | 105.0 / 190.0 | 110.0 / 210.0 | 10.0 / 20.0 |
| First | Synchronized redraws | 67.5 / 150.0 | 60.0 / 125.0 | 15.0 / 35.0 |
| Repeat | Plain log | 192.5 / 260.0 | 180.0 / 385.0 | 25.0 / 45.0 |
| Repeat | Styled log | 130.0 / 185.0 | 125.0 / 200.0 | 10.0 / 25.0 |
| Repeat | CJK text | 177.5 / 275.0 | 157.5 / 245.0 | 15.0 / 30.0 |
| Repeat | Synchronized redraws | 110.0 / 195.0 | 92.5 / 140.0 | 15.0 / 35.0 |

**Cursor reply** runs from the first write through the correct response to the
last [cursor position request](https://ghostty.org/docs/vt/csi/dsr). Both VT.js
versions replied before xterm.js in every measured pair on this schedule.
The cost includes the entire burst. For a single query see the
[headless test](../../1.18.0.md#a-query-in-isolation).

| Run | Burst, ms | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | --- | ---: | ---: | ---: |
| First | Plain log | 1.43 / 2.67 | 1.48 / 3.16 | 9.56 / 19.12 |
| First | Styled log | 9.31 / 11.51 | 9.10 / 11.22 | 13.83 / 16.08 |
| First | CJK text | 3.47 / 5.70 | 3.57 / 5.99 | 7.95 / 14.19 |
| First | Synchronized redraws | 2.67 / 5.25 | 2.55 / 6.08 | 4.92 / 11.82 |
| Repeat | Plain log | 2.61 / 4.19 | 2.61 / 3.17 | 17.18 / 20.95 |
| Repeat | Styled log | 10.78 / 11.57 | 10.85 / 11.55 | 15.42 / 16.39 |
| Repeat | CJK text | 6.05 / 7.22 | 5.87 / 6.84 | 13.28 / 16.36 |
| Repeat | Synchronized redraws | 4.79 / 6.86 | 4.66 / 7.03 | 9.43 / 11.86 |

## Renderer calls

[First run](trace.jsonl) · [Repeat](repeat/trace.jsonl)

A separate pass sums main-thread elapsed time inside VT.js `render` and
xterm.js `renderRows` through the marker. This includes any stalls in those
methods. Their responsibilities differ. The measurement excludes time waiting
to enter them and work elsewhere in the browser.

| Run | Burst, µs | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | --- | ---: | ---: | ---: |
| First | Plain log | 645.0 / 855.0 | 565.0 / 705.0 | 400.0 / 1,105.0 |
| First | Styled log | 205.0 / 365.0 | 185.0 / 255.0 | 170.0 / 200.0 |
| First | CJK text | 355.0 / 565.0 | 285.0 / 390.0 | 145.0 / 390.0 |
| First | Synchronized redraws | 357.5 / 695.0 | 367.5 / 525.0 | 187.5 / 900.0 |
| Repeat | Plain log | 682.5 / 830.0 | 585.0 / 845.0 | 442.5 / 1,165.0 |
| Repeat | Styled log | 200.0 / 260.0 | 185.0 / 245.0 | 170.0 / 190.0 |
| Repeat | CJK text | 357.5 / 470.0 | 290.0 / 385.0 | 157.5 / 395.0 |
| Repeat | Synchronized redraws | 365.0 / 490.0 | 375.0 / 525.0 | 195.0 / 235.0 |

Relative to 1.17.0, median time inside VT.js renderer calls dropped on the three
text workloads in both runs. Synchronized redraws took about 3% longer.
xterm.js had lower medians in all eight comparisons with 1.18.0.

## GPU timers

[First run](timers.jsonl) · [Repeat](repeat/timers.jsonl)

A separate pass uses [`EXT_disjoint_timer_query_webgl2`](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/)
around each renderer call, waits for available results, rejects disjoint clocks
and sums elapsed query time per burst. These intervals can include gaps between
commands. They can overlap CPU work. Adding them to renderer time would double
count some work.

| Run | Burst, µs | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | --- | ---: | ---: | ---: |
| First | Plain log | 67.5 / 213.8 | 67.2 / 81.5 | 228.6 / 532.2 |
| First | Styled log | 112.7 / 295.1 | 111.6 / 258.0 | 104.8 / 233.6 |
| First | CJK text | 59.2 / 114.1 | 59.1 / 506.0 | 118.6 / 225.0 |
| First | Synchronized redraws | 55.6 / 116.5 | 55.7 / 103.3 | 49.0 / 167.5 |
| Repeat | Plain log | 67.3 / 204.4 | 67.4 / 137.5 | 150.7 / 579.3 |
| Repeat | Styled log | 111.8 / 324.4 | 111.7 / 374.8 | 104.7 / 562.0 |
| Repeat | CJK text | 59.5 / 458.0 | 59.0 / 525.8 | 118.1 / 304.6 |
| Repeat | Synchronized redraws | 55.4 / 288.5 | 56.0 / 519.5 | 48.2 / 218.8 |

The largest median GPU time change between VT.js versions was **about 1.2%**.
VT.js had lower medians than xterm.js for plain logs and CJK, while
xterm.js had lower medians for styled logs and redraws. The tails varied more.
For CJK, p95 was 114.1 vs 506.0 µs for 1.17.0 vs 1.18.0 on the first run and
458.0 vs 525.8 µs on the repeat.

Instrumentation can change how many draws fall inside a burst. For styled output,
VT.js 1.18.0 called its renderer more than once in 2/48 bursts in the first
main-thread trace and in 25/48 bursts in the first GPU pass. Neither probe runs
in the public event test.

## Marker readback

[First run](pixel.jsonl) · [Repeat](repeat/pixel.jsonl)

Only this pass performs a synchronous [`readPixels`](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices#avoid_blocking_api_calls_in_production)
inside the render event. Time includes the burst and the wait to read a single
changed background pixel from the WebGL2 buffer. This can stall the pipeline.
One correct marker establishes neither full-image equality nor display latency.

| Run | Burst, ms | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | --- | ---: | ---: | ---: |
| First | Plain log | 11.87 / 18.70 | 11.53 / 18.28 | 21.16 / 29.68 |
| First | Styled log | 12.04 / 17.52 | 12.15 / 17.58 | 20.88 / 28.79 |
| First | CJK text | 11.55 / 18.23 | 11.28 / 18.10 | 17.63 / 28.92 |
| First | Synchronized redraws | 10.28 / 18.91 | 11.15 / 18.95 | 12.75 / 18.71 |
| Repeat | Plain log | 11.44 / 18.54 | 11.38 / 18.96 | 21.87 / 29.46 |
| Repeat | Styled log | 12.42 / 17.58 | 12.35 / 17.97 | 21.43 / 29.23 |
| Repeat | CJK text | 11.27 / 18.33 | 11.39 / 18.00 | 18.50 / 29.42 |
| Repeat | Synchronized redraws | 10.43 / 18.51 | 11.81 / 18.18 | 12.91 / 17.94 |

## Controls

Each control changes a condition that could affect the comparison. We keep
these observations separate from the main results.

### Changing text

[First run](changing/) · [Repeat](repeat/changing/)

The main test repeats a workload while changing its final marker. Here,
alternating inputs change all 19 content rows as well. Byte lengths, style
sequences, cell widths and cursor positions stay fixed. The headers describe
the base inputs. The harness checks separate output hashes for both versions.
The alternation follows the target frame phase, so this does not isolate a
cache effect. The table shows time to the render event.

| Run | Burst, ms | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | --- | ---: | ---: | ---: |
| First | Plain log | 10.92 / 17.46 | 9.90 / 17.29 | 19.91 / 28.10 |
| First | Styled log | 11.58 / 17.38 | 11.57 / 16.99 | 19.40 / 27.16 |
| First | CJK text | 9.97 / 17.02 | 10.14 / 16.90 | 16.55 / 28.24 |
| First | Synchronized redraws | 9.98 / 16.94 | 9.34 / 16.99 | 11.28 / 16.97 |
| Repeat | Plain log | 10.36 / 17.91 | 10.87 / 17.40 | 19.33 / 27.30 |
| Repeat | Styled log | 11.99 / 22.53 | 11.80 / 16.89 | 20.36 / 28.34 |
| Repeat | CJK text | 10.21 / 16.94 | 10.17 / 17.00 | 17.09 / 25.53 |
| Repeat | Synchronized redraws | 10.33 / 17.59 | 10.63 / 17.11 | 12.23 / 17.23 |

### No scrollback

[First run](nohistory/public.jsonl) · [Repeat](repeat/nohistory/public.jsonl)

The main test requested 100 history rows. VT.js retained 267–773 and xterm.js
retained 100 in the public pass. Here we set scrollback to zero and verify an
empty history on every burst. The median time to the render event remained
lower for both VT.js releases than for xterm.js on these workloads.

| Run | Burst, ms | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | --- | ---: | ---: | ---: |
| First | Plain log | 10.83 / 17.26 | 10.54 / 17.39 | 18.37 / 27.77 |
| First | Styled log | 18.40 / 28.28 | 16.88 / 25.96 | 20.06 / 27.12 |
| First | CJK text | 10.08 / 17.06 | 10.55 / 16.88 | 16.12 / 25.71 |
| First | Synchronized redraws | 9.38 / 17.06 | 9.89 / 17.02 | 11.84 / 16.79 |
| Repeat | Plain log | 10.71 / 17.42 | 10.49 / 17.38 | 20.08 / 28.27 |
| Repeat | Styled log | 16.57 / 27.25 | 16.06 / 25.98 | 19.45 / 27.78 |
| Repeat | CJK text | 10.00 / 16.94 | 10.42 / 16.93 | 15.04 / 28.40 |
| Repeat | Synchronized redraws | 10.33 / 16.93 | 9.99 / 16.92 | 11.88 / 21.51 |

### Equal drawing buffer size

[First run](equal/timers.jsonl) · [Repeat](repeat/equal/timers.jsonl)

The same 80×20 grid and 14 px monospace font produced a 680×320 buffer in
VT.js and 640×320 in xterm.js. Here we use a 720 px host and add 1 px of
letter spacing in xterm.js to produce 720×320 in all three. Font metrics,
glyph placement and alpha settings still differ. This control measures only
GPU elapsed time. The ordering of 1.18.0 and xterm.js medians remained the same.

| Run | Burst, µs | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | --- | ---: | ---: | ---: |
| First | Plain log | 67.4 / 79.3 | 67.2 / 152.2 | 198.0 / 699.4 |
| First | Styled log | 113.6 / 197.2 | 112.8 / 205.0 | 110.0 / 171.7 |
| First | CJK text | 60.9 / 200.0 | 61.1 / 252.6 | 121.7 / 128.0 |
| First | Synchronized redraws | 56.9 / 577.8 | 55.3 / 60.7 | 51.7 / 361.5 |
| Repeat | Plain log | 67.4 / 94.4 | 67.8 / 456.9 | 135.5 / 510.1 |
| Repeat | Styled log | 113.1 / 201.7 | 113.2 / 177.0 | 109.9 / 198.4 |
| Repeat | CJK text | 60.8 / 192.3 | 61.3 / 161.6 | 122.2 / 221.9 |
| Repeat | Synchronized redraws | 56.9 / 659.6 | 57.7 / 418.0 | 50.6 / 143.9 |

## Sessions

[First run](path/) · [Repeat](repeat/path/) · [Session harness](../../../../scripts/bench-path.mjs)

This VT.js-only test uses a 160×48 grid at device scale 2. It requests
`renderer: "gpu"` and verifies WebGL2. A synthetic keydown travels through a
local WebSocket session with an immediate echo. The clock stops on the first
render event after parsing that echo. Each run alternates launch order across
six process pairs, drops 20 warmups per process and pools 480 measured keys
per release and condition. These figures exclude a real application's response,
network distance and physical display.

| Run | Key to render, ms | VT.js 1.17.0 | VT.js 1.18.0 |
| --- | --- | ---: | ---: |
| First | Quiet page | 1.60 / 16.80 | 1.60 / 16.70 |
| First | Six streaming neighbors | 9.65 / 17.10 | 9.70 / 17.30 |
| Repeat | Quiet page | 1.60 / 17.10 | 1.55 / 17.50 |
| Repeat | Six streaming neighbors | 9.50 / 17.30 | 9.80 / 17.50 |

A separate trial runs six streaming panes alone. We take the median of six
three-second samples of Chrome's main-thread task duration as a percentage of
elapsed time and count animation callbacks per second. The callback rate held
steady while main-thread use rose on 1.18.0 in both runs. These callbacks do
not count how many different images reached the screen.

| Run | Six streaming panes | VT.js 1.17.0 | VT.js 1.18.0 |
| --- | --- | ---: | ---: |
| First | Main thread busy | 10.9% | 13.1% |
| First | Animation callbacks/s | 60.3 | 60.3 |
| Repeat | Main thread busy | 11.3% | 13.1% |
| Repeat | Animation callbacks/s | 60.3 | 60.3 |

The [release session table](../../1.18.0.md#sessions) is an earlier single-process
measurement with 80 keys. It is excluded from these two comparisons.

## Downloads

The [combined browser import](bundle.json) includes `Terminal` and `WebglAddon`
in one minified module plus xterm.js CSS. With Brotli quality 11 that is
90,111 + 764 = **90,875 bytes**. The DOM import with CSS is **75,031 bytes**.
The VT.js root import includes WebGL2 and Canvas, plus a separate signed
WebAssembly download. Its first transfer is 67,619 + 244,682 = **312,301 bytes**.
See [all encoding and cache assumptions](../../1.18.0.md#complete-downloads).
These are consumer bundle measurements. The timing harness loads the published
xterm.js modules separately.

## Reproduce

The release tag predates this follow-up. Use a checkout containing the
[recorder](../../../../scripts/bench-webgl.mjs), [verifier](../../../../scripts/check-webgl.mjs)
and the [Markdown tables](../../../../scripts/webgl-tables.mjs). Run from the
repository root with Bun 1.5.0.

```sh
bun install --frozen-lockfile
bun run check:benchmarks
bun scripts/check-webgl.mjs
bun scripts/check-webgl.mjs docs/benchmarks/1.18.0/webgl/repeat
bun scripts/webgl-tables.mjs
```

For a fresh measurement, point `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to Chrome
or install Playwright's Chromium with `bun run playwright install chromium`.
Use an idle machine with hardware WebGL2, the elapsed-time extension and
loopback networking. The historical checks require matching drawing buffer
geometry. A different system font or GPU configuration may fail those checks.
The recorder needs a new output directory and downloads the four
[integrity-pinned npm tarballs](../../../../scripts/benchmark-packages.mjs).

```sh
work=$(mktemp -d)
bun scripts/bench-webgl.mjs "$work/run"
bun scripts/check-webgl.mjs "$work/run" --json > "$work/summary.json"
```

Each of ten browser passes uses a new browser and six fresh pages, one per
package order. A page runs the builds in turn. For each of the
[four workloads](../../../../scripts/canvas-workloads.mjs) there are four warmups
and eight target frame phases per build. This yields 6 × 4 × 8 × 3 = 576
measured bursts per pass, or **5,760 per run**. A burst contains 32 byte
arrays and a final 36-byte marker and cursor query. The log workloads write
16,384 lines each. The redraw workload issues 512 synchronized updates.
They need not produce 512 visible frames.

The live checks cover the actual VT.js engine digest, context and renderer,
one correct reply, visible text with wide spacers, the final marker and a bold
cell on styled output. The pixel pass also checks the expected RGBA value.
The offline verifier rebuilds the expected text independently, checks the
recorded identities, phases, order, geometry and sample counts, then recomputes
the distributions. It cannot replay a GPU or infer when the display updated.
No timing or ranking is a pass condition.
