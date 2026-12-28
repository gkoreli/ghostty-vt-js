# Terminal benchmark details

[Main results](../terminals.md) · [Interactive charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27) · [Method and reproduction](README.md) · [Raw records](2026-12-27/)

December 27, 2026 on one Apple M5. VT.js 1.18.0, xterm.js 6.0.0,
ghostty-web 0.4.0 and wterm 0.6.1 use the package defaults unless a renderer
is named. The optional xterm.js WebGL2 path includes `@xterm/addon-webgl` 0.19.0.
Each latency cell gives the **median / 95th percentile** unless the heading
specifies a different statistic. A lower time means a faster response.

[Program replies](#program-replies) · [Captured updates](#captured-updates) · [Timing breakdown](#timing-breakdown) · [Renderer options](#renderer-options) · [Direct browser writes](#direct-browser-writes) · [Scheduling](#when-does-a-write-answer) · [Variation](#variation-by-block) · [Headless](#headless-throughput)

## Program replies

A trusted key travels through the terminal, WebSocket and raw pseudoterminal
(PTY). The controller stops the timer when the program confirms it read the
right cursor report. Opening starts at navigation instead. Compare libraries
within the same browser. Different browser automation protocols can affect
the timing. The [main report](../terminals.md#browser-sessions) includes Chrome.

### Firefox 162

| Firefox program reply, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Fresh page | 100.92 / 146.56 | 87.58 / 136.36 | 83.83 / 114.78 | 83.82 / 115.70 |
| Quiet status response | 3.14 / 3.96 | 2.92 / 3.89 | 2.63 / 3.35 | 2.86 / 3.56 |
| Same pane streaming | 2.42 / 3.54 | 2.03 / 4.58 | 1.39 / 5.64 | 2.00 / 4.57 |
| Six streaming neighbors | 1.99 / 5.01 | 1.62 / 4.89 | 0.97 / 5.59 | 1.19 / 2.76 |
| Plain log | 18.71 / 21.70 | 48.95 / 57.95 | 47.33 / 53.27 | 53.44 / 59.79 |
| Styled log | 38.25 / 41.24 | 56.65 / 64.53 | 58.71 / 67.64 | 60.47 / 68.27 |
| CJK text | 21.52 / 32.24 | 44.06 / 48.50 | 43.18 / 47.91 | 49.29 / 58.62 |
| Synchronized updates | 13.42 / 19.03 | 27.21 / 29.63 | 33.45 / 37.88 | 24.37 / 26.36 |

### WebKit 27.2

| WebKit program reply, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Fresh page | 143.45 / 157.63 | 138.76 / 148.56 | 135.18 / 161.26 | 136.68 / 164.44 |
| Quiet status response | 3.58 / 4.68 | 2.94 / 3.86 | 2.45 / 3.14 | 3.14 / 3.98 |
| Same pane streaming | 2.01 / 3.51 | 1.65 / 5.28 | 1.67 / 5.79 | 2.00 / 5.64 |
| Six streaming neighbors | 1.80 / 5.42 | 1.24 / 4.48 | 1.30 / 4.81 | 1.60 / 5.61 |
| Plain log | 18.99 / 24.58 | 25.85 / 33.79 | 29.94 / 31.89 | 49.53 / 55.15 |
| Styled log | 31.75 / 35.67 | 43.45 / 49.08 | 56.75 / 68.92 | 52.38 / 60.19 |
| CJK text | 18.52 / 27.35 | 26.34 / 37.92 | 26.05 / 28.71 | 39.70 / 49.95 |
| Synchronized updates | 11.14 / 16.42 | 13.01 / 19.70 | 23.82 / 26.02 | 21.28 / 24.33 |

## Captured updates

[Chrome latency](../terminals.md#browser-sessions) includes only frames the
controller received. Keep the counts below with those times. The one-byte
echo counts a cell when it first appears, even if multiple cells arrived in
one frame. Each other update needs its own visible marker.

| Captured / offered | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| One-byte echo | 256/256 | 256/256 | 256/256 | 256/256 |
| Fresh page | 16/16 | 16/16 | 16/16 | 16/16 |
| Quiet status response | 256/256 | 256/256 | 256/256 | 256/256 |
| Same pane streaming | 256/256 | 248/256 | 256/256 | 256/256 |
| Six streaming neighbors | 256/256 | 256/256 | 256/256 | 256/256 |
| Plain log | 102/128 | 128/128 | 128/128 | 128/128 |
| Styled log | 125/128 | 128/128 | 115/128 | 128/128 |
| CJK text | 126/128 | 128/128 | 120/128 | 128/128 |
| Synchronized updates | 110/128 | 128/128 | 128/128 | 128/128 |
| 30 updates/s | 474/480 | 470/480 | 466/480 | 479/480 |
| 120 updates/s | 973/1920 | 972/1920 | 972/1920 | 968/1920 |

### Two frame intervals at 60 Hz

Each percentage uses **all scheduled updates**. An update counts only if
the capture reached the controller within 33.33 ms of its scheduled time.
The clock includes any delay issuing the input. This fixed budget is a
comparison aid. It has no special status as a threshold of perception.

| Within 33.33 ms of schedule | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| One-byte echo | 99.6% | 96.5% | 34.8% | 100.0% |
| Fresh page | 0.0% | 0.0% | 0.0% | 0.0% |
| Quiet status response | 99.6% | 100.0% | 30.9% | 99.6% |
| Same pane streaming | 60.5% | 45.7% | 37.5% | 52.3% |
| Six streaming neighbors | 17.6% | 43.0% | 32.8% | 43.4% |
| Plain log | 34.4% | 7.8% | 0.8% | 0.0% |
| Styled log | 0.8% | 0.0% | 0.0% | 0.0% |
| CJK text | 39.8% | 4.7% | 1.6% | 0.0% |
| Synchronized updates | 65.6% | 52.3% | 25.8% | 69.5% |
| 30 updates/s | 98.8% | 97.9% | 97.1% | 99.8% |
| 120 updates/s | 50.7% | 50.6% | 50.6% | 50.4% |

### Offered and delivered load

The target was 60 updates per second during both background workloads.
For each page, divide the number of intervals by the time between the
first and last browser message callbacks. The ranges cover all 16 pages
for each setup. The checks also require traffic during the actual key
sequence. Launch delay is the median / p95 for measured keyboard commands
relative to their scheduled times. Socket buffering is the largest queue
observed at the bridge after a send, before the separate CPU test.

| Run | Launch delay, ms | Same pane, Hz | Neighbors, Hz | Peak socket buffer, KiB |
| --- | ---: | ---: | ---: | ---: |
| Chrome reply · VT.js | 2.19 / 4.08 | 59.9–60.0 | 59.9–60.0 | 134.1 |
| Chrome reply · xterm.js | 2.23 / 3.65 | 59.9–60.0 | 59.9–60.0 | 544.6 |
| Chrome reply · ghostty-web | 2.25 / 3.47 | 59.9–60.0 | 59.9–60.0 | 582.2 |
| Chrome reply · wterm | 2.23 / 3.65 | 59.9–60.0 | 59.8–60.0 | 710.2 |
| Firefox reply · VT.js | 2.17 / 3.95 | 59.9–60.0 | 59.9–60.0 | 0.0 |
| Firefox reply · xterm.js | 2.25 / 3.62 | 59.8–60.0 | 59.9–60.0 | 0.0 |
| Firefox reply · ghostty-web | 2.21 / 3.66 | 59.9–60.0 | 59.9–60.0 | 0.0 |
| Firefox reply · wterm | 2.23 / 3.59 | 59.9–60.0 | 59.9–60.0 | 0.0 |
| WebKit reply · VT.js | 2.10 / 4.42 | 59.9–60.0 | 59.9–60.0 | 0.0 |
| WebKit reply · xterm.js | 2.19 / 4.19 | 59.8–60.0 | 59.8–60.0 | 0.0 |
| WebKit reply · ghostty-web | 2.19 / 3.93 | 59.9–60.0 | 59.9–59.9 | 0.0 |
| WebKit reply · wterm | 2.22 / 3.74 | 59.9–60.0 | 59.8–59.9 | 0.0 |
| Chrome capture · VT.js | 2.09 / 4.34 | 59.9–60.0 | 59.9–59.9 | 144.5 |
| Chrome capture · xterm.js | 2.08 / 3.59 | 59.9–60.0 | 59.9–60.0 | 680.7 |
| Chrome capture · ghostty-web | 2.08 / 3.60 | 59.9–60.0 | 59.9–59.9 | 638.3 |
| Chrome capture · wterm | 2.08 / 3.65 | 59.9–60.0 | 59.9–60.0 | 710.2 |

### Did the load cover the whole typing test?

Each cell counts matching blocks for **same-pane traffic · six neighbors**.
A block needs both sends and browser delivery spanning the keys, with
traffic strictly inside the interval. If any block misses this test, we
withhold that setup's entire affected workload. The raw answers, timings
and failed overlap indicators stay available.

| Terminal | Chrome | Firefox | WebKit |
| --- | ---: | ---: | ---: |
| VT.js | 16/16 · 16/16 | 16/16 · 16/16 | 16/16 · 16/16 |
| xterm.js | 16/16 · 16/16 | 16/16 · 16/16 | 16/16 · 16/16 |
| ghostty-web | 16/16 · 16/16 | 16/16 · 16/16 | 16/16 · 16/16 |
| wterm | 16/16 · 16/16 | 16/16 · 16/16 | 16/16 · 16/16 |
| VT.js Canvas | 16/16 · 16/16 | 16/16 · 16/16 | 16/16 · 16/16 |
| xterm.js WebGL | 16/16 · 16/16 | 16/16 · 16/16 | 16/16 · 16/16 |
| wterm WebGL | 16/16 · 16/16 | 0/16 · 0/16 | 16/16 · 16/16 |

All four defaults passed in every block. With the optional wterm WebGL
renderer in Firefox, the browser failed to keep all keys inside the traffic
window for both streaming conditions in all 16 blocks. The program received
its replies. We report the overlap failures and withhold the latency comparison
for those two cases. The charts also offer “Scheduled reply” to include time
lost before each key command could be issued.

### A second look at the same output

The screencast can miss an update. In a [separate control](README.md#does-the-screen-agree)
we start a screenshot request 125 ms after issuing each command. We count
how often the correct marker had already arrived, then how often it
appeared in the requested image. The last column covers only markers absent
at the time of the request. A dash means there were none to recheck.
Each setup had 256 command trials with a fixed square outside the terminal
and 256 with that square moving.

| Setup | Screencast before request | Correct in screenshot | Missing earlier, correct later |
| --- | ---: | ---: | ---: |
| VT.js · fixed | 253/256 | 256/256 | 3/3 |
| VT.js · moving | 252/256 | 256/256 | 4/4 |
| xterm.js · fixed | 256/256 | 256/256 | — |
| xterm.js · moving | 256/256 | 256/256 | — |
| ghostty-web · fixed | 256/256 | 256/256 | — |
| ghostty-web · moving | 254/256 | 256/256 | 2/2 |
| wterm · fixed | 256/256 | 256/256 | — |
| wterm · moving | 255/256 | 256/256 | 1/1 |
| VT.js Canvas · fixed | 256/256 | 256/256 | — |
| VT.js Canvas · moving | 250/256 | 256/256 | 6/6 |
| xterm.js WebGL · fixed | 248/256 | 256/256 | 8/8 |
| xterm.js WebGL · moving | 246/256 | 256/256 | 10/10 |
| wterm WebGL · fixed | 254/256 | 256/256 | 2/2 |
| wterm WebGL · moving | 247/256 | 256/256 | 9/9 |

Every requested image showed the expected marker, including the 53 cases
where the screencast had not produced a match before the request. Those
4,096 checks include the identical-build control. The bridge had sent
each response before the request. The moving square increased the median
number of screencast frames per page from 143.5 to 489, but did not eliminate
omissions.

This population is separate. Repeated screenshot requests can change
capture behavior and can trigger a redraw. The control establishes correct
output at the later inspection in these trials. It cannot recover a missed
latency or prove when the original command became visible.

## Timing breakdown

### A one-byte echo and a status response

These medians come from the same controller clock. Input received and
response sent are measured from the key command. After send covers the
remaining interval until capture. The two tests both use a quiet pane
and matching key schedules, but the key, response and visual check differ.

| Quiet key, ms | Seen | Input received | Response sent | After send | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| VT.js · one byte | 256 | 1.26 | 1.52 | 7.64 | 9.25 |
| VT.js · status | 256 | 1.22 | 1.53 | 7.46 | 9.18 |
| xterm.js · one byte | 256 | 1.25 | 1.43 | 19.13 | 20.52 |
| xterm.js · status | 256 | 1.19 | 1.49 | 8.20 | 9.81 |
| ghostty-web · one byte | 256 | 1.09 | 1.34 | 32.70 | 33.98 |
| ghostty-web · status | 256 | 1.06 | 1.38 | 32.90 | 34.27 |
| wterm · one byte | 256 | 1.20 | 1.46 | 7.32 | 8.85 |
| wterm · status | 256 | 1.20 | 1.52 | 8.33 | 10.08 |

For xterm.js the bridge sent the two responses after similar intervals.
The median time from that send to capture was 19.13 ms for the space and
8.20 ms for the status. The observations locate the difference downstream
of the bridge. They do not distinguish browser scheduling, terminal work,
compositing and the capture mechanism.

### Chrome program round trip

Both tables use the program pass. The first timer stops after the bridge
queues the last output packet. The second starts at that point and ends at
the acknowledgement. A browser can parse some output before the last send.
Each cell is a separate distribution. Adding its quantiles will generally
give the wrong total.

| Last output sent, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Fresh page | 35.34 / 40.01 | 27.40 / 32.16 | 28.15 / 32.14 | 29.87 / 31.52 |
| Quiet status response | 1.53 / 1.96 | 1.49 / 2.02 | 1.39 / 1.94 | 1.44 / 2.07 |
| Same pane streaming | 1.17 / 1.72 | 1.14 / 2.48 | 0.97 / 3.57 | 1.13 / 2.48 |
| Six streaming neighbors | 1.15 / 2.66 | 1.05 / 2.76 | 0.64 / 2.87 | 1.06 / 2.59 |
| Plain log | 16.93 / 20.35 | 14.35 / 23.06 | 13.02 / 15.82 | 13.70 / 15.80 |
| Styled log | 22.67 / 28.90 | 21.15 / 25.70 | 19.82 / 22.14 | 21.20 / 23.24 |
| CJK text | 15.50 / 20.85 | 13.72 / 16.93 | 12.60 / 15.47 | 12.55 / 14.71 |
| Synchronized updates | 7.48 / 11.66 | 7.01 / 8.17 | 6.20 / 8.07 | 6.66 / 7.90 |

| Remaining time to ACK, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Fresh page | 1.60 / 1.71 | 1.58 / 1.99 | 2.08 / 2.51 | 0.98 / 1.13 |
| Quiet status response | 0.66 / 1.06 | 0.55 / 0.90 | 9.13 / 16.71 | 0.53 / 0.80 |
| Same pane streaming | 6.10 / 13.23 | 9.57 / 15.91 | 12.22 / 15.35 | 8.18 / 15.18 |
| Six streaming neighbors | 11.34 / 16.31 | 10.38 / 16.80 | 12.94 / 16.06 | 10.80 / 16.73 |
| Plain log | 0.39 / 1.77 | 14.97 / 24.95 | 22.95 / 31.35 | 33.78 / 35.29 |
| Styled log | 10.07 / 13.41 | 21.95 / 27.70 | 30.44 / 40.07 | 28.94 / 39.64 |
| CJK text | 1.76 / 9.06 | 14.60 / 24.30 | 19.29 / 28.64 | 33.14 / 39.66 |
| Synchronized updates | 4.05 / 5.65 | 8.18 / 12.95 | 17.01 / 27.08 | 14.54 / 15.37 |

### How the time adds up

These are arithmetic means on one controller clock. The first interval
ends when the bridge receives the key. The second includes the PTY, the
program and forwarding its bytes. The last interval ends at the named
endpoint. It includes any remaining queue and transport time. The measured
intervals are consecutive even when the work on multiple processes overlaps.
The means add up to the total before rounding.

#### Through a confirmed program reply

| Mean time, ms | Results | Input | PTY through last send | After last send | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Quiet status response · VT.js | 256 | 1.24 | 0.34 | 0.68 | 2.26 |
| Quiet status response · xterm.js | 256 | 1.21 | 0.30 | 0.58 | 2.10 |
| Quiet status response · ghostty-web | 256 | 1.14 | 0.31 | 9.11 | 10.56 |
| Quiet status response · wterm | 256 | 1.19 | 0.32 | 0.53 | 2.03 |
| Same pane streaming · VT.js | 256 | 1.00 | 0.25 | 6.16 | 7.40 |
| Same pane streaming · xterm.js | 256 | 1.02 | 0.24 | 8.63 | 9.90 |
| Same pane streaming · ghostty-web | 256 | 1.08 | 0.23 | 11.05 | 12.36 |
| Same pane streaming · wterm | 256 | 1.01 | 0.24 | 7.75 | 9.00 |
| Six streaming neighbors · VT.js | 256 | 1.06 | 0.23 | 10.14 | 11.43 |
| Six streaming neighbors · xterm.js | 256 | 1.05 | 0.20 | 9.87 | 11.12 |
| Six streaming neighbors · ghostty-web | 256 | 0.80 | 0.14 | 11.34 | 12.28 |
| Six streaming neighbors · wterm | 256 | 1.01 | 0.22 | 9.93 | 11.16 |
| Plain log · VT.js | 128 | 1.37 | 15.82 | 0.56 | 17.75 |
| Plain log · xterm.js | 128 | 1.30 | 13.73 | 14.62 | 29.66 |
| Plain log · ghostty-web | 128 | 1.28 | 11.98 | 23.31 | 36.57 |
| Plain log · wterm | 128 | 1.19 | 12.57 | 31.80 | 45.55 |
| Styled log · VT.js | 128 | 1.56 | 21.64 | 9.28 | 32.48 |
| Styled log · xterm.js | 128 | 1.25 | 20.22 | 19.79 | 41.26 |
| Styled log · ghostty-web | 128 | 0.98 | 18.50 | 30.27 | 49.75 |
| Styled log · wterm | 128 | 1.07 | 19.95 | 30.24 | 51.26 |
| CJK text · VT.js | 128 | 1.31 | 14.49 | 2.44 | 18.24 |
| CJK text · xterm.js | 128 | 1.26 | 12.64 | 13.55 | 27.45 |
| CJK text · ghostty-web | 128 | 1.15 | 11.41 | 19.01 | 31.56 |
| CJK text · wterm | 128 | 1.07 | 11.49 | 31.03 | 43.58 |
| Synchronized updates · VT.js | 128 | 1.34 | 6.38 | 3.92 | 11.64 |
| Synchronized updates · xterm.js | 128 | 1.26 | 5.70 | 8.26 | 15.21 |
| Synchronized updates · ghostty-web | 128 | 1.36 | 4.91 | 17.84 | 24.11 |
| Synchronized updates · wterm | 128 | 1.21 | 5.26 | 13.80 | 20.27 |

#### Through a captured terminal marker

| Mean time, ms | Results | Input | PTY through last send | After last send | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Quiet status response · VT.js | 256 | 1.24 | 0.30 | 9.29 | 10.83 |
| Quiet status response · xterm.js | 256 | 1.26 | 0.32 | 9.17 | 10.76 |
| Quiet status response · ghostty-web | 256 | 1.11 | 0.32 | 32.87 | 34.30 |
| Quiet status response · wterm | 256 | 1.32 | 0.32 | 9.57 | 11.21 |
| Same pane streaming · VT.js | 256 | 0.85 | 0.22 | 29.06 | 30.14 |
| Same pane streaming · xterm.js | 248 | 0.84 | 0.22 | 31.99 | 33.05 |
| Same pane streaming · ghostty-web | 256 | 0.72 | 0.19 | 33.34 | 34.25 |
| Same pane streaming · wterm | 256 | 0.79 | 0.21 | 30.62 | 31.62 |
| Six streaming neighbors · VT.js | 256 | 0.71 | 0.21 | 41.20 | 42.12 |
| Six streaming neighbors · xterm.js | 256 | 0.68 | 0.19 | 32.12 | 32.99 |
| Six streaming neighbors · ghostty-web | 256 | 0.66 | 0.14 | 34.29 | 35.10 |
| Six streaming neighbors · wterm | 256 | 0.68 | 0.19 | 32.25 | 33.12 |
| Plain log · VT.js | 102 | 1.38 | 16.44 | 16.10 | 33.92 |
| Plain log · xterm.js | 128 | 1.21 | 14.14 | 28.00 | 43.35 |
| Plain log · ghostty-web | 128 | 1.25 | 12.13 | 36.58 | 49.97 |
| Plain log · wterm | 128 | 1.48 | 12.51 | 42.24 | 56.23 |
| Styled log · VT.js | 125 | 1.29 | 22.92 | 21.14 | 45.36 |
| Styled log · xterm.js | 128 | 1.24 | 20.55 | 37.53 | 59.32 |
| Styled log · ghostty-web | 115 | 1.01 | 18.26 | 44.32 | 63.59 |
| Styled log · wterm | 128 | 1.01 | 20.07 | 43.99 | 65.08 |
| CJK text · VT.js | 126 | 1.36 | 15.11 | 16.41 | 32.88 |
| CJK text · xterm.js | 128 | 1.31 | 13.05 | 32.55 | 46.92 |
| CJK text · ghostty-web | 120 | 1.20 | 11.69 | 34.78 | 47.67 |
| CJK text · wterm | 128 | 1.11 | 11.38 | 48.64 | 61.12 |
| Synchronized updates · VT.js | 110 | 1.35 | 6.55 | 18.28 | 26.19 |
| Synchronized updates · xterm.js | 128 | 1.33 | 5.79 | 23.33 | 30.44 |
| Synchronized updates · ghostty-web | 128 | 1.24 | 4.95 | 28.88 | 35.07 |
| Synchronized updates · wterm | 128 | 1.29 | 5.37 | 23.20 | 29.87 |

The two runs differ. In particular the image run uses a screencast and
omits the cursor query. Their difference cannot isolate graphics time.

## Renderer options

The following Chrome tests ran in the same blocks as the package defaults.
VT.js selected WebGL2 automatically. xterm.js loaded its WebGL addon.
wterm requested its WebGL renderer. For Canvas, VT.js imported `/canvas` and
ghostty-web used its default. The underlying terminal and feature set still
differ across libraries. [The update probe](#synchronized-output) is
particularly relevant to the redraw workload.

### WebGL2

[Captured output](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27#session/bursts/capture/webgl/median)

| Workload, ms | VT.js | xterm.js WebGL | wterm WebGL |
| --- | ---: | ---: | ---: |
| One-byte echo | 9.25 / 19.64 | 21.01 / 30.83 | 11.61 / 20.30 |
| Fresh page | 56.88 / 62.92 | 69.41 / 78.55 | 53.18 / 61.68 |
| Quiet status response | 9.18 / 24.44 | 8.89 / 14.22 | 12.34 / 26.59 |
| Same pane streaming | 30.95 / 37.41 | 29.90 / 37.58 | 33.56 / 40.87 |
| Six streaming neighbors | 42.47 / 52.89 | 33.65 / 40.33 | 33.86 / 41.28 |
| Plain log | 32.17 / 42.10 | 43.75 / 53.85 | 52.24 / 65.90 |
| Styled log | 45.39 / 55.68 | 50.47 / 61.82 | 58.75 / 67.24 |
| CJK text | 33.12 / 43.31 | 36.84 / 54.96 | 42.50 / 55.66 |
| Synchronized updates | 25.73 / 42.05 | 29.74 / 43.45 | 29.79 / 40.90 |

| Captured / offered | VT.js | xterm.js WebGL | wterm WebGL |
| --- | ---: | ---: | ---: |
| One-byte echo | 256/256 | 256/256 | 256/256 |
| Fresh page | 16/16 | 16/16 | 16/16 |
| Quiet status response | 256/256 | 256/256 | 256/256 |
| Same pane streaming | 256/256 | 256/256 | 256/256 |
| Six streaming neighbors | 256/256 | 256/256 | 256/256 |
| Plain log | 102/128 | 118/128 | 128/128 |
| Styled log | 125/128 | 123/128 | 128/128 |
| CJK text | 126/128 | 123/128 | 128/128 |
| Synchronized updates | 110/128 | 128/128 | 120/128 |
| 30 updates/s | 474/480 | 476/480 | 477/480 |
| 120 updates/s | 973/1920 | 972/1920 | 966/1920 |

[Program reply](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27#session/bursts/program/chromium/webgl/median)

| Workload, ms | VT.js | xterm.js WebGL | wterm WebGL |
| --- | ---: | ---: | ---: |
| Fresh page | 37.01 / 41.66 | 45.93 / 51.92 | 30.11 / 32.76 |
| Quiet status response | 2.23 / 2.89 | 2.06 / 3.09 | 2.09 / 2.77 |
| Same pane streaming | 7.44 / 14.32 | 7.62 / 14.43 | 9.55 / 15.86 |
| Six streaming neighbors | 12.30 / 18.46 | 10.68 / 17.17 | 11.58 / 17.94 |
| Plain log | 17.54 / 21.18 | 28.67 / 38.30 | 43.55 / 48.08 |
| Styled log | 32.90 / 35.81 | 39.84 / 42.82 | 45.39 / 55.19 |
| CJK text | 17.79 / 25.35 | 24.17 / 34.92 | 32.29 / 38.20 |
| Synchronized updates | 11.73 / 16.28 | 15.09 / 20.37 | 21.01 / 24.34 |

### Canvas 2D

[Captured output](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27#session/bursts/capture/canvas/median)

| Workload, ms | VT.js Canvas | ghostty-web |
| --- | ---: | ---: |
| One-byte echo | 9.19 / 22.63 | 33.98 / 41.27 |
| Fresh page | 49.10 / 60.23 | 52.57 / 58.24 |
| Quiet status response | 9.59 / 21.95 | 34.27 / 42.29 |
| Same pane streaming | 33.11 / 43.34 | 34.76 / 42.29 |
| Six streaming neighbors | 34.26 / 41.04 | 35.28 / 42.60 |
| Plain log | 35.63 / 45.50 | 49.79 / 57.68 |
| Styled log | 48.06 / 55.92 | 62.76 / 72.65 |
| CJK text | 34.83 / 46.58 | 48.12 / 56.37 |
| Synchronized updates | 27.28 / 35.70 | 34.96 / 42.93 |

| Captured / offered | VT.js Canvas | ghostty-web |
| --- | ---: | ---: |
| One-byte echo | 256/256 | 256/256 |
| Fresh page | 16/16 | 16/16 |
| Quiet status response | 256/256 | 256/256 |
| Same pane streaming | 256/256 | 256/256 |
| Six streaming neighbors | 256/256 | 256/256 |
| Plain log | 102/128 | 128/128 |
| Styled log | 122/128 | 115/128 |
| CJK text | 116/128 | 120/128 |
| Synchronized updates | 119/128 | 128/128 |
| 30 updates/s | 419/480 | 466/480 |
| 120 updates/s | 939/1920 | 972/1920 |

[Program reply](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27#session/bursts/program/chromium/canvas/median)

| Workload, ms | VT.js Canvas | ghostty-web |
| --- | ---: | ---: |
| Fresh page | 31.28 / 36.20 | 30.21 / 34.26 |
| Quiet status response | 2.20 / 3.02 | 10.75 / 18.37 |
| Same pane streaming | 8.45 / 15.13 | 13.44 / 17.71 |
| Six streaming neighbors | 12.87 / 18.94 | 13.76 / 17.26 |
| Plain log | 17.92 / 22.13 | 36.72 / 43.67 |
| Styled log | 34.19 / 36.89 | 50.20 / 59.01 |
| CJK text | 18.32 / 24.82 | 32.24 / 40.31 |
| Synchronized updates | 12.17 / 15.53 | 23.05 / 33.68 |

### A foreground terminal with six streaming neighbors

This diagnostic uses the same VT.js root package and varies the renderer in
the foreground and the six neighbors independently. Each time in milliseconds
is a median. Parentheses count observed results over issued keys. The first
three intervals use the browser clock. They begin at keydown or arrival of
the matching WebSocket message. The final interval uses the controller clock
from key command to receipt of a matching image. Intervals across the two
clocks cannot be subtracted.

| Foreground + neighbors | Screencast | Key to arrival | Arrival to render event | Key to render event | Key command to image |
| --- | ---: | ---: | ---: | ---: | ---: |
| WebGL2 + WebGL2 | Off | 11.05 | 15.14 (256/256) | 26.29 (256/256) | — |
| WebGL2 + WebGL2 | On | 10.04 | 15.63 (256/256) | 25.53 (256/256) | 44.61 (256/256) |
| WebGL2 + Canvas | Off | 11.38 | 14.55 (256/256) | 26.13 (256/256) | — |
| WebGL2 + Canvas | On | 10.93 | 14.86 (256/256) | 25.92 (256/256) | 34.20 (256/256) |
| Canvas + WebGL2 | Off | 11.79 | 15.21 (256/256) | 27.23 (256/256) | — |
| Canvas + WebGL2 | On | 9.32 | 15.71 (256/256) | 25.19 (256/256) | 33.12 (256/256) |
| Canvas + Canvas | Off | 11.85 | 14.28 (256/256) | 26.18 (256/256) | — |
| Canvas + Canvas | On | 10.65 | 14.81 (256/256) | 25.42 (256/256) | 33.78 (256/256) |

With all seven terminals on WebGL2, the median captured response took
44.60 ms. Switching just the foreground to Canvas brought it to 33.12 ms.
Switching just the six neighbors to Canvas brought it to 34.20 ms. Among
the four captured layouts the median from keydown to the render event
stayed between 25.19 and 25.91 ms. That event alone would have missed
the difference. This observation does not identify a specific GPU cost.

The additional listener checks the actual status text on each render event.
These runs are separate from the main comparisons without that listener.
[Design and data](README.md#which-pane-changes-the-delay)

### WebGL2 contexts and opaque output

The foreground stays on WebGL2. Each row has six streaming neighbors.
The second and third columns refer to the WebGL2 context's alpha channel.
Every tested terminal draws opaque output during the measured keys.
The first five rows change how many neighbors use WebGL2. The last three
change which contexts include an alpha channel.

| WebGL2 neighbors | Foreground alpha | Neighbor alpha | Key to render event, ms | Key command to image, ms |
| --- | ---: | ---: | ---: | ---: |
| 0/6 | No | — | 25.58 (256/256) | 33.79 (256/256) |
| 2/6 | No | No | 25.81 (256/256) | 40.25 (256/256) |
| 4/6 | No | No | 26.11 (256/256) | 43.79 (256/256) |
| 5/6 | No | No | 25.16 (256/256) | 44.37 (256/256) |
| 6/6 | No | No | 25.96 (256/256) | 43.96 (256/256) |
| 6/6 | Yes | No | 25.84 (256/256) | 45.57 (256/256) |
| 6/6 | No | Yes | 25.49 (256/256) | 44.24 (256/256) |
| 6/6 | Yes | Yes | 25.69 (256/256) | 42.08 (256/256) |

At each block's final checkpoint the four WebGL2-only arrangements
produced identical decoded pixels. With an alpha channel in all seven
contexts the median captured response was 42.08 ms, compared with 43.96 ms
without one. Comparing the two page medians within each block split 8–8.
The measurements give no consistent advantage to enabling alpha here.

A WebGL2 foreground with all six neighbors on Canvas measured 33.79 ms,
close to the 34.20 ms in the first diagnostic. With two or more WebGL2
neighbors the captured median was over 40 ms in this experiment. The
medians to the render event stayed within a millisecond of one another.
The test cannot establish a universal limit on the number of GPU contexts.

## Direct browser writes

The first call starts the clock. The final reply to `CSI 6 n` stops it.
No key, PTY, completion callback or image capture participates. Each bar
uses 128 measured bursts with eight targeted arrival phases in each of
16 blocks. See also [Chrome with retained history](../terminals.md#browser-api).

### Firefox with retained history

| Firefox, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 2.59 / 5.68 | 18.10 / 19.24 | 10.58 / 11.28 | 18.68 / 21.14 |
| Styled log | 10.67 / 13.32 | 28.57 / 30.60 | 22.90 / 23.44 | 25.80 / 28.12 |
| CJK text | 3.69 / 4.66 | 14.30 / 15.32 | 8.18 / 8.58 | 12.93 / 13.68 |
| Synchronized updates | 3.74 / 5.20 | 8.48 / 9.00 | 5.54 / 5.90 | 6.74 / 7.28 |

### WebKit with retained history

| WebKit, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 3.35 / 4.90 | 8.76 / 10.54 | 10.50 / 11.06 | 19.08 / 20.16 |
| Styled log | 12.34 / 13.74 | 14.21 / 15.34 | 31.49 / 32.10 | 21.98 / 22.68 |
| CJK text | 6.43 / 9.20 | 6.94 / 8.86 | 8.97 / 9.78 | 12.52 / 13.24 |
| Synchronized updates | 5.57 / 7.06 | 5.08 / 7.30 | 9.29 / 9.98 | 7.46 / 8.26 |

### Chrome alternate screen

| Chrome alternate, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 3.49 / 5.61 | 10.33 / 13.70 | 11.14 / 11.91 | 15.75 / 17.15 |
| Styled log | 14.59 / 15.95 | 16.80 / 34.15 | 20.48 / 22.02 | 19.01 / 19.86 |
| CJK text | 5.85 / 9.03 | 8.02 / 9.13 | 9.62 / 10.54 | 11.65 / 12.42 |
| Synchronized updates | 4.99 / 7.88 | 7.08 / 10.68 | 7.23 / 8.21 | 7.27 / 8.05 |

The alternate screen had no retained history. We also verified the primary
buffer was still empty after leaving it. This changes both buffer selection
and history policy.

### Returning control to the caller

The times below stop when all 33 public writes have returned. Immediate
writers can already have produced a reply. Queued writers can still have
most of the work ahead of them. The values here are milliseconds. The
[interactive view](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27#api/chromium/returned)
uses microseconds to show the smaller numbers.

| Chrome, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 0.180 / 0.355 | 0.020 / 0.045 | 11.030 / 11.675 | 15.760 / 16.810 |
| Styled log | 0.120 / 0.215 | 0.015 / 0.040 | 19.723 / 20.245 | 19.273 / 19.865 |
| CJK text | 0.163 / 0.320 | 0.015 / 0.035 | 9.343 / 10.350 | 11.463 / 12.155 |
| Synchronized updates | 0.130 / 0.245 | 0.020 / 0.065 | 7.208 / 8.125 | 7.110 / 8.030 |

| Firefox, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 0.160 / 0.280 | 0.020 / 0.060 | 10.580 / 11.280 | 18.680 / 21.160 |
| Styled log | 0.100 / 0.160 | 0.020 / 0.060 | 22.910 / 23.440 | 25.800 / 28.120 |
| CJK text | 0.080 / 0.140 | 0.020 / 0.060 | 8.180 / 8.580 | 12.930 / 13.680 |
| Synchronized updates | 0.100 / 0.180 | 0.020 / 0.060 | 5.540 / 5.900 | 6.740 / 7.280 |

| WebKit, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 0.180 / 0.340 | 0.020 / 0.060 | 10.500 / 11.060 | 19.090 / 20.160 |
| Styled log | 0.100 / 0.180 | 0.020 / 0.040 | 31.500 / 32.100 | 21.980 / 22.680 |
| CJK text | 0.120 / 0.220 | 0.020 / 0.060 | 8.970 / 9.780 | 12.520 / 13.240 |
| Synchronized updates | 0.120 / 0.200 | 0.020 / 0.060 | 9.290 / 9.980 | 7.460 / 8.260 |

| Chrome alternate, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 0.198 / 0.425 | 0.015 / 0.035 | 11.140 / 11.910 | 15.755 / 17.155 |
| Styled log | 0.125 / 0.200 | 0.015 / 0.035 | 20.480 / 22.020 | 19.013 / 19.855 |
| CJK text | 0.175 / 0.355 | 0.015 / 0.040 | 9.625 / 10.535 | 11.645 / 12.420 |
| Synchronized updates | 0.130 / 0.280 | 0.025 / 0.050 | 7.230 / 8.215 | 7.275 / 8.050 |

## When does a write answer?

Each fraction counts the correct replies already forwarded by the time
the final call to `write` returned. The [untimed scheduling control](README.md#does-a-recent-key-change-the-reply)
crosses the presence of a preceding trusted key with one write or two.
The split puts the four-byte query in the second call. All four conditions
send the same bytes.

| Browser and terminal | Idle | After key | Idle, split | After key, split |
| --- | ---: | ---: | ---: | ---: |
| Chrome · VT.js | 0/8 | 0/8 | 0/8 | 0/8 |
| Chrome · xterm.js | 0/8 | 8/8 | 0/8 | 0/8 |
| Chrome · ghostty-web | 8/8 | 8/8 | 8/8 | 8/8 |
| Chrome · wterm | 8/8 | 8/8 | 8/8 | 8/8 |
| Chrome · VT.js Canvas | 0/8 | 0/8 | 0/8 | 0/8 |
| Chrome · xterm.js WebGL | 0/8 | 8/8 | 0/8 | 0/8 |
| Chrome · wterm WebGL | 8/8 | 8/8 | 8/8 | 8/8 |
| Firefox · VT.js | 0/8 | 0/8 | 0/8 | 0/8 |
| Firefox · xterm.js | 0/8 | 8/8 | 0/8 | 0/8 |
| Firefox · ghostty-web | 8/8 | 8/8 | 8/8 | 8/8 |
| Firefox · wterm | 8/8 | 8/8 | 8/8 | 8/8 |
| Firefox · VT.js Canvas | 0/8 | 0/8 | 0/8 | 0/8 |
| Firefox · xterm.js WebGL | 0/8 | 8/8 | 0/8 | 0/8 |
| Firefox · wterm WebGL | 8/8 | 8/8 | 8/8 | 8/8 |
| WebKit · VT.js | 0/8 | 0/8 | 0/8 | 0/8 |
| WebKit · xterm.js | 0/8 | 8/8 | 0/8 | 0/8 |
| WebKit · ghostty-web | 8/8 | 8/8 | 8/8 | 8/8 |
| WebKit · wterm | 8/8 | 8/8 | 8/8 | 8/8 |
| WebKit · VT.js Canvas | 0/8 | 0/8 | 0/8 | 0/8 |
| WebKit · xterm.js WebGL | 0/8 | 8/8 | 0/8 | 0/8 |
| WebKit · wterm WebGL | 8/8 | 8/8 | 8/8 | 8/8 |

The result repeated on all three browsers. Both xterm.js renderers
forwarded the reply before return only when the query shared the first
write after a key. That matches [the empty-queue fast path](https://github.com/xtermjs/xterm.js/blob/6.0.0/src/common/input/WriteBuffer.ts#L103-L126).
VT.js queued every write. Stable ghostty-web and wterm answered before
return in all four conditions. These are observations about ordering.
A synchronous writer can still make the caller wait for substantial work.

### Which screen can the caller read?

In [another replay](README.md#does-the-screen-agree) we examined every
chunk and each synchronized update separately. Here a result is current
when all 20 text rows match the expected frame at the write callback,
or on return for wterm. All 608 checkpoints in each of the 21 setups
matched after two animation ticks. This result concerns the public
buffer. Checking the browser image needs a separate observation.

| Current at parse completion | Chrome | Firefox | WebKit |
| --- | ---: | ---: | ---: |
| VT.js | 0/608 | 0/608 | 0/608 |
| xterm.js | 608/608 | 608/608 | 608/608 |
| ghostty-web | 608/608 | 608/608 | 608/608 |
| wterm | 608/608 | 608/608 | 608/608 |
| VT.js Canvas | 0/608 | 0/608 | 0/608 |
| xterm.js WebGL | 608/608 | 608/608 | 608/608 |
| wterm WebGL | 608/608 | 608/608 | 608/608 |

### Synchronized output

The [default renderers](../terminals.md#output-checks) and the three
additional renderers received the same hold, release and later write.
This probe records a single sequence for each setup.

| Update probe | VT.js Canvas | xterm.js WebGL | wterm WebGL |
| --- | ---: | ---: | ---: |
| Chrome | held and released | held and released | seen after next write |
| Firefox | held and released | held and released | held and released |
| WebKit | held and released | held and released | held and released |

In Chrome with wterm's WebGL option, the logical screen contained the
new marker while the screenshot still showed the old one on release and
after an additional 250 ms. We first saw the new marker after writing to
a different row. Firefox and WebKit showed the release in this probe.
It gives a reproducible sequence to investigate, without estimating a
failure rate.

## Variation by block

For each position with both results, subtract the peer's time from VT.js
time. Take the median of those differences in each block, then the median
of those block medians. **Negative means VT.js took less time.** The
parentheses count blocks whose median difference was strictly negative
over blocks with at least one matching pair. The right column repeats
the identical VT.js binary in a different position to estimate variation.
It does not enter any product's latency distribution.

A difference can reverse when the same binary runs again. Treat small
differences on that scale as unresolved. The [charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27)
include the range of block differences and the number of matched pairs.
These are descriptive comparisons on this host.

### Captured output in Chrome

| VT.js minus peer, ms | xterm.js | ghostty-web | wterm | Same build |
| --- | ---: | ---: | ---: | ---: |
| One-byte echo | -10.28 (16/16) | -23.04 (16/16) | 0.24 (3/16) | -0.30 (11/16) |
| Fresh page | 4.76 (2/16) | 4.58 (6/16) | 7.54 (6/16) | -0.47 (8/16) |
| Quiet status response | -0.69 (14/16) | -23.75 (16/16) | -0.63 (16/16) | -0.17 (12/16) |
| Same pane streaming | -1.59 (14/16) | -1.93 (15/16) | -1.85 (14/16) | -0.29 (9/16) |
| Six streaming neighbors | 13.54 (1/16) | 11.60 (4/16) | 13.37 (4/16) | -0.65 (12/16) |
| Plain log | -12.89 (14/16) | -16.90 (16/16) | -23.14 (16/16) | 0.35 (7/16) |
| Styled log | -16.70 (16/16) | -17.56 (16/16) | -19.55 (16/16) | -0.22 (9/16) |
| CJK text | -14.49 (16/16) | -17.56 (16/16) | -32.70 (16/16) | -0.55 (10/16) |
| Synchronized updates | -2.54 (14/16) | -8.48 (15/16) | -4.10 (16/16) | -0.65 (10/16) |

### Program replies in Chrome

| VT.js minus peer, ms | xterm.js | ghostty-web | wterm | Same build |
| --- | ---: | ---: | ---: | ---: |
| Fresh page | 6.96 (0/16) | 6.53 (0/16) | 6.01 (0/16) | 0.52 (7/16) |
| Quiet status response | 0.16 (3/16) | -8.08 (16/16) | 0.24 (2/16) | -0.03 (9/16) |
| Same pane streaming | -1.69 (16/16) | -2.40 (16/16) | -1.15 (15/16) | 0.08 (8/16) |
| Six streaming neighbors | -0.41 (11/16) | -0.47 (12/16) | -0.36 (12/16) | 0.14 (5/16) |
| Plain log | -12.01 (16/16) | -19.12 (16/16) | -29.34 (16/16) | -0.08 (9/16) |
| Styled log | -10.50 (15/16) | -16.97 (16/16) | -17.76 (16/16) | -0.07 (8/16) |
| CJK text | -10.48 (14/16) | -13.99 (16/16) | -26.59 (16/16) | 0.14 (8/16) |
| Synchronized updates | -3.42 (16/16) | -10.93 (16/16) | -9.14 (16/16) | -0.06 (8/16) |

### Program replies in Firefox

| VT.js minus peer, ms | xterm.js | ghostty-web | wterm | Same build |
| --- | ---: | ---: | ---: | ---: |
| Fresh page | 11.81 (2/16) | 15.37 (2/16) | 18.19 (2/16) | 0.96 (7/16) |
| Quiet status response | 0.15 (1/16) | 0.56 (2/16) | 0.26 (1/16) | -0.03 (9/16) |
| Same pane streaming | 0.30 (3/16) | 0.87 (1/16) | 0.39 (2/16) | 0.02 (8/16) |
| Six streaming neighbors | 0.31 (2/16) | 0.79 (0/16) | 0.77 (0/16) | -0.03 (9/16) |
| Plain log | -29.83 (16/16) | -27.80 (16/16) | -34.62 (16/16) | 0.09 (7/16) |
| Styled log | -18.76 (16/16) | -20.46 (16/16) | -22.19 (16/16) | -0.33 (10/16) |
| CJK text | -23.16 (16/16) | -22.66 (16/16) | -27.58 (16/16) | 0.03 (8/16) |
| Synchronized updates | -13.72 (16/16) | -19.62 (16/16) | -10.49 (16/16) | 0.07 (7/16) |

### Program replies in WebKit

| VT.js minus peer, ms | xterm.js | ghostty-web | wterm | Same build |
| --- | ---: | ---: | ---: | ---: |
| Fresh page | 2.87 (4/16) | 6.51 (3/16) | 5.62 (3/16) | -0.74 (10/16) |
| Quiet status response | 0.57 (0/16) | 1.17 (0/16) | 0.44 (2/16) | -0.08 (9/16) |
| Same pane streaming | 0.17 (2/16) | 0.15 (5/16) | -0.04 (9/16) | -0.06 (11/16) |
| Six streaming neighbors | 0.47 (0/16) | 0.41 (0/16) | 0.12 (3/16) | -0.02 (9/16) |
| Plain log | -7.17 (16/16) | -10.59 (16/16) | -30.16 (16/16) | 0.07 (6/16) |
| Styled log | -11.62 (16/16) | -25.46 (16/16) | -20.89 (16/16) | -0.09 (10/16) |
| CJK text | -8.42 (16/16) | -8.17 (16/16) | -20.08 (16/16) | 0.03 (8/16) |
| Synchronized updates | -1.90 (16/16) | -12.48 (16/16) | -10.11 (16/16) | 0.17 (7/16) |

### Direct replies in Chrome

| VT.js minus peer, ms | xterm.js | ghostty-web | wterm | Same build |
| --- | ---: | ---: | ---: | ---: |
| Plain log | -6.50 (16/16) | -7.31 (16/16) | -12.13 (16/16) | 0.29 (6/16) |
| Styled log | -2.63 (13/16) | -5.75 (16/16) | -5.62 (16/16) | 0.02 (8/16) |
| CJK text | -2.12 (14/16) | -3.27 (16/16) | -5.16 (16/16) | 0.42 (5/16) |
| Synchronized updates | -1.50 (12/16) | -1.05 (15/16) | -1.05 (15/16) | -0.27 (9/16) |

### Direct replies in Firefox

| VT.js minus peer, ms | xterm.js | ghostty-web | wterm | Same build |
| --- | ---: | ---: | ---: | ---: |
| Plain log | -15.07 (16/16) | -8.01 (16/16) | -15.36 (16/16) | 0.17 (6/16) |
| Styled log | -18.34 (16/16) | -12.21 (16/16) | -15.14 (16/16) | -0.17 (10/16) |
| CJK text | -10.53 (16/16) | -4.43 (16/16) | -9.29 (16/16) | 0.01 (8/16) |
| Synchronized updates | -4.50 (16/16) | -1.56 (16/16) | -2.84 (16/16) | 0.25 (4/16) |

### Direct replies in WebKit

| VT.js minus peer, ms | xterm.js | ghostty-web | wterm | Same build |
| --- | ---: | ---: | ---: | ---: |
| Plain log | -5.28 (16/16) | -6.45 (16/16) | -15.57 (16/16) | -0.19 (10/16) |
| Styled log | -2.03 (16/16) | -19.21 (16/16) | -9.60 (16/16) | -0.13 (9/16) |
| CJK text | -0.48 (13/16) | -2.58 (16/16) | -6.26 (16/16) | -0.03 (8/16) |
| Synchronized updates | 0.64 (3/16) | -3.94 (16/16) | -1.74 (16/16) | 0.18 (7/16) |

### Direct replies on the Chrome alternate screen

| VT.js minus peer, ms | xterm.js | ghostty-web | wterm | Same build |
| --- | ---: | ---: | ---: | ---: |
| Plain log | -6.93 (16/16) | -7.36 (16/16) | -12.22 (16/16) | 0.35 (7/16) |
| Styled log | -2.08 (16/16) | -6.11 (16/16) | -4.60 (16/16) | 0.01 (8/16) |
| CJK text | -1.79 (15/16) | -3.62 (16/16) | -5.36 (16/16) | 0.19 (6/16) |
| Synchronized updates | -1.55 (16/16) | -2.13 (16/16) | -1.99 (15/16) | -0.56 (9/16) |

## Headless throughput

The one-message control sends the first 62–64 KiB of the long input,
with the same terminal preparation. The sustained test sends 128 messages,
7.80–7.92 MiB. Each trial uses an empty alternate screen. The check
covers the visible text, cursor, retained history and designated styles.
Throughput divides the number of input bytes by the complete write time.
It is the **median of individual rates in MiB/s**. Higher is better.
Wall times give the median / p95 in milliseconds across 24 processes.

### Consistency across processes

In each block we compare VT.js with the fastest **other** library in that
block, which can change between runs. “Lower” counts blocks with strictly
less time for VT.js. For each timing, divide the best other time by the
VT.js time. Values over 1 favor VT.js. The table shows the smallest ratio
and median ratio across all 24 blocks. The first four rows use sustained
writes. Agent rows use each process's median. For memory the count compares
RSS increases, which can be zero or negative, so we omit ratios.

| Task | Node.js lower | Node.js minimum / median | Bun lower | Bun minimum / median |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 24/24 | 5.19× / 6.53× | 24/24 | 4.81× / 6.92× |
| Styled log | 24/24 | 2.75× / 2.86× | 24/24 | 2.64× / 2.84× |
| CJK text | 24/24 | 2.71× / 2.80× | 24/24 | 2.72× / 3.15× |
| Full-screen redraws | 24/24 | 5.11× / 6.51× | 24/24 | 4.31× / 7.76× |
| One changed cell | 24/24 | 2.85× / 3.68× | 24/24 | 5.01× / 5.54× |
| Full redraw | 24/24 | 3.52× / 4.74× | 24/24 | 5.88× / 6.47× |
| Styled redraw | 24/24 | 4.56× / 5.25× | 24/24 | 6.18× / 6.67× |
| Append and read history | 24/24 | 14.39× / 15.92× | 24/24 | 9.86× / 10.74× |
| RSS increase | 21/24 | — | 0/24 | — |

### Node.js 24.22.2

The main report includes [sustained wall times](../terminals.md#headless-writes)
and [agent reads](../terminals.md#agent-reads).

#### One message on Node.js

| Wall time, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 0.071 / 0.139 | 1.695 / 2.955 | 0.674 / 0.712 | 0.862 / 1.190 |
| Styled log | 0.160 / 0.288 | 1.785 / 2.684 | 0.715 / 1.688 | 0.679 / 0.733 |
| CJK text | 0.261 / 0.466 | 1.810 / 3.375 | 0.716 / 0.740 | 0.902 / 1.390 |
| Full-screen redraws | 0.064 / 0.122 | 1.660 / 1.800 | 0.651 / 0.665 | 0.709 / 0.793 |

| Throughput, MiB/s | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 866.22 | 36.48 | 91.77 | 71.71 |
| Styled log | 380.89 | 34.23 | 85.21 | 89.76 |
| CJK text | 241.65 | 33.76 | 85.41 | 67.73 |
| Full-screen redraws | 951.10 | 36.76 | 93.70 | 86.00 |

#### Sustained throughput on Node.js

| Throughput, MiB/s | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 961.04 | 144.16 | 92.79 | 74.84 |
| Styled log | 432.21 | 150.25 | 85.88 | 91.51 |
| CJK text | 348.71 | 123.72 | 86.38 | 72.80 |
| Full-screen redraws | 1,059.37 | 163.46 | 96.66 | 82.71 |

### Bun 1.5.0

#### One message on Bun

| Wall time, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 0.062 / 0.138 | 1.718 / 2.447 | 1.222 / 1.269 | 1.098 / 1.249 |
| Styled log | 0.171 / 0.222 | 1.939 / 2.300 | 1.824 / 2.029 | 0.869 / 0.919 |
| CJK text | 0.232 / 0.378 | 1.851 / 2.511 | 1.488 / 1.576 | 1.179 / 1.382 |
| Full-screen redraws | 0.059 / 0.098 | 1.650 / 1.698 | 1.183 / 1.265 | 0.973 / 1.051 |

| Throughput, MiB/s | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 989.81 | 35.99 | 50.62 | 56.36 |
| Styled log | 358.28 | 32.08 | 33.40 | 70.11 |
| CJK text | 273.22 | 33.05 | 41.07 | 51.82 |
| Full-screen redraws | 1,027.18 | 36.97 | 51.57 | 62.73 |

#### Sustained output on Bun

| Wall time, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 7.261 / 8.685 | 50.557 / 59.386 | 71.598 / 72.071 | 121.569 / 140.948 |
| Styled log | 16.482 / 17.731 | 48.149 / 59.771 | 90.750 / 92.361 | 108.124 / 114.884 |
| CJK text | 20.843 / 23.516 | 65.622 / 74.300 | 71.530 / 72.517 | 141.643 / 146.490 |
| Full-screen redraws | 6.477 / 7.984 | 49.383 / 51.035 | 68.888 / 69.377 | 110.305 / 125.848 |

| Throughput, MiB/s | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 1,090.21 | 158.77 | 110.56 | 65.12 |
| Styled log | 473.17 | 161.98 | 85.93 | 72.13 |
| CJK text | 375.32 | 119.21 | 109.36 | 55.23 |
| Full-screen redraws | 1,207.99 | 158.14 | 113.36 | 70.80 |

#### Agent reads on Bun

The metric includes a write, its completion and obtaining the updated
UTF-8 text. Each process contributes the median of 32 measured operations.

| Write through UTF-8, µs | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| One changed cell | 7.94 / 8.54 | 1,309.69 / 1,313.96 | 44.54 / 45.85 | 44.02 / 45.98 |
| Full redraw | 8.57 / 9.02 | 1,326.75 / 1,331.13 | 55.64 / 57.15 | 71.53 / 74.79 |
| Styled redraw | 10.32 / 11.02 | 1,331.43 / 1,338.58 | 68.65 / 70.21 | 81.41 / 86.06 |
| Append and read history | 27.68 / 29.60 | 1,424.95 / 1,436.29 | 301.32 / 309.29 | 297.38 / 302.77 |
