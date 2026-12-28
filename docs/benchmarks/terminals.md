# Terminal benchmarks · December 27, 2026

[Interactive charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27) · [Detailed results](terminals/results.md) · [How to reproduce](terminals/README.md#reproduce) · [Raw samples](terminals/2026-12-27/) · [Study design](../adr/049-end-to-end-terminal-comparisons.md)

**[VT.js 1.19.0 with wterm 0.6.2](1.19.0.md)** covers sessions, agent
reads, memory, CPU and downloads. The tables below
and the interactive charts retain their December 27 package versions.

We tested the stable npm releases on **December 27, 2026**. We checked which
renderer each package actually used and tested optional renderers separately.

| Terminal | Default used | Other path tested |
| --- | --- | --- |
| Ghostty VT.js 1.18.0 | `auto` selected WebGL2 | Canvas 2D via `/canvas` |
| xterm.js 6.0.0 | DOM | WebGL2 via `@xterm/addon-webgl` 0.19.0 |
| ghostty-web 0.4.0 | Canvas 2D | — |
| [wterm 0.6.1](https://github.com/vercel-labs/wterm) | DOM | WebGL2 via `renderer: "webgl"` |

**VT.js had the lowest median time to a confirmed program reply for all
12 large-command cases**, covering four workloads in each of Chrome,
Firefox and WebKit. For short messages and fresh opens the order often
reversed. With six other panes streaming, VT.js had the slowest captured
median. It also required the largest initial browser download.

The tables compare defaults on one Apple M5. Time and memory cells give
the **median / 95th percentile** unless labeled otherwise. Lower is better.
Each timed browser comparison used 16 blocks across two balanced cycles.
[Paired results](terminals/results.md#variation-by-block)
show how often a difference held up across blocks and how much the same
binary varied. The [manifest](terminals/2026-12-27/manifest.json) fixes
package integrity, inputs and browser files.

## Browser sessions

### When did the output reach a captured image?

A trusted browser key goes through the terminal's keyboard handler, a local
WebSocket and a raw pseudoterminal (PTY). A program responds. The controller
measures from the key command through receipt of the **first Chrome 159
image containing the answer**. This includes image encoding and delivery.
It cannot establish when a physical screen lit up.

| Captured output, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| One-byte echo | 9.25 / 19.64 | 20.52 / 29.26 | 33.98 / 41.27 | 8.85 / 13.67 |
| Fresh page | 56.88 / 62.92 | 50.36 / 63.86 | 52.57 / 58.24 | 47.48 / 63.29 |
| Quiet status response | 9.18 / 24.44 | 9.81 / 18.47 | 34.27 / 42.29 | 10.08 / 22.39 |
| Same pane streaming | 30.95 / 37.41 | 33.08 / 40.97 | 34.76 / 42.29 | 32.39 / 39.05 |
| Six streaming neighbors | 42.47 / 52.89 | 33.72 / 39.64 | 35.28 / 42.60 | 33.80 / 39.88 |
| Plain log | 32.17 / 42.10 | 43.60 / 55.51 | 49.79 / 57.68 | 55.45 / 64.94 |
| Styled log | 45.39 / 55.68 | 56.46 / 79.50 | 62.76 / 72.65 | 62.70 / 80.45 |
| CJK text | 33.12 / 43.31 | 43.62 / 64.52 | 48.12 / 56.37 | 62.76 / 78.21 |
| Synchronized updates | 25.73 / 42.05 | 30.84 / 38.97 | 34.96 / 42.93 | 29.78 / 42.77 |

- Opening starts at navigation on a fresh page. The browser and PTY are ready.
  Assets are uncompressed over loopback. There are 16 opens per setup, so
  p95 is the slowest open.
- The one-byte test returns a space. Its background was set before timing.
  The other typing cases return a prompt and status line. Each has 256 measured
  keys. Background output targets 60 updates per second.
- Each command workload has 128 keys. A command prints 16,384 plain, styled
  or CJK text lines, or sends 512 synchronized updates. The CJK fixture uses
  Chinese and Japanese text. The terminal can combine intermediate draws.

wterm had the lowest one-byte median. VT.js had the lowest median for the
quiet status response, but its p95 was 24.44 ms, compared with 18.47 ms for
xterm.js. [The timing breakdown](terminals/results.md#a-one-byte-echo-and-a-status-response)
shows why those two key tests should be read separately.

With six neighbors, all four defaults reached
256/256 captures and VT.js took 42.47 ms at the median, compared with
33.72 ms for xterm.js. In the [mixed-renderer control](terminals/results.md#a-foreground-terminal-with-six-streaming-neighbors),
switching just the foreground to Canvas reduced the captured median from
44.60 to 33.12 ms. The render event barely moved. Enabling an alpha channel
[did not consistently close the gap](terminals/results.md#webgl2-contexts-and-opaque-output).

The [seven-pane WebGL2 investigation](webgl2-panes/README.md) used the
**1.19.0 release candidate** with wterm 0.6.1. It tests the default surface and an opt-in
OffscreenCanvas on the same engine, traces input delivery and measures
visible progress in each neighbor.

With six streaming neighbors its captured medians were **32.85 ms** for
default WebGL2 and **19.00 ms** for OffscreenCanvas, alongside **33.06 ms**
for xterm.js WebGL2 and **34.92 ms** for wterm WebGL2.

[Explore the separate charts](https://gkoreli.github.io/ghostty-vt-js/webgl2-panes/).
The release tables on this page use the stable npm packages throughout.

For plain output the VT.js median covers **102 of 128** markers, versus
128 of 128 for xterm.js, ghostty-web and wterm. For synchronized updates
the VT.js count is 110 of 128. The times below put those gaps back into
the calculation. [We separately checked the screen](terminals/results.md#a-second-look-at-the-same-output)
before issuing another command.

[Coverage and scheduled deadlines](terminals/results.md#captured-updates) include
every scheduled response. A stream of 120 statuses a second can be combined
into fewer images. Only observed output has a latency. [WebGL2 and Canvas](terminals/results.md#renderer-options)
have separate tables for comparing renderer choices.

### How long until half the responses appeared?

For each response, start its clock at launch. Find the time by which 50%
or 95% of **all issued inputs** had a matching image. A dash means too
few were captured to reach that share. These thresholds count missing
images against coverage. The observed latency table above excludes them.

| Time to cover 50% / 95%, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| One-byte echo | 9.25 / 19.64 | 20.51 / 29.26 | 33.87 / 41.27 | 8.85 / 13.67 |
| Fresh page | 56.64 / 62.92 | 50.12 / 63.86 | 51.72 / 58.24 | 45.76 / 63.29 |
| Quiet status response | 9.18 / 24.44 | 9.80 / 18.47 | 34.15 / 42.29 | 10.07 / 22.39 |
| Same pane streaming | 30.91 / 37.41 | 33.27 / 43.50 | 34.76 / 42.29 | 32.37 / 39.05 |
| Six streaming neighbors | 42.42 / 52.89 | 33.70 / 39.64 | 35.25 / 42.60 | 33.78 / 39.88 |
| Plain log | 33.81 / — | 43.54 / 55.51 | 49.77 / 57.68 | 55.38 / 64.94 |
| Styled log | 45.46 / 59.00 | 56.45 / 79.50 | 63.65 / — | 62.69 / 80.45 |
| CJK text | 33.13 / 44.08 | 43.43 / 64.52 | 48.79 / — | 62.62 / 78.21 |
| Synchronized updates | 26.92 / — | 30.76 / 38.97 | 34.95 / 42.93 | 29.78 / 42.77 |
| 30 updates/s | 12.30 / 17.54 | 13.18 / 18.95 | 18.11 / 21.27 | 13.61 / 19.80 |
| 120 updates/s | 22.60 / — | 21.27 / — | 23.25 / — | 23.55 / — |

### When could the program continue?

In this pass the same PTY program requests the cursor position after each
response. The timer stops when the controller receives confirmation that the
program read the **correct transaction-specific reply**. Frame capture is off.

| Chrome program reply, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Fresh page | 37.01 / 41.66 | 28.91 / 33.69 | 30.21 / 34.26 | 30.89 / 32.54 |
| Quiet status response | 2.23 / 2.89 | 2.08 / 2.89 | 10.75 / 18.37 | 1.99 / 2.68 |
| Same pane streaming | 7.44 / 14.32 | 10.76 / 17.21 | 13.44 / 17.71 | 9.35 / 16.32 |
| Six streaming neighbors | 12.30 / 18.46 | 11.52 / 19.03 | 13.76 / 17.26 | 11.76 / 18.96 |
| Plain log | 17.54 / 21.18 | 29.43 / 38.44 | 36.72 / 43.67 | 47.31 / 49.66 |
| Styled log | 32.90 / 35.81 | 43.40 / 48.07 | 50.20 / 59.01 | 51.01 / 59.06 |
| CJK text | 17.79 / 25.35 | 28.80 / 37.00 | 32.24 / 40.31 | 44.21 / 52.53 |
| Synchronized updates | 11.73 / 16.28 | 15.20 / 20.46 | 23.05 / 33.68 | 21.12 / 22.75 |

Across the four large command workloads, VT.js took **23–40% less time
than xterm.js**, 34–52% less than ghostty-web and 36–63% less than wterm
at the median. It also took 17–39% less time than xterm.js with the WebGL
addon. wterm had the lowest quiet-key median. xterm.js opened fastest.

In the six-neighbor test, xterm.js had a lower pooled median than VT.js.
Pairing the same key positions within each block gave VT.js a 0.41 ms
advantage. The identical VT.js repeat also changed the order. That case
does not give a reliable winner.

See [Firefox and WebKit](terminals/results.md#program-replies) for the same
round trip with those browsers. This setup excludes a remote network, shell
startup and the time an application might spend computing an answer.

### How often was the program reply earlier?

We matched commands by position within each workload and block. The table
counts how often the median paired difference favored VT.js. Each browser
ran **16 blocks with four workloads each**. The 192 comparisons per peer
share those 48 browser blocks.

| Compared with | Chrome | Firefox | WebKit | All workload and block pairs |
| --- | ---: | ---: | ---: | ---: |
| xterm.js | 61/64 | 64/64 | 64/64 | 189/192 |
| ghostty-web | 64/64 | 64/64 | 64/64 | 192/192 |
| wterm | 64/64 | 64/64 | 64/64 | 192/192 |
| xterm.js WebGL | 62/64 | 64/64 | 64/64 | 190/192 |
| wterm WebGL | 64/64 | 64/64 | 64/64 | 192/192 |

For small responses the order can reverse. For example, in Firefox the
quiet-key median was 2.63 ms for ghostty-web and 3.14 ms for VT.js.
See the [paired differences and identical-build control](terminals/results.md#variation-by-block)
before interpreting small gaps.

### Why the size of the gain changes

For a plain log, direct Chrome writes reached a cursor reply in **3.41 ms
for VT.js and 10.28 ms for xterm.js** at the median. Add a key, a program,
a real PTY, 16 KiB packets and confirmation back at the program. The
medians become **17.54 and 29.43 ms**. The absolute difference grew, while
the relative advantage shrank.

The same transactions show where time went. In the VT.js run, the mean
time from key command through the last output send was 17.19 ms. Another
0.56 ms elapsed on average before the acknowledgement. For xterm.js those
means were 15.03 and 14.62 ms. Parsing can overlap the transfer. Most of
the VT.js interval had elapsed before the bridge sent the last packet.

A Canvas optimization changes the work that draws a row. The default VT.js
path uses WebGL2 here. Both renderers share the queue, parser, row reader,
reply delivery and frame scheduling. Their drawing code differs. In either
case the browser still has to reach a rendering opportunity. A fast reply
can let a program continue before its output is drawn. The cost of producing
an agent's UTF-8 snapshot belongs to another path entirely.

[Time by stage](terminals/results.md#timing-breakdown) shows which part of one
transaction consumed the time. [The scheduling probe](terminals/results.md#when-does-a-write-answer)
checks whether user input and the query's position change when replies arrive.

## Browser API

An application can also have the entire burst ready in memory. Here it
calls `write(chunk)` 33 times on an 80×20 terminal, without completion
callbacks. The first write starts the timer. The correct cursor response
to the browser application ends it. No keystroke, socket, PTY or image
capture participates. Each cell covers 128 bursts.

| Chrome, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 3.41 / 5.51 | 10.28 / 14.05 | 11.03 / 11.67 | 15.76 / 16.81 |
| Styled log | 13.76 / 16.06 | 16.94 / 22.81 | 19.72 / 20.24 | 19.27 / 19.86 |
| CJK text | 6.10 / 9.45 | 8.07 / 9.14 | 9.34 / 10.35 | 11.46 / 12.16 |
| Synchronized updates | 5.58 / 8.03 | 6.54 / 10.75 | 7.21 / 8.13 | 7.10 / 8.03 |

VT.js had the lowest median in **11 of the 12** workload and browser
combinations with default renderers and retained history. For synchronized
updates in WebKit, xterm.js took 5.08 ms and VT.js took 5.57 ms. The identical
VT.js repeat took 4.78 ms. The ordering changed, so we leave the difference
unresolved.
On the [Chrome alternate screen](terminals/results.md#chrome-alternate-screen),
all four retained zero history and VT.js had the lowest median for all four
workloads. These are reply times. [Time inside the caller](terminals/results.md#returning-control-to-the-caller)
answers a different question.

## Headless writes

The public headless APIs receive 128 messages, 7.80–7.92 MiB total, on a
100×24 alternate screen. Timing ends after the last write completes.
Every trial must reproduce the expected text, cursor and designated styles
and leave no history. Each cell covers 24 fresh Node.js 24.22.2 processes.

| Wall time, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 8.237 / 9.678 | 54.991 / 59.729 | 85.307 / 86.786 | 105.769 / 110.115 |
| Styled log | 18.044 / 18.441 | 51.907 / 55.930 | 90.804 / 97.673 | 85.225 / 92.360 |
| CJK text | 22.434 / 23.667 | 63.233 / 65.720 | 90.559 / 92.109 | 107.453 / 113.035 |
| Full-screen redraws | 7.393 / 8.134 | 47.775 / 50.562 | 80.793 / 82.186 | 94.417 / 100.840 |

On Node.js, xterm.js took 2.82–6.68 times the VT.js median wall time
across these four workloads. VT.js had the lowest time in all 192 comparisons
by workload, runtime and block, including Bun. The [block counts and ratios](terminals/results.md#consistency-across-processes)
compare VT.js with the fastest other result in each block.

See [one message, sustained throughput and Bun 1.5.0](terminals/results.md#headless-throughput).
The xterm.js result includes its asynchronous completion callback on the final
write. The other three headless APIs write synchronously. These measurements
cover the API an application waits for.

## Agent reads

An agent changes the screen, waits for completion and obtains owned UTF-8 text.
The first three return the viewport. The last returns retained lines as well.
The test checks the exact bytes. VT.js uses `formatBytes`. The other adapters
serialize public lines or cells. Each Node.js process contributes its median
of 32 measured tasks. The table summarizes 24 such medians.

| Write through UTF-8, µs | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| One changed cell | 9.03 / 11.56 | 1,333.00 / 1,340.06 | 33.33 / 35.85 | 59.94 / 63.92 |
| Full redraw | 10.89 / 14.58 | 1,345.57 / 1,353.85 | 51.44 / 55.10 | 80.43 / 88.13 |
| Styled redraw | 13.16 / 13.96 | 1,355.11 / 1,364.83 | 69.48 / 75.10 | 122.33 / 132.12 |
| Append and read history | 36.34 / 37.96 | 1,461.92 / 1,473.38 | 568.04 / 617.00 | 742.76 / 772.98 |

VT.js had the lowest process median in all 192 comparisons across both runtimes.
The difference with xterm.js here includes waiting for asynchronous processing
on each update. The size of that difference cannot be attributed to parsing alone.

A caller that needs cell positions, attributes or a wait for a shell command
has a different task. [Agent reads on Bun](terminals/results.md#agent-reads-on-bun)
use the same inputs and output requirements.

## Memory and CPU

### Populated headless terminals

Each fresh process opens twelve terminals with 384 distinct lines each.
Divide the change in resident set size (RSS) by twelve. Both readings follow
forced garbage collection. Each cell covers 24 processes. The measurement
includes lazy allocation, the runtime and reuse of resident pages.

| RSS, MiB/pane | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Node.js | 1.86 / 1.93 | 1.93 / 1.98 | 3.31 / 3.38 | 3.44 / 3.45 |
| Bun | 1.78 / 1.99 | 1.59 / 1.66 | 1.49 / 1.53 | 2.91 / 2.97 |

### Six streaming neighbors in Chrome

One foreground terminal and six neighbors stay mounted. The bridge schedules
120 updates per neighbor over two seconds after warmup. Main-thread task time
is a percentage of elapsed time. The gap is the per-page median interval
between animation callbacks. Heap and backing storage come from the V8 isolate
after collection. These counters omit some native and GPU allocations.

| Browser, seven terminals | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Main thread busy, % | 13.11 / 14.52 | 20.26 / 22.23 | 18.77 / 19.15 | 18.10 / 21.05 |
| Callback gap, ms | 16.67 / 16.67 | 16.67 / 16.67 | 16.67 / 16.67 | 16.67 / 16.67 |
| JS heap, MiB | 3.36 / 3.37 | 3.81 / 3.81 | 1.89 / 1.89 | 2.46 / 2.50 |
| V8 backing storage, MiB | 0.84 / 0.84 | 1.55 / 1.55 | 1.17 / 1.17 | 1.19 / 1.19 |

VT.js spent less main-thread time than the three other defaults. With
[WebGL2 enabled](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27#resources/tasks/webgl/median),
xterm.js used 11.52% and wterm used 10.78%, both below VT.js at 13.11%.
The median animation callback interval was the same. That does not tell
us how many distinct frames reached a display.

VT.js had the smallest median RSS increase on Node. On Bun, ghostty-web
and xterm.js were lower. The [per-block counts](terminals/results.md#consistency-across-processes)
show how often those differences held.

## Downloads

Complete minified browser assets in **bytes**, including required styles and
engine code. Each file was compressed separately with Bun 1.5.0, gzip level 9
and Brotli quality 11. Every file counted here was served to the browser.
The WebGL2 option in wterm uses the same bundle as its DOM renderer.

| Browser entry | Raw | gzip | Brotli |
| --- | ---: | ---: | ---: |
| VT.js | 1,137,385 | 384,346 | 312,301 |
| xterm.js | 347,267 | 87,582 | 75,031 |
| ghostty-web | 635,927 | 180,281 | 148,964 |
| wterm | 238,771 | 79,215 | 69,494 |
| VT.js Canvas | 1,095,348 | 371,670 | 301,929 |
| xterm.js WebGL | 472,577 | 122,414 | 90,875 |

VT.js had the largest initial download. Its separate WebAssembly file can be
cached across pages. ghostty-web and wterm embed their engines in JavaScript.
The [download chart](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27#downloads)
breaks down each asset. A small JavaScript entry alone understates the cost
of loading the terminal.

## Output checks

**Screen contents.** All 12,768 intermediate text checks matched after two
animation ticks in a separate replay. The check also covered bold text, color
variety and the actual loaded WebAssembly. VT.js exposes a visible buffer
snapshot from the rendered frame. At write completion that snapshot was
still behind in this replay. Use `onRender` to read the drawn rows.
[Checkpoints by browser](terminals/results.md#which-screen-can-the-caller-read)

**Synchronized output.** We inspected screenshots while updates were held
and again after release. This is one sequence per setup.

| Update probe | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Chrome | held and released | held and released | changed during hold | held and released |
| Firefox | held and released | held and released | changed during hold | held and released |
| WebKit | held and released | held and released | changed during hold | held and released |

The stable ghostty-web build showed the new marker during the hold.
Finishing the same byte sequence therefore does not establish equivalent
presentation. [Optional renderer observations](terminals/results.md#synchronized-output)
include a delayed WebGL2 update.

**Reusing a factory.** After one transcript, the test frees the terminal
where supported, creates another through the same factory and checks a new
transcript ending with a shorter prompt. The counts cover 24 probes per
runtime.

| Reused factory | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Exact outputs | 48/48 | 48/48 | 0/48 | 48/48 |

In the ghostty-web probe, the second transcript contained 28,933 bytes
instead of 28,895. The first difference came at the expected end. Cursor
and history depth matched. The timed tasks used clean instances and all
passed the byte checks. See the [adapters and lifecycle control](terminals/README.md#headless-measurements)
for each library's construction and disposal rules.

This study covers the measured inputs and configurations. Other devices,
browser versions, fonts, feature requirements and real network delays can
change the ordering. [Reproduce the comparison](terminals/README.md#reproduce)
or inspect the [release investigations](1.18.0.md) for implementation-specific
experiments.
