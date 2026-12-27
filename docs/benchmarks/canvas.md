# Where the Canvas time goes

[1.18.0 release comparison](1.18.0.md#canvas) · [How to reproduce](#reproduce) · [ADR-047](../adr/047-queued-output-and-canvas.md)

This report preserves the pre-release investigation. Throughout it, `main` refers
to the measured development commit below. Use the [release results](1.18.0.md)
for the published package and the follow-up on cursor replies.

**VT.js spent less time drawing than ghostty-web in 384 of 384 paired bursts.**
Time spent waiting for a frame also matters. VT.js finished drawing sooner in 357 pairs.
In a separate run the browser could read the changed pixel sooner in 366 pairs.
For cursor replies the result depends on how the application sends output.

This is a [development build](https://github.com/gkoreli/ghostty-vt-js/commit/b97320f5e2c8c6b0ba360f3c8b5daa2ba2eae3cd)
on `main`, compared with the published **1.17.0** and
[Coder's ghostty-web 0.4.0-next.66.gf027daf](https://github.com/coder/ghostty-web/tree/f027daf0840c4907efc66495dac9cc87b0ac159e).
“Peer” below means that specific prerelease. The development tarball still carries 1.17.0
in its manifest. Its role and JavaScript digest distinguish it from the npm release.
Chrome compiled and instantiated [the same signed libghostty-vt 1.1.0](../../packages/ghostty-vt-js/wasm/release.json)
for all three. The [release report](1.17.0.md#canvas-responsiveness) remains unchanged.

## Time inside the renderer

The four workloads send plain logs, ANSI colors per word, Chinese and Japanese text
(the CJK case) and 512 synchronized screen redraws. Each sends 32 separate byte arrays
followed by a 36-byte marker and cursor query. The default path calls `write(chunk)`
without a callback.

Each timing pair gives **median / p95 in milliseconds**. Smaller is better. Draw work is
elapsed time in the Canvas renderer, summed across draws through the marker. It excludes
waiting for the browser, most input handling and physical presentation. The ratio divides
the peer median by the main median before rounding. “Faster draws” counts individual pairs
in which main took less time than the peer.

| Output | VT.js 1.17.0 | VT.js main | ghostty-web | Peer / main | Faster draws |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plain log | 1.50 / 2.70 | 1.11 / 1.70 | 2.25 / 3.66 | 2.02× | 48/48 |
| Styled log | 0.39 / 0.45 | 0.32 / 0.38 | 0.76 / 0.90 | 2.37× | 48/48 |
| CJK text | 0.68 / 0.76 | 0.56 / 0.66 | 1.52 / 1.85 | 2.73× | 48/48 |
| Synchronized redraws | 0.27 / 0.31 | 0.22 / 0.26 | 0.58 / 0.61 | 2.61× | 48/48 |

The renderer already had an advantage in 1.17.0. Main took 18–26% less draw time than
1.17.0 at the median. It beat 1.17.0 in 366 of the 384 individual draw comparisons.
The opening totals cover both default and callback writes. [Raw draw samples](canvas/draw.jsonl)

We repeated the full suite after adding a check for the repainted rows. The tables
report the repeat. In the [first run](https://github.com/gkoreli/ghostty-vt-js/tree/d111bd2cdbd0908fde95c702d6f4d41b62374f98/docs/benchmarks/canvas),
with the same package, main took less draw time than the peer in 384 pairs, finished
drawing sooner in 349 and had an earlier pixel read in 351. Total time to the marker
varied more than the time inside the renderer.

## What reaches the canvas

“Draw complete” starts at the first write and ends when the renderer returns after the
cursor reply. The [test](../../scripts/bench-canvas-paired.mjs) rejects a return that
does not report repainting the marker row. A second pass checks the marker using
`getImageData` in a task after the animation callbacks. Reading pixels can
[change browser rendering costs](https://html.spec.whatwg.org/multipage/canvas.html#concept-canvas-will-read-frequently).
Actual launch times also vary between passes. Compare the two libraries in each pass
separately. Neither measure establishes when a monitor displayed the frame.

| Output | Main draw complete | Peer draw complete | Main pixel | Peer pixel | Earlier pixel |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plain log | 10.81 / 17.69 | 13.11 / 19.21 | 12.70 / 19.64 | 13.63 / 21.41 | 42/48 |
| Styled log | 11.23 / 17.01 | 11.83 / 17.46 | 11.69 / 17.60 | 12.47 / 18.29 | 45/48 |
| CJK text | 10.84 / 17.09 | 11.52 / 18.07 | 10.68 / 17.79 | 12.69 / 19.36 | 46/48 |
| Synchronized redraws | 9.93 / 16.85 | 28.60 / 30.52 | 10.75 / 17.12 | 29.40 / 30.97 | 48/48 |

[Readback samples](canvas/pixel.jsonl) include the actual arrival time and how many
animation callbacks elapsed. The first callback can itself run late when the main
thread is busy. In the draw pass the task posted from the first observer callback
found a completed paint on every default burst for all three builds. All 1,152
repaint ranges, including callback writes, covered rows 0–19.

## Why the reply times are close

[Coder's public writer](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/lib/terminal.ts#L293-L333)
parses synchronously when there is no completion callback, pending timer or `onWriteParsed`
listener. It can answer a query before the call returns. Requesting completion per chunk
selects its owned, queued path. [VT.js](../../packages/ghostty-vt-js/src/browser-terminal/write-buffer.ts)
always queues. A host can [reuse its buffer immediately](../../packages/ghostty-vt-js/test/write-path.test.ts)
and a [reply listener](../../packages/ghostty-vt-js/test/browser-terminal-effects.test.mts)
cannot jump ahead of earlier work. Every burst checks the expected cursor report
and visible text. The callback cases also check completion count and order.

The first four timing columns below cover the default path. “Returns” ends when all the
write calls return. “Reply” ends when the cursor report arrives. The last two columns use
a completion callback on all 33 chunks for both libraries. Times are medians in milliseconds.

| Output | Main returns | Peer returns | Main reply | Peer reply | Main queued reply | Peer queued reply |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain log | 0.16 | 3.55 | 3.24 | 3.55 | 2.71 | 2.95 |
| Styled log | 0.11 | 10.72 | 10.74 | 10.72 | 10.47 | 10.74 |
| CJK text | 0.14 | 6.45 | 6.44 | 6.44 | 5.73 | 6.07 |
| Synchronized redraws | 0.07 | 28.00 | 2.28 | 28.00 | 2.53 | 30.29 |

Without callbacks, main answered plain text 0.305 ms sooner. The peer answered styled
text 0.015 ms sooner. The CJK medians were within 0.005 ms. Main had the lower median
reply in all four callback comparisons. The differences on ordinary output varied
between runs.

Pairing helps interpret small gaps. Main answered sooner in 29 of 48 plain bursts,
27 of 48 styled bursts and 29 of 48 CJK bursts without callbacks. The two separate
styled medians slightly favor the peer even though more individual pairs favor main.
The [instrumented run](canvas/trace.jsonl) separates time inside
`ghostty_terminal_vt_write`, including callbacks, from elapsed time outside it.
Instrumentation changes costs, so its times are diagnostic.

The native write interval includes synchronous effects. On the three text bursts, time outside
that interval was 0.205–0.395 ms on main versus 0.120–0.313 ms on the peer at the median.
Our writer must take ownership and wait for its scheduled turn. It returned to the caller
in 0.11–0.16 ms, while the peer's caller waited through parsing. Coder’s reusable staging
window needed no new allocation in these warm bursts. On styled output the peer entered
the native writer after 0.020 ms and main after 0.120 ms at the median. Both spent about
10.5 ms in native writes. Optimizing drawing alone cannot make that reply arrive sooner.

## The original three losses

The [original benchmark](../../scripts/bench-cadence.mjs) starts the next sample after **both**
a poll in an animation callback and a task posted from that callback have seen the marker.
The HTML event loop [runs animation callbacks in registration order](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#run-the-animation-frame-callbacks).
In 1.17.0, the queue registered the paint after parsing. The in-frame poll could run
before paint and wait another frame even though the later task already saw the marker.
The peer's synchronous path registered the paint first.

On main an enqueue reserves a callback. If the queue finishes in time, a host overlay
registered after `write` can observe the new screen. If it runs too soon, the reservation
does nothing and the drain schedules a new frame. The animation callback never parses
input. Use a write callback to know when parsing finishes and `onRender` to observe damage.

On the [original schedule rerun](canvas/cadence.jsonl) the peer still answered all three
text workloads 0.20–0.50 ms sooner. The marker readings were 0.10 ms apart for plain
and CJK output. Styled output tied.
Each pixel column uses the read after animation callbacks. Values are medians in milliseconds.

| Output | 1.17.0 reply | Main reply | Peer reply | 1.17.0 pixel | Main pixel | Peer pixel |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain log | 3.40 | 2.00 | 1.75 | 18.60 | 16.20 | 16.10 |
| Styled log | 11.75 | 9.65 | 9.15 | 17.00 | 16.25 | 16.25 |
| CJK text | 3.70 | 2.70 | 2.50 | 17.20 | 16.50 | 16.40 |
| Synchronized redraws | 3.90 | 2.60 | 19.60 | 17.10 | 16.50 | 20.85 |

The [observer control](canvas/probe-first.jsonl) changes only when the first poll registers.
The arrows show the usual order followed by poll-first. “In-frame” measures the observer
inside the callback. The first three columns measure the later task in each run.

| Output | 1.17.0 | VT.js main | ghostty-web | 1.17.0 in-frame | Main in-frame | Peer in-frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain log | 18.60 → 18.40 | 16.20 → 17.95 | 16.10 → 19.00 | 32.50 → 32.50 | 16.00 → 32.40 | 16.00 → 32.55 |
| Styled log | 17.00 → 16.95 | 16.25 → 16.95 | 16.25 → 17.80 | 33.00 → 32.95 | 16.20 → 32.90 | 16.20 → 33.00 |
| CJK text | 17.20 → 17.10 | 16.50 → 17.10 | 16.40 → 18.10 | 33.10 → 33.00 | 16.40 → 33.00 | 16.35 → 33.00 |
| Synchronized redraws | 17.10 → 17.10 | 16.50 → 17.30 | 20.85 → 20.90 | 33.00 → 32.80 | 16.35 → 32.90 | 20.50 → 33.10 |

In the 192 paced samples per build, the later task saw the marker a frame before the in-frame
observer **192 times on 1.17.0 and zero times on main or the peer**. Registering that observer
first produced this result 192 times on all three builds. Main then led on all three text
workloads, reversing two small gaps and breaking the styled tie. Changing the observer also
changes the previous sample's completion and therefore the next burst's launch time.
The effect on later replies cannot be attributed to parser throughput alone. The
paired test starts each timed burst from an independent timer relative to a fresh
frame. We retain the original test to show the difference.

## What changed in the implementation

The arrows below compare 1.17.0 with main for default writes. Input bytes exclude
the marker and query. Staging bytes show the size of main's one native allocation
through the reply. They do not measure simultaneous or retained memory. Getter counts
include single and batched calls for the final draw. Both VT.js builds made the same
number of `fillText` calls.

| Output | Input bytes | Staging bytes | Cell selections | Cell getter calls | Background fills | Text draws |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain log | 992,343 | 32,760 | 147 → 2 | 296 → 4 | 180 → 22 | 951 |
| Styled log | 1,528,986 | 65,528 | 112 → 39 | 263 → 40 | 100 → 21 | 558 |
| CJK text | 939,162 | 32,760 | 74 → 1 | 149 → 2 | 100 → 21 | 406 |
| Synchronized redraws | 354,664 | 16,376 | 93 → 20 | 206 → 21 | 100 → 21 | 245 |

- **Input.** The peer [reuses native input storage](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/lib/vt/bridge.ts#L878-L906).
  Our queue reuses retired private byte arrays and shares a temporary WebAssembly window
  during a drain. Across the two trace passes main called `ghostty_wasm_alloc` once
  in each of 768 bursts before replying. The release called it 32 times in 767 bursts,
  and 33 times in one styled burst that also drew before replying. The counter includes
  work outside input staging. A yield can require another window. A weak spare list
  holds at most 2 MiB per queue and may disappear at any collection. Live queued output
  is separate. [Allocation and transfer tests](../../packages/ghostty-vt-js/test/input-window.test.ts)
- **Cells.** The [packed row reader](../../packages/ghostty-vt-js/src/engine/vt/row-cells.ts)
  reads true-color erasures directly, caches a repeated palette index within the row and
  batches styles and resolved colors. The Canvas renderer reads geometry once, combines
  adjacent equal background fills and asks for ligature styles only after a textual match.
- **Redraws.** Both implementations snapshot on every hold start. In the default redraw
  trace both made 512 native render-state updates before the reply. The peer's
  [hold capture](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/lib/vt/bridge.ts#L2637-L2685)
  [decodes damaged rows](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/lib/vt/bridge.ts#L3177-L3187).
  Before the reply the peer selected 10,220 cells and made 10,220 cell getter calls.
  VT.js made zero of either. VT.js keeps the native snapshot and [decodes on demand](../../packages/ghostty-vt-js/src/engine/vt/render-state.ts).
  The first visible prefix and the last completed screen both survive.

For context, the peer drew 1,620 background rectangles and made 1,600 text calls in the
plain frame. Both VT.js builds made 951 text calls. The main build also combined
adjacent background fills. These are calls observed on the measured canvas. They cannot
establish the cost of an individual call or GPU execution time.

## What reuse saves

The [storage control](../../scripts/bench-queue-storage.mjs) opens the **same build**
twice and disables only the return of retired buffers to the spare list in one terminal.
Both take private copies and use the same native staging, scheduling and display code.
Six pages alternate the order. Each workload has four warmups and eight observations per
page. The first pass times the calls. A separate pass tracks backing buffers by identity,
checks that no queued chunk shares caller or pending storage, and counts new capacity.

| Output | Fresh copies, return ms | Reuse, return ms | Reused buffers | New capacity with reuse |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 0.240 | 0.188 | 762 / 1,536 | 24,030,864 B |
| Styled log | 0.145 | 0.090 | 996 / 1,536 | 25,852,536 B |
| CJK text | 0.225 | 0.105 | 1,253 / 1,536 | 8,335,404 B |
| Synchronized redraws | 0.130 | 0.115 | 1,068 / 1,536 | 5,192,736 B |

Reuse reduced cumulative new backing capacity for the 6,144 large chunks from
183,127,440 to 63,411,540 bytes. The queue still copies every input byte. The median
time to return fell in all four cases, with 151 of 192 individual pairs returning
sooner. The effect on cursor replies varied. Redraw replies took 6.01 ms with reuse
and 5.91 ms with fresh storage on this schedule.

With both panes still open, we asked [Chrome to collect garbage](https://chromedevtools.github.io/devtools-protocol/tot/HeapProfiler/#method-collectGarbage).
All 12,736 [weak references](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/WeakRef)
to the large backing buffers in the second pass had cleared, including warmups and both
configurations. The largest spare list observed after a burst held
1,536,480 bytes. The [samples](canvas/storage.jsonl) show what could be collected.
They cannot predict collection frequency, peak live memory or process residency.

## Cost of the changes

Importing `Terminal` and `init` from `/canvas` with Bun 1.5.0 adds **1,278 Brotli bytes**
over 1.17.0. These are minified browser imports. The Wasm stays separate and is counted
once. The peer's default import embeds it.

| Browser download | VT.js 1.17.0 | VT.js main | Change |
| --- | ---: | ---: | ---: |
| Canvas JavaScript | 216,058 B | 220,189 B | +4,131 B |
| Canvas JavaScript, Brotli | 55,940 B | 57,218 B | +1,278 B |
| WebAssembly, Brotli | 244,682 B | 244,682 B | 0 B |
| Combined, Brotli | 300,622 B | 301,900 B | +0.43% |

The peer's corresponding Brotli download was 392,406 bytes. Our root terminal and
headless entry points gained 1,154 and 339 Brotli bytes respectively. The client,
`textOf`, `cellsOf` and URL setter remained byte-identical. See the
[main](canvas/bundles.json) and [release](1.17.0/bundles.json) import measurements.

## Controls and limits

- Chrome 159 on macOS arm64, Apple M5, ANGLE Metal, 80×20, 14 px monospace and device
  scale 1. Each paired pass used six fresh pages, one per permutation of the three builds.
  All terminals were on the same page. They received the same inputs one at a time.
  Four warmups preceded eight evenly spaced target phases per workload and write mode.
  That gives 48 paired observations per group. The queue can yield after 12 ms.
  Target and actual arrival can differ. We report the pooled median and nearest-rank p95.
  Repeated observations share a page, so counts describe these samples only.
- The usual runs request 100 history rows. The peer passes that number to Ghostty.
  VT.js [allows headroom](../../packages/ghostty-vt-js/src/wasm/terminal.ts) for whole-page
  eviction. At 80 columns that yields a native cap of 773. In a separate
  [matched-history trace](canvas/match.jsonl) the peer requested 773. Every triplet
  had the same final retained depth. Main's renderer took less time in all 384
  matched pairs as well.
- The original cadence runs use one warmup plus five bursts per group. Plain output appears
  in three groups, giving 90 measured bursts per library. The other cases have 30.
  The [integrity pins](../../scripts/benchmark-packages.mjs) cover the npm archives.
  The paired runs also hash what the browser compiled and check the module used by each
  instance. The WebAssembly SHA-256 is `88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b`.
- Every comparison checks the reply and visible text including wide spacers. The paired
  cases check bold text, callback order and exact byte counts in the trace. An untimed
  [cell check](../../scripts/check-canvas-cells.mjs) also constructs the expected
  20×80 view for each workload independently, with a shared palette. It checks text,
  widths, foreground and background RGB values and eight style flags. Blank cells
  compare as spaces. A wide spacer has width zero and no text. All three builds
  matched those [expected views](canvas/cells.json) down to the last column.
- Separate checks matched 1.17.0 pixel for pixel in [Chrome 159](canvas/bitmaps.json),
  [Firefox 162](canvas/bitmaps-firefox.json) and [WebKit 27.2](canvas/bitmaps-webkit.json).
  Each browser compared 48 images covering 27,072,000 pixels across six cases, four
  scales and two opacities. Intentional changes
  have independent checks for [explicit color and transparency](../../scripts/check-appearance.mjs)
  and [synchronized updates](../../scripts/check-scrollback.mjs). No test assumes identical
  font rasterization between different libraries.

## Reproduce

Use the scripts on main with Bun 1.5.0. Build the
[measured source](https://github.com/gkoreli/ghostty-vt-js/tree/b97320f5e2c8c6b0ba360f3c8b5daa2ba2eae3cd)
in a clean directory. Install Playwright browsers or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE`
to an installed Chrome. Omit `--all-browsers` to run the Chrome checks alone.
Run from the repository root with other benchmarks stopped.

```sh
bun install --frozen-lockfile
work=$(mktemp -d)
mkdir "$work/source"
git archive b97320f5e2c8c6b0ba360f3c8b5daa2ba2eae3cd | tar -x -C "$work/source"
(cd "$work/source" && bun install --frozen-lockfile --ignore-scripts && \
  cd packages/ghostty-vt-js && bun run build && bun pm pack --destination "$work")
tar -xzf "$work/gkoreli-ghostty-vt-js-1.17.0.tgz" -C "$work"
bun scripts/bench-canvas-suite.mjs "$work/package" "$work/paired" --all-browsers
bun scripts/check-canvas-paired.mjs "$work/paired" "$work/package"
```

On current main, `bun scripts/check-canvas-paired.mjs docs/benchmarks/canvas` recomputes these development results
without Chrome or a registry request. Add `--json` for distributions and paired differences.
The [verifier](../../scripts/check-canvas-paired.mjs) checks package and workload digests,
sample coverage, operation counts and outputs. Machine times never gate a build.
