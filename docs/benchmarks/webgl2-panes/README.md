# How seven active terminals share a browser frame

[Explore the measurements](https://gkoreli.github.io/ghostty-vt-js/webgl2-panes/) · [Full results](results.md) · [Recordings](data/) · [Build identity](build.json) · [WebGL2 design](../../adr/050-webgl2-streaming-panes.md) · [OffscreenCanvas](../../adr/051-offscreen-webgl2.md)

The [1.19.0 results with wterm 0.6.2](../1.19.0.md) use a separate
set of sessions. This study measured the **VT.js release candidate at
[fe40d6e](https://github.com/gkoreli/ghostty-vt-js/commit/fe40d6e86d35f759746d33fc126827a166984546)**.
We compare the default WebGL2 setup and an opt-in OffscreenCanvas setup from
the same package root. Both use the same JavaScript and engine. We check each
of the seven terminals for the requested surface and a live WebGL2 context.
The package manifest still carries the last release number.
The checksums identify the actual JavaScript, declarations
and signed WebAssembly used here. The [stable comparison](../terminals.md) and
[interactive charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27)
cover packages installed from npm.

This run used xterm.js 6.0.0 with WebGL addon 0.19.0, wterm 0.6.1 and
ghostty-web 0.4.0. We verified their [npm versions and file integrity](data/manifest.json)
on December 28, 2026. Chrome 159, Firefox 162 and WebKit 27.2 ran on the
same Apple M5. The main workload sent 60 updates per second to each of
the six visible neighbors. The stable ghostty-web package uses a different
engine from the [same-engine experiment](../1.18.0.md#canvas).

[Program replies](#when-could-the-program-continue) · [CPU](#what-did-the-lower-latency-cost) · [Which panes to transfer](#when-to-use-offscreencanvas) · [Graphics and memory](#what-did-the-renderers-send-to-webgl2) · [Protocol](#what-the-main-run-measures) · [Reproduce](#reproduce)

## Summary with wterm 0.6.1

The table shows medians for latency, CPU and layout counts. Image counts
give captured and issued responses. Vertex bytes are the mean for one
update of all six neighbors at device pixel ratio 1.

| Six streaming neighbors | VT.js default | VT.js offscreen | xterm.js WebGL2 | wterm WebGL2 | ghostty-web |
| --- | ---: | ---: | ---: | ---: | ---: |
| Key to image, ms | 32.85 (320/320) | 19.00 (320/320) | 33.06 (320/320) | 34.92 (320/320) | 35.72 (320/320) |
| Images by 33.33 ms | 156/320 | 320/320 | 149/320 | 111/320 | 98/320 |
| Key to confirmed reply, ms | 10.90 | 1.99 | 10.89 | 11.35 | 13.85 |
| Renderer main-thread CPU | 10.16% | 13.73% | 12.70% | 12.32% | 19.36% |
| Layouts in two seconds | 0 | 0 | 120 | 120 | 0 |
| Vertex bytes per update | 23,280 | 23,280 | 77,640 | 144,000 | — |

## When did the answer appear?

**Chrome captured the response in 19.00 ms at the median with VT.js
OffscreenCanvas** while the six neighbors streamed. The xterm.js WebGL2
addon took 33.06 ms, wterm WebGL2 took 34.92 ms and ghostty-web Canvas
took 35.72 ms. The opt-in configuration took **43%, 46% and 47% less
time**, respectively, using unrounded medians. Its 95th percentile was
26.33 ms, below each peer’s median. Every setup captured all 320
responses to this workload.

**Default VT.js took 32.85 ms.** It led xterm.js WebGL2 in 12 of 20
paired blocks. Their paired gap was just 0.16 ms and changed direction
between cycles. Repeating the identical default setup gave a median
absolute gap of 0.85 ms. We see no reliable lead over the addon with
the default surface. Default VT.js led wterm WebGL2 in 19 blocks, with
a paired gap of 1.67 ms.

The OffscreenCanvas setup led both WebGL2 peers in **20 of 20 blocks**.
Its paired lead was 16.94 ms against xterm.js and 18.47 ms against wterm.
Even in the closest block the leads were 9.24 and 15.71 ms respectively.
The absolute gap from a repeat of the identical OffscreenCanvas setup
had a median of 0.57 ms and a maximum of 2.16 ms. The [full comparison](results.md#did-the-difference-repeat)
also includes the DOM renderers, VT.js Canvas and both ten-block cycles.

For a deadline, start at the **scheduled** key time and count any delay
in issuing the command. Chrome returned **320 of 320 images by 33.33 ms**
with OffscreenCanvas. Default VT.js returned 156 by then, xterm.js WebGL2
149, wterm WebGL2 111 and ghostty-web 98. These numbers include the
pseudoterminal (PTY), WebSocket, browser and PNG delivery to the controller.
We did not measure physical display latency.

![Differences in key-to-image time by block for default WebGL2](paired.svg)

![Differences in key-to-image time by block for OffscreenCanvas](offscreen.svg)

A pooled median orders the times for each setup independently. Different
keys can land in the middle. A paired comparison matches each key to the
same position in the other run, then takes the median difference within
each block and the median across blocks. The last row of each plot compares
that setup with a second run of the identical configuration.

## When could the program continue?

In Chrome a program waiting for its cursor report confirmed the reply
in **1.99 ms** at the median with OffscreenCanvas, **10.90 ms** with
default VT.js, **10.89 ms** with xterm.js WebGL2, **11.35 ms** with
wterm WebGL2 and **13.85 ms** with ghostty-web. The opt-in result took
82% less time than either WebGL2 peer, using unrounded medians, and led
each in all 20 paired blocks. The program confirmed all 16,800 replies
across the Chrome workloads. This run had no screencast.

The [bridge measurements](results.md#where-did-the-program-wait) locate
most of the difference after the program had printed its answer. From
sending that output to receiving the cursor report took a median of
**0.44 ms** with the option, **9.50 ms** with default VT.js, **9.28 ms**
with xterm.js WebGL2 and **9.90 ms** with wterm WebGL2. That interval
includes both socket directions, browser scheduling and terminal work.

The [browser-clock experiment](results.md#how-much-time-remained-after-the-output-arrived)
starts at keydown. In Chrome, the program’s output reached JavaScript
after a median of **0.75 ms** with OffscreenCanvas, 9.32 ms with default
VT.js, 9.17 ms with xterm.js WebGL2 and 9.87 ms with wterm WebGL2.
After delivery, sending the cursor report took 0.09 ms with the option,
0.14 ms with default VT.js, 0.05 ms with xterm.js and 0.06 ms with
wterm. Both WebGL2 peers answered slightly sooner **after** delivery.
The large advantage came **before VT.js had bytes to parse**.

Some delays happened after delivery. With default WebGL2, 5 of 192
reports took at least a millisecond after receipt. The longest took
16.055 ms. In that case the output had arrived just 0.91 ms after
keydown. All 192 reports on the offscreen surface took 0.335 ms or
less after receipt. The report interval includes time in the write
queue. We did not trace the cause of those five individual waits.

The [Chrome traces](results.md#separate-chrome-traces) help explain
the wait. With a frame pending, Chrome can [defer tasks after a key](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/docs/speed/metrics_changelog/2025_01_inp.md).
Between keydown and receipt of the program’s output, the traces caught
that policy on 175 of 192 keys with default VT.js, 171 with xterm.js
WebGL2, 174 with wterm WebGL2 and **zero with VT.js OffscreenCanvas**.

We disabled the policy in a separate diagnostic for all six setups.
The median interval from keydown to WebSocket receipt fell from 9.44 to
0.51 ms for default VT.js, 8.94 to 0.51 ms for xterm.js WebGL2 and 8.85
to 0.51 ms for wterm WebGL2. With OffscreenCanvas it stayed at 0.57 ms.
In paired comparisons, the matching images arrived 16.33, 16.39 and
16.13 ms sooner for the first three setups, with an improvement in all
12 blocks for each. With OffscreenCanvas the difference was 0.09 ms.
All headline results use normal browser settings.

**The result depends on the browser.** In Firefox, the medians to a
confirmed reply with six neighboring streams were 2.16 ms for default
VT.js, 2.25 ms for VT.js OffscreenCanvas, 1.70 ms for xterm.js WebGL2,
0.89 ms for ghostty-web and 1.16 ms for wterm DOM. Default VT.js had a
lower 95th percentile than xterm.js WebGL2 and ghostty-web, 3.92 ms
against 4.79 and 5.41 ms respectively. wterm DOM reached 2.70 ms at
that percentile.

We [withheld the wterm WebGL2 result in Firefox](results.md#why-was-a-result-withheld).
The controller scheduled 16 keys across 1.10 seconds. Issuing them took
a median of 5.22 seconds. In all 20 blocks the load ended before the last
key. The median gap from the last load message arriving at the browser
to that key was 2.94 seconds. Every answer was correct. Those keys faced
different traffic from the ones in the other tests.

In a [separate four-pair test](results.md#how-long-did-the-shared-webgl2-copies-take),
wterm drew to a [shared 4096 × 4096 WebGL2 surface](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/gpu-renderer.ts#L317-L338)
and [copied tiles to the seven visible canvases](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/gpu-renderer.ts#L406-L433).
In Firefox the page spent a median **99.27%** of the observation window
inside those [`drawImage` calls](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/drawImage),
compared with 0.79% in Chrome and 0.23% in WebKit. We counted only the
overlap with the measured window. The 340 complete Firefox calls took a
median of 74.58 ms each. All four Firefox controls missed the required
load even without timing the copies. A copy can wait for previously
submitted work. The experiment cannot separate browser, driver and GPU costs.

In WebKit, the pooled reply medians were nearly tied. VT.js OffscreenCanvas
took 1.64 ms, xterm.js WebGL2 took 1.66 ms and wterm WebGL2 took 1.65 ms.
The [paired comparisons](results.md#where-did-the-program-wait) went the
other way. The opt-in setup led in 9 of 20 blocks against the xterm.js
addon and 8 against wterm WebGL2. Its 95th percentile was 6.92 ms,
compared with 4.71 and 2.84 ms respectively. We see no reliable WebKit
lead for VT.js. xterm.js DOM had the lowest median at 1.17 ms.

We looked at the [16 slowest replies in each group](results.md#where-did-the-slowest-replies-wait)
and split those same commands at the bridge. For WebKit with
OffscreenCanvas the mean total was 7.36 ms. Of that, 5.91 ms elapsed
between sending the program’s output and receiving the cursor report.
The corresponding interval for the xterm.js addon was 2.45 ms and
for wterm WebGL2 it was 0.75 ms. In Chrome, that interval for the
slowest replies averaged 1.52 ms with OffscreenCanvas and 15.93 ms
with default VT.js. This identifies where to look. A return interval
can include delayed delivery to the page as well as parsing.

The [separate browser-clock test](results.md#how-much-time-remained-after-the-output-arrived)
found a similar wait in WebKit. With OffscreenCanvas, the 95th percentile
from keydown to receiving the program’s output was 5.08 ms, against
1.30 ms for xterm.js WebGL2 and 1.46 ms for wterm WebGL2. After receipt,
all 192 VT.js OffscreenCanvas reports went out within 0.58 ms. These were
different sessions from the main program runs. We cannot attribute the
main run’s individual delays to a specific browser task.

Across the three engines the main program runs verified **50,400 cursor
reports**, including openings, warmups and runs withheld for insufficient
overlap. See [all eight workloads](results.md#program-responses-by-workload).
Image timings in this study are specific to Chrome.

## What did the lower latency cost?

**Default VT.js used the least main-thread CPU** in the isolated Chrome
streaming windows. The medians were 10.16% of a core for default VT.js,
13.73% for VT.js OffscreenCanvas, 12.70% for xterm.js WebGL2, 12.32% for
wterm WebGL2 and 19.36% for ghostty-web. The default used less CPU time
than the xterm.js addon in 19 of 20 paired blocks and less than wterm
WebGL2 in all 20. The opt-in setup used less in only 7 and 3 blocks,
respectively. Its lower response latency cost more CPU.

Each of the 24,000 measured packets made all six write calls within its
two-second CPU window. Both VT.js WebGL2 modes and ghostty-web recorded
zero layouts. The two WebGL2 peers each had a median of 120. xterm.js
spent less time in script than VT.js. Script time, elapsed time in tasks
and CPU time measure different things.

Machine activity changed during collection. We kept every block.
The [sensitivity check](#did-machine-activity-change-the-conclusion)
groups the same blocks by host activity. The separate [shared-thread
control](results.md#cpu-on-the-same-renderer-thread) runs each set of
applications in the same Chrome renderer.

In that control, default VT.js used **11.23%** of a core, compared with
**17.65%** for xterm.js WebGL2 and **13.16%** for wterm WebGL2. The default
used less than both in all 16 blocks. In the second set of browsers,
VT.js OffscreenCanvas used **14.43%**, the xterm.js addon used **17.98%**
and wterm WebGL2 used **13.56%**. The offscreen setup used less than the
addon in all 16 blocks and less than wterm WebGL2 in 4. Its paired gap
with wterm was 0.73 percentage points, smaller than the median absolute
gap of 1.03 points between its own repeat visits.

All 30,720 packets reached the six write calls inside their CPU windows.
These measurements include the cost of keeping other applications visible.
Use the isolated figures for a page running just one application.

## When to use OffscreenCanvas

**For a shell beside six live logs, try the default on the shell
and OffscreenCanvas on the log panes.** [VT.js 1.19.0](../../getting-started.md#stream-several-visible-panes)
takes this option per terminal at creation. A pane can still receive
keyboard input after transfer. With the [engine asset served](../../getting-started.md)
at `/ghostty-vt.wasm`, use one `#shell` container and six `[data-log]` containers.

```ts
import { init, Terminal } from "@gkoreli/ghostty-vt-js";

await init();
const shell = new Terminal();
shell.open(document.querySelector<HTMLElement>("#shell")!);

const logs = Array.from(document.querySelectorAll<HTMLElement>("[data-log]"), (host) => {
  const pane = new Terminal({ offscreenCanvas: true });
  pane.open(host);
  return pane;
});

const transferred = logs.filter((pane) => pane.renderer?.offscreenCanvas).length;
```

Connect each terminal to its own stream and call `dispose()` on each at
teardown. `transferred` counts how many log panes got the requested surface.
The default is `false`. Both setups process output on the main thread.
In the opt-in setup a completed batch can submit its draw in a microtask.
A host that needs the ordinary window animation schedule or accesses WebGL
through the HTML canvas should keep the default. After transfer that element
is a placeholder. The browser updates it separately. During resize testing in
WebKit, the first screenshot could still show old pixels. A later one matched
exactly without another paint. `onRender` reports submitted rows.
[ADR-051](../../adr/051-offscreen-webgl2.md) describes the timing, fallback and recovery.

The [foreground workloads](results.md#foreground-work-in-chrome) show
why the choice depends on the workload. When output streamed in the
active pane itself, Chrome captured half the answers by **17.46 ms**
with OffscreenCanvas and **30.73 ms** with the default surface.

The default surface reached half the responses sooner on all four
large commands. For a plain log it took 34.46 ms with default WebGL2
and 49.44 ms with OffscreenCanvas. The recorder saw 136 of 160 final
markers with the default and 143 with the option. Neither reached 95%
coverage on this command. Consider the missing images as well as the
time to a matching marker.

In the [independent stream test](results.md#what-could-we-see-in-the-other-panes),
we sent six separate messages at each tick. With OffscreenCanvas on all
seven panes, Chrome captured half of the answers by **18.41 ms** when
all six messages were due together and **16.56 ms** when staggered.
VT.js led both WebGL2 peers in all 12 paired blocks on each schedule.

We checked the most recent captured update in each log at every key.
The paired change in the age of the logs relative to default VT.js was
−0.01 ms with simultaneous messages and +0.05 ms with staggered messages.
With OffscreenCanvas, the recorder saw 5,706 of 6,126 distinct updates
in the first case and 5,500 of 6,126 in the second. Across all six
setups and both schedules, it caught every final update on **864 of 864
panes**. No stripe failed decoding after calibration. Intermediate states
can be coalesced or missed by the recorder.

**Which panes should use the option?** The [512-page placement test](results.md#which-panes-need-the-option)
switched the active pane and the six neighbors independently. With the
option only on the six logs, Chrome captured half the answers by 18.57 ms
with one broadcast, 17.13 ms with six staggered messages and 18.47 ms
with six messages together. This layout led both WebGL2 peers in all 16
paired blocks for each pattern. With only the active pane transferred,
the corresponding times were 28.00, 24.83 and 27.15 ms.

**For a page that continuously requests animation frames, also test the
option on the active pane alone.** When we added a callback that requested
another frame without drawing, transferring just the six logs lost most of
its benefit. With the six messages due together, the time to capture half
the answers rose from 18.47 to 33.97 ms. The median time from keydown to
receiving the program’s output rose from 0.56 to 10.55 ms. The age of the
latest captured log image at the 50% rank changed from 29.96 to 30.26 ms.

With that callback running, transferring **only the active pane** gave
a 50% time of **24.88 ms**, against 34.37 ms for xterm.js WebGL2 and
37.34 ms for wterm WebGL2. The log images were 29.97, 30.54 and 32.73 ms
old respectively at the 50% rank. All three setups captured 256 of 256
answers and all 96 final log images.

We noticed this layout in the first cycle. We [checked all four choices
in both cycles](results.md#how-did-each-layout-compare-with-the-other-libraries).
With the host loop running, transferring the active pane alone led both
WebGL2 peers in 16 of 16 blocks. The paired image lead against xterm.js
was 9.23 ms in the first cycle and 6.20 ms in the second. Against wterm
it was 12.63 ms and 12.58 ms. Here the paired lead in receiving the output
was only 0.26 ms and 0.27 ms over the two peers.

Most of this lead came **after** the browser delivered the output.
Allowing for [uncertainty about when keydown occurred](#how-much-of-the-gap-remained-after-delivery),
the paired time from receipt to capture was 7.17–9.17 ms shorter than
the xterm.js addon’s and 12.01–14.25 ms shorter than wterm WebGL2’s.
That interval includes terminal work, composition, encoding and PNG
delivery. The measurements cannot assign the difference to a single
step. A host that actually draws other content may behave differently.

**We tested the shell and six logs at three update rates.** The table
gives the time by which Chrome captured half the answers to the 192
commands per setup, in milliseconds. Only the message rate changed.
Each log got its own message, with all six due together.

| Updates/s per log | VT.js default | VT.js offscreen on logs | xterm.js WebGL2 | wterm WebGL2 | ghostty-web |
| --- | ---: | ---: | ---: | ---: | ---: |
| 30 | 22.75 | 14.41 | 19.56 | 22.90 | 34.43 |
| 60 | 32.01 | 18.25 | 31.38 | 32.71 | 35.52 |
| 120 | 30.88 | 17.09 | 29.91 | 33.51 | 34.37 |

With the option on the logs, VT.js led both WebGL2 peers in all twelve
paired blocks at 60 and 120 updates per second. At 30, its paired lead
over the xterm.js addon was only 0.65 ms. Chrome captured all responses
except eight for wterm WebGL2 at 30. The [rate test](results.md#how-does-the-update-rate-affect-the-result)
verified **127,008 messages** and captured the final image on all
**1,296 log panes**.

At 120 updates per second, the newest captured log image at each key
command was 19.95 ms old at the 50% rank with OffscreenCanvas on the
six logs, 19.67 ms with xterm.js and 23.61 ms with wterm. The xterm.js
addon used the least main-thread CPU in these runs at every rate.
At 120 it used 114.59 ms of CPU in about 1.53 seconds. VT.js with
the transferred log panes used 164.91 ms, default VT.js used 119.49 ms
and wterm WebGL2 used 156.80 ms. The [CPU windows](results.md#how-much-main-thread-time-did-each-rate-use)
here include typing and capture.

**The higher rate exercised a second draw.** We repeated the experiment
in the [same build with one scheduling decision controlled](results.md#what-did-the-second-submission-cost).
At 120 updates per second per pane, allowing one revision at the same
document time brought the foreground image forward in all **16 paired
blocks**. Half the commands had a matching image by 16.46 ms with the
normal policy and 29.17 ms when the test suppressed the revision.
The 95th percentile of the log images’ age was 26.78 ms and 42.82 ms
respectively. At 60 updates per second, none of the 32 pages reached
that decision. Any difference at that rate has another explanation.

The revision costs work. At 120 updates per second, six logs together
submitted a median of 1,008 frames instead of 510 across the run. The
vertex traffic rose from 2.16 to 4.28 MiB. The paired increase in renderer
main-thread CPU time was 21.10 ms over about 1.52 seconds. These counters
include the observation code. The [rate comparison](results.md#how-much-main-thread-time-did-each-rate-use)
measures application CPU without the draw hooks.

### Check the output separately

The [seven-pane stress test](../../../scripts/check-offscreen-streams.mjs)
changes all seven terminals while hiding and revealing one. It splits UTF-8
between writes, overwrites the caller's buffers immediately and checks the
resulting text and 672 ordered replies per mode. It compares the full WebGL2
buffers before composition. A separate screenshot verifies the final color
in every pane. Run `bun scripts/check-offscreen.mjs chromium` and repeat with
`firefox` and `webkit`.

On the test Mac, the GPU buffers matched in all three engines. At 1.25×
scale, Firefox's grid screenshots differed at 3,836 pixels. The middle row
of direct canvases differed from their own WebGL buffers. The offscreen
captures matched theirs. Moving all seven panes to the same vertical
position gave pixel-identical screenshots in each browser. The timing runs
use a pixel ratio of 1 and perform no GPU readback.

## What did the renderers send to WebGL2?

**VT.js uploaded 70% fewer vertex-buffer bytes than xterm.js WebGL2
and 84% fewer than wterm WebGL2** for this status display. One update
rewrote ten rows in each of the six neighbors. The means for both VT.js
modes, xterm.js and wterm were **23,280**,
**77,640** and **144,000** bytes respectively. Both 24-update passes agreed
exactly at device pixel ratios 1, 1.5 and 2. We checked 34,560 rows.
These are application calls. They exclude texture transfers and do not
determine how soon the browser presents an image.

On these pages the live level-zero RGBA8 textures requested about 7 MiB
for VT.js, 7 MiB for xterm.js WebGL2 and 32 MiB for wterm WebGL2. The
[upload test](#what-crosses-the-webgl2-boundary) explains which resources
we counted. VT.js had the largest complete Brotli download at **307.09 KiB**.
The signed engine accounts for 244,682 of the 314,463 bytes. The other
69,781 bytes are JavaScript.

## What changed

A resize observer reports the initial dimensions even when the host has stayed
still. Opening a pane had already sized and painted the canvas. Handling the
same measurement again could queue another layout and draw while the other
panes were opening. In some runs Chrome then kept a whole frame queued while
the terminals streamed. A fast JavaScript render event missed this delay.

VT.js now skips that redundant layout and sizes the backing store before the
browser allocates a WebGL2 context. It queues both shader links before asking
for the results. During streaming, moving an invisible cursor in an unfocused
pane leaves the input element alone. Returning focus synchronizes it immediately.
Canvas and WebGL2 match ligatures during their existing row walks. Both still
draw a visible cursor move when the cells underneath are unchanged.

Each WebGL2 context has its own glyph texture. A single 512 × 512 layer with
four bytes per texel requests 1 MiB. The array grows to its four-layer limit
if necessary. A failed copy rebuilds every row from the current snapshot.
A failed allocation keeps the damage for a retry. After two failures, `auto`
falls back to Canvas and explicit `gpu` reports `glyph-storage`. Growth can
temporarily keep both textures alive. The recorded allocation sizes exclude
drawing buffers and driver overhead. The short session uses a small alphabet.
A program printing thousands of distinct glyphs can fill the whole array.
When earlier screens have left every page full, the renderer repacks just
the visible text. Even more glyphs can fit through the same texture over
several draws. The GPU uses each batch before the renderer reclaims its
space. Only a multi-batch frame needs a temporary color buffer, four bytes
per drawing-buffer pixel. The [pressure test](../../../scripts/check-appearance.mjs)
compares every pixel with a larger cache. It interrupts the second batch
and verifies the old image and the retry. We exercised both opaque and
transparent surfaces. The transparent case also injects a concurrent
WebGL memory error. Run `bun scripts/check-appearance.mjs --atlas chromium`
and repeat with `firefox` and `webkit`. A short status display alone would
miss this failure.

## What the main run measures

The [session protocol](../terminals/README.md#a-real-terminal-session) is the
same for all four libraries. Only one VT.js build participates. We verified the
npm tags and archive integrity of each peer. The main sessions use the stock
Playwright browser configuration with hardware WebGL2 available on the host.

- The [browser fixture](../../../scripts/peers/client.mjs) calls `write(bytes)`
  **without a completion callback**. The host receives input and replies through
  the library's data event. The default VT.js entry and `/canvas` use the same
  engine, queue and frame scheduler. The OffscreenCanvas setup changes
  when a completed drain can submit its draw. Each setup applies to every
  pane unless the test explicitly varies this. xterm.js loads the WebGL addon for the
  GPU test. wterm uses `renderer: "webgl"`. Both peers also run with their DOM
  defaults. ghostty-web draws on Canvas.
- A trusted key reaches a real program through a loopback WebSocket and a raw
  pseudoterminal. In the six-neighbor workload the program prints a short status
  and a unique marker in the active pane. Six other visible panes receive the
  same synchronized ten-row update at each scheduled tick. This tests bursts of
  simultaneous work. Independent shells can send different text at other times.
- A new request does not wait for an earlier marker. A Chrome screencast can
  miss an intermediate state. We keep every issued key in the coverage and
  deadline counts. The captured time includes compositor work, PNG encoding and
  delivery to the controller. Physical display latency requires a different test.
- In separate runs the program waits for the correct cursor report for that
  request. This tests the return trip in three browser engines without a
  screencast. The bridge verifies the program's emitted bytes, delivery boundaries
  and the responses. The recorder also checks the final visible text in each
  pane and whether background traffic actually spanned the measured keys.
- The CPU window starts after the latency samples. Chrome reports renderer
  main-thread task time during 120 scheduled updates per neighbor over two
  seconds after 36 warmups. The same two calls to `Performance.getMetrics`
  give [elapsed task time and separate CPU clocks](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/core/inspector/inspector_performance_agent.cc#L190-L243).
  We also record animation intervals and [V8 heap and backing storage](https://github.com/v8/v8/blob/ac27cdef9f6b34eb0df0842974001cc4fcca4dbc/include/js_protocol.pdl#L1594-L1606)
  after collection. Both CPU tests request a window animation callback
  continuously to measure those intervals. That monitor stays off during
  the key and image measurements. The
  recorder lets remaining draws settle before checking all six final states.
  These counters cannot measure total GPU use or the number of distinct
  images a display showed.

Each main suite runs two independently seeded, balanced ten-block schedules.
Each block opens a browser and uses a fresh page for each of eight setups and
two repeat controls. Across ten blocks every setup appears in every position
and follows each other setup once. The two VT.js WebGL2 modes each have their
own repeat. In total that makes 800 sessions across the four suites, including
320 six-neighbor commands per setup in each suite. Look for agreement across blocks, coverage
and the long tail before treating a small difference as a lead. Timing is
specific to the machine and its other work. Output checks are deterministic.

For both CPU experiments we use the
[navigation start and sampling timestamps](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/core/inspector/inspector_performance_agent.cc#L188-L270)
to put the CPU sample and the browser's socket handler on the same timeline.
When the sample covers another document, [time origins](https://www.w3.org/TR/hr-time-3/#sec-time-origin)
align its clock with the parent's. Each receipt records the time just before
the first call to write and just after the sixth returned. Time left after the
last write helps check how much of a visit might have spilled into the
settling period. Each library can finish parsing or drawing later.

We fix the terminal grids, host CSS, font settings and device pixel ratio
(1). Chrome sends 500 × 380 PNGs of the full viewport. A shared grid size
can still produce different canvas dimensions. In all 20 WebGL2 capture
blocks VT.js covered its hosts at 720 × 352 and 315 × 170 CSS pixels. The
xterm.js addon used 640 × 320 and 250 × 100. For wterm the fixture measures
the visible host. Its shared offscreen texture has a separate size. These
are application workloads. Pixel fill rate would require different controls.

We also log the [renderer label](https://developer.mozilla.org/en-US/docs/Web/API/WEBGL_debug_renderer_info)
for the active WebGL2 contexts in VT.js and the xterm.js addon. A browser can
give a generic label. We check wterm's visible GPU renderer and use separate
draw and copy tests to verify the use of its shared context.

The main table reports the median and 95th percentile of matched captures,
with explicit counts. The time to reach 50% or 95% of **all requests** uses
the nearest rank among issued requests, including those the screencast missed.
For example, the 95th percentile of 320 requests needs the 304th
matching image in order of elapsed time. If only 300 appeared, that percentile
is unknown. Other measurements use the conventional median and nearest-rank
95th percentile. For a paired difference we can subtract only the positions that
both sides captured in a block. The [calculation](../../../scripts/peers/summarize.mjs)
keeps that question separate from coverage.

## How long did the terminal have the bytes?

The [browser reply probe](../../../scripts/peers/pane-replies.mjs) repeats
the short PTY session with each of the four libraries in three browsers.
It marks entry to the page’s outgoing WebSocket calls. All terminal and
socket calls run normally. The probe does not add a write callback. It
uses the same page clock for four events.

1. The document receives the trusted keydown.
2. The terminal sends the key toward the bridge.
3. The socket handler receives the status and is about to call `write`.
4. The terminal sends the exact cursor report back.

The interval from 2 to 3 includes both socket directions, the local
program and the browser’s scheduling of the message handler. The interval
from 3 to 4 includes the write queue, parsing and reply delivery inside the
page. A synchronous answer can precede the return from `write`. Neither
interval measures display latency.

We also [compare the send time to the return from `write`](results.md#did-the-reply-leave-before-write-returned).
In Chrome all 192 cursor reports in each VT.js setup went out after the
call returned. All 192 in each peer setup went out before it returned.
That explains why timing just the call can reward a queue for work the
program still needs. Equal timestamps in other browsers leave the order
unknown.

The [VT.js queue](../../adr/047-queued-output-and-canvas.md#keep-one-ordered-asynchronous-browser-writer)
preserves arrival order even if a reply listener writes more output.
[xterm.js](https://github.com/xtermjs/xterm.js/blob/f447274f430fd22513f6adbf9862d19524471c04/src/common/input/WriteBuffer.ts#L103-L126)
can handle the first write to an empty queue immediately after user input.
[wterm](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/wterm.ts#L718-L759)
delivers engine effects inside its write method.
[ghostty-web 0.4.0](https://github.com/coder/ghostty-web/blob/9e4e126d89ac3537d2b2ebec075849851566de9f/lib/terminal.ts#L520-L575)
writes directly to its engine and processes replies inside that call.
If the caller supplies a callback, it schedules the callback on an
animation frame. The comparison passes bytes alone to all four.

Each of six setups gets two balanced six-block schedules. We check
192 keys with six active neighbors per setup in each engine. The bridge still
checks the bytes and the program still acknowledges every report.
We compare durations with the longer intervals recorded on the controller.
The [High Resolution Time specification](https://www.w3.org/TR/hr-time-3/#dfn-coarsen-time)
allows browsers to round their clocks. We keep any discrepancies in the
[results](results.md#how-much-time-remained-after-the-output-arrived).

## Did machine activity change the conclusion?

Other work ran on the machine during part of the Chrome program suite.
A separate process sampled the CPU counters from [Bun’s `node:os` API](https://bun.com/reference/node/os/cpus)
every 30 seconds. It summed the changes across logical cores and
measured the share of time outside idle, including the benchmark itself.
We assigned each sample to the block containing the midpoint of its
interval. We then sorted the 20 blocks by their median host activity.

This is a sensitivity check after collection. The ten less active
blocks were 0, 1, 3–6 and 16–19, using the zero-based `block` fields in
the two Chrome program recordings. The other ten were 2 and 7–15. The
table gives the median of the block medians for host activity, then
paired differences within each group. Negative differences favor VT.js.

| Host activity | Offscreen reply vs xterm.js | Offscreen reply vs wterm | Default CPU vs xterm.js | Default CPU vs wterm |
| ---: | ---: | ---: | ---: | ---: |
| 10.20% | −10.19 ms | −9.90 ms | −3.48 pp | −3.34 pp |
| 31.44% | −9.52 ms | −9.25 ms | −2.23 pp | −1.19 pp |

Both peers used WebGL2. The CPU differences are percentage points of
one core on the renderer main thread. The opt-in setup reached the
program earlier in all ten blocks in each group. Default VT.js used
less CPU than both peers in each group at the paired median. The size
of that difference varied. The order of the run and the work elsewhere
on the machine both changed, so we cannot attribute the variation to
either one alone.

## Why measure CPU twice?

Short CPU readings varied when we ran the identical build in different
renderer processes. The [shared-thread control](../../../scripts/peers/stream-cpu.mjs)
opens four same-origin frames at once in a 2000 × 1520 Chrome window.
Each library has its own document, CSS and socket. The parent accesses all
four synchronously, checks their positions and takes the two CPU samples
on its own main thread. Each application shows the original seven panes.
All four stay visible while the controller sends output to just one.

We use 16 fresh browsers per VT.js WebGL2 mode with the same three peers,
32 launches in total. Alternating which mode runs first keeps the same 2 × 2
layout, number of contexts and traffic in both groups. Each setup takes each position
equally often and gets a return visit in reverse order. Every visit repeats
the same 36 warmup and 120 measured packets as the main CPU window. An
offset of 168 in the second pass preserves byte counts and bar lengths
while making a stale final screen fail. We verify browser delivery,
elapsed time, final sequence numbers and all 28 backends. We also record
two seconds with no output before and after each block.

The control measures CPU while other terminals are resident. They might
still use resources. Use the original isolated measurements for memory and
the PTY sessions for latency. Neither experiment measures machine power
or total GPU work.

## Did the neighbors keep up?

A second [Chrome test](../../../scripts/peers/pane-streams.mjs) gives each
neighbor a separate stream on the same WebSocket. The controller sends 360
messages per second, either six at once every 16.67 ms or one every 2.78 ms.
It rotates the starting pane between blocks. Both schedules use identical
messages and sequence numbers. The recorder checks all six send and delivery
windows against the foreground keys.

One synchronized update changes nine rows of text and the last row of colors.
Three bits identify the pane and seven identify the update. The replay check
reads the colors, verifies the signature and rejects repeated or reversed
sequence numbers in the list of changes. It also verifies the final text in
each terminal. Captures that repeat the same image count once.

To measure age, take the most recent update seen in each pane at the instant
the controller issues a key. Subtract that update's send time from the key
time. Before a pane's first captured stripe, its age is unknown. These cases
remain in the denominator and rank after known values. A long gap can come
from the recorder itself. In particular, opening several new canvases can
interrupt a Chrome screencast.

Each condition uses two balanced six-block schedules in the same six
configurations as the traces. There are 192 measured keys per configuration
and condition. The markers change the amount of work, so compare libraries
within a condition.

## Which panes and which host callbacks matter?

The [surface control](../../../scripts/peers/pane-surfaces.mjs) varies the
WebGL2 option independently on the active pane and its six neighbors.
It includes the four combinations, both WebGL2 peers, ghostty-web and
VT.js Canvas in two balanced eight-block schedules. Each block rotates
four conditions through fresh browsers. Each browser visits all eight
setups in the same order for that block.

1. Broadcast the same ten rows to all panes, as in the main comparison.
2. Send each pane a distinct update with a stripe, staggering the six sends.
3. Send all six distinct updates together.
4. Repeat the simultaneous updates with a continuous host animation loop.

The broadcast has no stripes. We verify its final text in each pane.
For the other conditions we also decode the six stripes in the same
captures as the foreground.

An application can keep requesting frames while a terminal is idle.
The last condition starts a window animation callback before opening
the neighbors. Each time it runs, it records the time and
requests another callback. We check that the loop actually ran before,
during and after the measured keys. It does no painting. All conditions
keep the terminal's own callbacks. The [measurements](results.md#which-panes-need-the-option)
cover 512 pages with 16 foreground commands under load per page.

## How much of the gap remained after delivery?

The controller’s clock and the page’s clock start at different times.
For the [layout comparisons](results.md#how-did-each-layout-compare-with-the-other-libraries)
we use elapsed durations. The [controller](../../../scripts/peers/trial.mjs)
records time from issuing the key to receiving its matching PNG, and
from issuing the key to the [bridge](../../../scripts/peers/pty.mjs)
receiving that key. The browser records time from trusted keydown to
the start of the handler for the program’s response.

Subtract the browser duration from the time to the PNG. Two intervals
remain. One precedes keydown and the other follows delivery of the
response to JavaScript. Keydown must occur after the controller issued
the key and before the bridge received it. So the first interval can
take anywhere from zero to the entire time to the bridge.

For example, suppose a command took 25 ms to reach a matching image.
If keydown to delivery took 10 ms and the bridge had the key within
1 ms, then 14–15 ms remained after delivery. The [calculation](../../../scripts/peers/pane-tables.mjs)
also allows 0.20 ms in either direction for clock precision, giving
13.80–15.20 ms in this example. It clips the lower end at zero.

This sensitivity check assumes comparable clock rates during a command.
The allowance is the tolerance used to align Chrome traces on this
host. [Browsers can round their clocks](https://www.w3.org/TR/hr-time-3/#dfn-coarsen-time),
so we cannot assume it holds elsewhere. Subtract the peer’s upper
estimate from VT.js’s lower estimate and vice versa for the same key
position. Take the median on each side within each block, then across
blocks. A missing image on either side removes the pair. This range
addresses the unknown timing of keydown, leaving variation across
runs and machines as a separate question.

## How quickly can the neighbors send output?

The [rate test](../../../scripts/peers/pane-surfaces.mjs) changes how many
updates arrive while the user types. It leaves the browser and display
settings alone. We schedule six separate messages together at each tick.
Each neighbor gets **30, 60 or 120 updates per second** for 1.4 seconds.
That gives 42, 84 or 168 updates per pane. The 60 per second condition is
a fresh control in this test.

We rotate the order of the six panes. Each gets a separate range of 170
marker numbers, enough for the fastest stream. The messages at a given
tick are byte-identical across the three rates. The faster streams send
more ticks. At each key, we check the age of the last captured update in
every neighbor. The [results](results.md#how-does-the-update-rate-affect-the-result)
also include actual receipt gaps, the number of updates observed and how
many final images matched. A display can show the latest available state
without showing every intermediate one.

We test direct WebGL2, all seven panes on OffscreenCanvas, just the six
neighbors on OffscreenCanvas, xterm.js WebGL2, wterm WebGL2 and ghostty-web
Canvas. Each of twelve blocks tests all three rates in fresh browsers, with
all six setups on fresh pages in the same order for that block. Each cycle
of six blocks covers every order of the three rates and balances the
positions and predecessors of the six setups. This adds 216 pages and
3,456 foreground commands. The main run and the host animation control
remain separate.

We also measure renderer main-thread CPU in these runs. The two samples
bracket the traffic. They include input, the screencast and settling after
the last write. The recorder waits until after the second sample to decode
the images. It checks that every load message reached its write call
inside the measured window. These times complement the isolated two-second
CPU measurements, which have no keyboard input or capture.

One attempt at the rate test ended during the 68th visit. The page was
running default VT.js in the single-terminal stream that precedes the
six-neighbor test. The browser reported a closing or closed socket, and
[the bridge](../../../scripts/peers/pty.mjs) stopped on a zero return
from [Bun's WebSocket send](https://bun.com/docs/runtime/http/websockets).
The cause of the close is unknown. We excluded all 67 completed visits
from that attempt and restarted the full rate test with the same build,
order and checks. The archive contains a single complete run.

## When should new output replace the first image?

A browser can deliver two batches of output with the same document time.
The [offscreen scheduler](../../../packages/ghostty-vt-js/src/browser-terminal/gpu/offscreen-frames.ts)
allows a second submission while the document clock still has that value.
Further writes at the same time share the window callback. The
[document timeline](https://developer.mozilla.org/en-US/docs/Web/API/Document/timeline)
cannot tell us how many frames the display has shown.

The [coalescing test](../../../scripts/peers/pane-coalescing.mjs) keeps the
default surface on the active pane and uses OffscreenCanvas on the other six.
Each run records the eligibility check at enqueue and the decision that
actually reached the terminal. In the normal condition we pass the decision
through unchanged. In the control we disallow the second opportunity at
the same timestamp. We leave the writer, renderer, browser settings and
input handling intact.

The test repeats both conditions at 60 and 120 updates per second in
sixteen balanced blocks. It logs the window callbacks that submitted work
and checks the bytes of every rectangle and glyph upload against the
actual draw counts. It measures CPU with those hooks in place. Check
[what the second submission cost](results.md#what-did-the-second-submission-cost)
alongside the log ages and foreground answers. Use the ordinary rate
test for comparisons with other libraries.

## What crosses the WebGL2 boundary?

The [upload test](../../../scripts/peers/pane-uploads.mjs) sends the same
ten-row status to each neighbor. It waits three animation callbacks after
each batch and checks the text of all 60 rows and the WebGL calls. It also
checks the active backends at the end of the run. Each pass warms the
terminals with a different set of 24 sequence numbers. No keyboard, PTY
or capture clock enters this count.

The recorder counts data supplied through
[bufferData](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/bufferData)
and [bufferSubData](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/bufferSubData).
It respects typed-array offsets and element counts. A reservation by size
adds no client data. We also track the dimensions of live RGBA8 textures
and count instances in draw calls. Each neighbor must have a nonempty draw
on its own canvas or a [tile copy from the shared WebGL surface](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/gpu-renderer.ts#L374-L431).
The byte totals exclude these copies. The recorder checks terminal text
and drawing destinations. The separate stream tests check captured pixels.

Why count bytes separately from display time? A
[WebGL2 timer query](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/)
around each draw would change the work. The
[ANGLE revision pinned by Chrome 159](https://github.com/chromium/chromium/blob/159.0.8154.113/DEPS#L329-L333)
[flushes the Metal command buffer at both query boundaries](https://github.com/google/angle/blob/a7c669049dfa4981aa817c3132148d7e765645e2/src/libANGLE/renderer/metal/QueryMtl.mm#L51-L97).
The libraries issue different numbers of draws across different numbers
of contexts. The timed sessions leave that batching alone. We report
neither a GPU time ranking nor total graphics memory from these counts.

[xterm.js](https://github.com/xtermjs/xterm.js/blob/f447274f430fd22513f6adbf9862d19524471c04/addons/addon-webgl/src/GlyphRenderer.ts#L345-L367)
packs glyphs through the last occupied column and draws backgrounds separately.
[wterm](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/gpu-renderer.ts#L704-L731)
submits each cell, with room for background and decoration information.
VT.js draws each visible glyph as a quad. A joined sequence can share one
glyph. The shader uses the original texel rectangle to calculate the
sampling coordinates. A space with no ink needs no glyph. Colored fills,
decorations and the cursor have separate passes when present. Other
workloads will have different totals.

The six panes contain 3,000 cells. The [replay test](../../../scripts/benchmark-contract.test.mjs)
matches each typed buffer with a draw and checks the means over each pass.

| Renderer | Work per update, averaged over the 24 bar lengths | Total bytes |
| --- | --- | ---: |
| VT.js, both WebGL2 modes | 970 glyphs × 24 bytes | 23,280 |
| xterm.js WebGL2 | 1,590 positions × 44 bytes, plus two 640-byte buffers per pane | 77,640 |
| wterm WebGL2 | 3,000 cells × 24 bytes × two submissions | 144,000 |

In xterm.js the background and the hidden cursor each have a rectangle
buffer. The [cursor buffer is sent even with zero instances](https://github.com/xtermjs/xterm.js/blob/f447274f430fd22513f6adbf9862d19524471c04/addons/addon-webgl/src/RectangleRenderer.ts#L147-L168).
In wterm a [class removal during image reconciliation](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/graphics-layer.ts#L388-L400)
can trigger the [observer that redraws the GPU cursor](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/renderer.ts#L1785-L1798).
The [DOM update steps](https://dom.spec.whatwg.org/#dom-domtokenlist-remove)
can set the class attribute even when the requested token was absent.

To test this explanation, run `bun scripts/check-pane-observer.mjs`.
The [separate check](../../../scripts/check-pane-observer.mjs) uses the
same wterm bundle, observes grid draws during a class change and forwards
every call. It then removes the absent `has-image-flow` class from each
pane with no additional terminal output. The comparison above uses the
original packages without this extra intervention.

## Does it help to put the neighbors in a separate process?

In the [host experiment](../../../scripts/peers/pane-host.mjs), the active
terminal stays in the top document. One iframe holds the other six. Both
conditions use a separate socket for the six neighbors. Each gets the same
individually addressed messages on the synchronized schedule. The top
document still handles trusted keys, the PTY and the matching images.

We vary which site serves the iframe on loopback. In one condition both
documents use `127.0.0.1` on different ports. In the other, the iframe uses
`localhost`. Chromium's [site isolation](https://www.chromium.org/Home/chromium-security/site-isolation/)
can put a [cross-site iframe](https://www.chromium.org/developers/design-documents/oop-iframes/)
in its own renderer process. A different port alone changes the origin
while keeping the site. Chrome trace marks identify the thread and process
of each document twice. We require their placement to agree with the test
condition. We store the placement result and check both documents' visibility,
cross-origin isolation and pixel ratio. The comparison keeps the
delivery time of the foreground packet, the first matching image and
progress in each neighbor.

In the [paired results](results.md#does-placing-the-neighbors-in-another-renderer-process-help),
moving the log iframe into a separate renderer process brought the matching
image forward by 15.32 ms for default VT.js, 14.67 ms for xterm.js WebGL2
and 15.93 ms for wterm WebGL2. The separate process led in 12, 11 and 12
of the 12 blocks respectively. Each of these setups changed the paired
age of the logs by at most 0.15 ms at the median.

With VT.js OffscreenCanvas, Chrome had already captured half the answers
by 16.67 ms when both documents shared a thread. A separate process
moved the paired image **1.27 ms later**. Only 2 of 12 blocks favored
the separate process. All 864 final log images in this experiment were
captured.

This is a control for browser scheduling. It requires a separate document
and can add a renderer process, another copy of the library, an independent
engine and extra memory. A host also has to account for focus, cross-origin
communication and permissions. The SDK assigns no origins and requests no
process isolation. This experiment measures the complete configuration.
Only the separate tracing experiment below observes the scheduler policy.

## Where did the time go?

A [separate recorder](../../../scripts/bench-pane-frames.mjs) traces only the
short session in Chrome. It uses six configurations and two balanced cycles.
Each block runs twice, alternating which browser setting goes first. These
traces never contribute a latency sample to the main comparison.

The [trace reader](../../../scripts/peers/frame-trace.mjs) keeps relative times
for keydown, completed WebSocket messages, scheduler state, main frames, tree
activations and draws. Chrome records the size of only the
[final fragment](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/modules/websockets/websocket_channel_impl.cc#L1143-L1159)
at message completion. We align events in receive order and check complete
lengths using the bytes delivered to the page. The browser's scheduling
decision can precede any terminal library receiving those bytes.
The same key marks appear in the page's performance timeline and in the
trace. We align those clocks and reject a receive assigned to a handler
that already ran, allowing 0.2 ms for clock rounding. The diagnostic with
input deferral disabled must contain no active deferral observations.

Chrome 159 also provides a [monotonic frame timestamp](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/public/devtools_protocol/domains/Page.pdl#L372-L389).
For a compositor update, [Viz](https://github.com/chromium/chromium/blob/159.0.8154.113/components/viz/service/frame_sinks/video_capture/frame_sink_video_capturer_impl.cc#L717-L755)
passes the expected display time to the capturer. The [frame metadata](https://github.com/chromium/chromium/blob/159.0.8154.113/components/viz/service/frame_sinks/video_capture/frame_sink_video_capturer_impl.cc#L978-L987)
retains the event time. The [DevTools handler](https://github.com/chromium/chromium/blob/159.0.8154.113/content/browser/devtools/protocol/page_handler.cc#L167-L202)
uses this value when present and can substitute a current timestamp. We keep
only its offset from the start of the network trace and only for the first
received PNG with each matching marker. We can then measure a key and its
response on the same clock. An expected presentation can differ from the actual
one. A timestamp predicting the next display can even be later than
receipt of the PNG. In the [default VT.js trace](results.md#which-image-matched-the-key)
the median time from keydown to the frame reference was 40.53 ms.
The controller took 32.78 ms from issuing a key to receiving its PNG.
The intervals start at different events and end at different events.
We keep both and never use either as a measurement of physical display.

The switch `--disable-features=DeferRendererTasksAfterInput` tests this
[Chrome policy](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/common/features.cc#L450-L481)
for every library. Applications should use normal browser settings. The VT.js
trace also counts texture storage and distinct document times with draw calls.
This groups multiple draws for the same image. The [document clock](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/core/animation/animation_clock.cc#L49-L84)
can advance between tasks. It cannot count physical frames.

## Would an earlier draw help?

**Drawing sooner on the direct surface did not reliably bring the
image forward.** We verified all 256 forced WebGL2 submissions and
matched all 256 answers in each condition. Drawing immediately after
parsing cut the delay from receipt to the draw call by **15.83 ms**
at the paired median. Every block showed an earlier submission. The
matching image arrived **0.53 ms later** at the paired median, with
just 6 of 16 blocks showing an earlier image. The [results](results.md#does-submitting-a-draw-earlier-bring-the-image-forward)
separate the draw, the frame reference and the matching PNG.

The [draw-order experiment](../../../scripts/peers/draw-order.mjs) uses two
fresh Chrome runs per block on the default direct surface. They load the
same JavaScript and engine. Both
add a write callback in the active pane after the other foreground workloads
finish. A microtask in one calls the renderer immediately in place of the next
scheduled frame. The other leaves the schedule intact. We alternate their
order across 16 blocks.

A timestamp in the callback would only establish that parsing finished. For
each forced draw the checker requires a WebGL draw call within the forced
interval. It also checks the independent capture of the matching marker. The
default terminal keeps the normal schedule. The experiment accesses
internal frame state that applications should leave to the terminal.

## Reproduce

Use the [pinned toolchain](../../development.md), an idle machine with a raw
PTY, Playwright and functioning WebGL2. The recorded host used system Chrome
and Playwright Firefox and WebKit. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE`,
`PLAYWRIGHT_FIREFOX_EXECUTABLE` and `PLAYWRIGHT_WEBKIT_EXECUTABLE` as needed.
Run from the repository root. Build the recorded revision separately so new
source changes cannot silently change the candidate. The package and all
recorders come from
[fe40d6e](https://github.com/gkoreli/ghostty-vt-js/tree/fe40d6e86d35f759746d33fc126827a166984546).
The report command uses the current checkout to replay these observations.
Run `bun install --frozen-lockfile` at the repository root so the final
report command has its dependencies.

```sh
set -eu
work=$(mktemp -d)
pkg="$work/package"
out="$work/run"
git worktree add --detach "$work/src" fe40d6e86d35f759746d33fc126827a166984546
(
  cd "$work/src"
  bun install --frozen-lockfile
  bun --filter './packages/ghostty-vt-js' build
  (cd packages/ghostty-vt-js && bun pm pack --destination "$work")
  tar -xzf "$work"/*.tgz -C "$work"
  mkdir -p "$out"
  bun scripts/bench-pane-frames.mjs "$out/uploads.jsonl" --uploads --include-offscreen --candidate "$pkg"
  bun scripts/bench-pane-frames.mjs "$out/coalescing.jsonl" --coalescing --include-offscreen --candidate "$pkg"
  bun scripts/bench-pane-frames.mjs "$out/rates.jsonl" --rates --include-offscreen --candidate "$pkg"
  bun scripts/bench-peers.mjs "$out" --include-offscreen --candidate "$pkg" --only capture,program,program-firefox,program-webkit
  bun scripts/check-peers.mjs "$out" --include-offscreen --candidate "$pkg" --only capture,program,program-firefox,program-webkit
  for engine in chromium firefox webkit; do
    bun scripts/bench-pane-frames.mjs "$out/replies-$engine.jsonl" --replies "$engine" --include-offscreen --candidate "$pkg"
  done
  bun scripts/bench-pane-frames.mjs "$out/frames.jsonl" --include-offscreen --candidate "$pkg"
  bun scripts/bench-pane-frames.mjs "$out/streams.jsonl" --streams --include-offscreen --candidate "$pkg"
  bun scripts/bench-pane-frames.mjs "$out/draw.jsonl" --draw --include-offscreen --candidate "$pkg"
  bun scripts/bench-pane-frames.mjs "$out/cpu.jsonl" --cpu --include-offscreen --candidate "$pkg"
  bun scripts/bench-pane-frames.mjs "$out/host.jsonl" --host --include-offscreen --candidate "$pkg"
  bun scripts/bench-pane-frames.mjs "$out/surfaces.jsonl" --surfaces --include-offscreen --candidate "$pkg"
  for engine in firefox chromium webkit; do
    bun scripts/bench-pane-frames.mjs "$out/copies-$engine.jsonl" --copies "$engine" --include-offscreen --candidate "$pkg"
  done
)
git worktree remove "$work/src"
bun scripts/report-panes.mjs "$out" --candidate "$pkg"
```

Add `--latest` to `scripts/bench-peers.mjs` to check that the peer pins
still match npm's latest tags. Omit that flag to reproduce a historical run
after a peer releases a newer version. For a shorter harness check, use
`--smoke` on each recorder and `scripts/check-peers.mjs` with the same
`--candidate`, `--include-offscreen`, `--only` and `--smoke` options. Smoke
samples cannot create publication tables.

`bun scripts/report-panes.mjs` rebuilds the results from the included gzip
recordings. Use `--readme` for the highlights, `--rates` for the table of
stream rates in this guide, `--plot` and `--offscreen` for
the two paired charts or `--html` for the script-free interactive page.
Open `index.html` in this
directory to explore the measurements offline. The [build record](build.json)
lists SHA-256 digests for the manifest and each compressed file.
`bun run check:benchmarks` verifies these files, replays the checks and
compares the generated tables, both charts and page to the published results.
