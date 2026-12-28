# ADR-051 · Offer OffscreenCanvas for WebGL2 output

**Implemented on the development branch · 2026-12-28**

Extends [queued output](047-queued-output-and-canvas.md) and
[WebGL2 with several streaming terminals](050-webgl2-streaming-panes.md).

## What prompted this change

With six busy neighbors, a key could reach a program promptly and the program
could answer immediately, yet Chrome took much of a frame to deliver the
response to the terminal. A faster parser has no bytes to work on during
that interval. A successful draw in a neighboring pane can also satisfy a
browser's next-paint metric while the active pane still shows the old answer.

Chromium's [input deferral policy](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/docs/speed/metrics_changelog/2025_01_inp.md)
can postpone eligible work after keyboard input when the page has a frame
pending. The [trace experiment](../benchmarks/webgl2-panes/results.md#separate-chrome-traces)
measures the policy, socket delivery and the next matching capture, and repeats
the sessions with the policy disabled. The main measurements always use the
normal browser settings. Other engines need their own measurements.

The [HTML standard](https://html.spec.whatwg.org/multipage/canvas.html#the-offscreencanvas-interface)
allows a browser to update the display from an OffscreenCanvas independently of
some steps in the window rendering loop. Chromium 159 has a
[dispatcher for damage to that surface](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/core/offscreencanvas/offscreen_canvas.cc#L771-L849).
We can submit the output there without always requesting a window animation
callback. The standard makes no promise about when the result becomes visible.

In exploratory runs, an earlier foreground draw on a direct canvas still left
the wait for delivery. Transferring the surface while requesting the same
window callbacks also left the wait. A clock in a worker could move it at the
cost of older images in the other panes. That led us to try a transferred
surface and a single submission after the normal output task, then measure
**all seven** images. A host can keep a callback pending on its own. The
[host animation control](../benchmarks/webgl2-panes/results.md#which-panes-need-the-option)
tests that dependency and varies which terminals use the option.

## Decision

Offer `new Terminal({ offscreenCanvas: true })` in the browser entry.
Keep the default `false`. Transfer changes what an application can read
from its HTML canvas, when it can observe a render event relative to its
own callbacks, and when a screenshot can see the submitted pixels.
The [usage guide](../getting-started.md#stream-several-visible-panes)
shows how to check what the browser actually selected.

### Keep one owner for each surface

The [factory](../../packages/ghostty-vt-js/src/browser-terminal/gpu/create-renderer.ts)
sizes the HTML element before [transferring control](https://html.spec.whatwg.org/multipage/canvas.html#dom-canvas-transfercontroltooffscreen).
The element stays in the document. It owns CSS placement and hit testing.
The transferred canvas owns bitmap dimensions, the WebGL2 context and
context events. `getCanvas()` still returns the element.
`renderer.offscreenCanvas` identifies a successful transfer. The renderer
owns both objects, including cleanup. Do not resize either from the host.

After transfer the element is a placeholder. [Assigning its width or height](https://html.spec.whatwg.org/multipage/canvas.html#attr-canvas-width)
can throw. If acquisition fails after an attempted transfer, retire the
surface and try ordinary WebGL2 on a fresh element, then Canvas 2D. Explicit
Canvas never probes WebGL2. Losing an acquired context follows the existing
recovery policy. In `auto` mode replace the element and switch to Canvas.
In `gpu` mode keep the surface for restoration and report a timeout if needed.

### Keep one terminal and one writer

Parsing, effects, input, geometry, snapshots and WebGL2 drawing stay on the
same thread. A write still copies the caller's bytes and joins the ordered
queue. A host can recycle that buffer immediately. A program can receive its
reply while a synchronized update holds the image. No branch depends on
which listeners the application registered.

[OffscreenFrames](../../packages/ghostty-vt-js/src/browser-terminal/gpu/offscreen-frames.ts)
tells the [terminal](../../packages/ghostty-vt-js/src/browser-terminal/terminal.ts)
whether its surface can accept a submission after the writer runs. For eligible
live output the terminal queues a single [microtask](https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#microtask-queuing)
after parsing. The current drain and its completion callbacks finish first.
A microtask runs before the event loop can accept more work. Never use it
to poll for bytes or drive a loop. The writer keeps its task budget.

Use document time to combine repeated submissions. **Allow one revision
at the same document time.** After a submission and its revision, new
writes with that timestamp reserve the ordinary window callback. A
missing or non-finite timestamp also takes the window path. Checking the
clock at enqueue does not spend a slot. Only a submission advances it.

This choice matters when data arrives twice between display updates.
In testing, a single submission per timestamp could keep a window
callback pending for the entire stream. The program’s next output
then waited for delivery after a key. A later display opportunity could
also miss the newest available log entry. A second submission gives
the browser that entry. The [coalescing control](../benchmarks/webgl2-panes/results.md#what-did-the-second-submission-cost)
measures how often this opportunity arose, which path was taken and
how much work reached WebGL2. At high rates the extra submission can
approximately double vertex traffic. The renderer still combines longer
bursts. The application needs no refresh rate setting.

The browser chooses [rendering opportunities](https://html.spec.whatwg.org/multipage/webappapis.html#rendering-opportunity).
In Chromium the [canvas dispatcher](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/platform/graphics/canvas_resource_dispatcher.cc#L243-L284)
can skip one when a deadline has passed or too many frames are pending.
A submission cannot force display. The two submissions are a local
scheduling decision. They say nothing about how many images a browser
queues internally.

Reserve the display path when the write is queued so a host overlay
requested immediately afterwards can see the parsed state. A microtask
must leave an independently registered window callback intact. Recheck
the pane at submission, including after calling listeners. Disposal
retires any pending submission.

Choose the clock when the host queues the output. An earlier implementation
checked again when parsing completed. Opening search in between could put
the terminal behind a host overlay, even though the writer had completed
in time. The overlay read an empty row. The reservation follows the terminal
through the rest of the queued output, including cooperative yields and a
replacement renderer. Starting search or composition later can join that
submission. Future writes while either is active use the window callback.

An ordered resize or program boundary can be the last item in the queue.
That action has no output to parse. Counting it as output could keep a
reservation alive for the next burst. The [queue](../../packages/ghostty-vt-js/src/browser-terminal/write-buffer.ts)
tracks pending control actions separately. This keeps the decision constant
time even in a long burst.

Document time is only a hint. [Chromium can advance it between tasks](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/core/animation/animation_clock.cc#L49-L84)
even when it has yet to present a new image. Keep the ordinary animation
path for user interface changes, history, search and composition. Use the
same hold, timeout, damage and retry decisions for all submissions.
`onRender` reports which rows the renderer submitted. It cannot tell when
the compositor displayed those pixels.

## How to check

- The [scheduler tests](../../packages/ghostty-vt-js/test/render-scheduler.test.ts)
  check reply order, callbacks, host overlays, synchronized output and
  disposal during a drain.
- [Browser checks](../../scripts/check-offscreen.mjs) exercise real transfers,
  WebGL2 loss and restoration, an unavailable context, hide and reveal,
  fractional scale, selection, composition and resize. Compare every pixel
  with direct WebGL2 and check that an idle pane requests no more frames.
- [Seven concurrent terminals](../../scripts/check-offscreen-streams.mjs)
  receive split UTF-8, immediate reuse of the sender's bytes, synchronized
  updates and queries, including in a temporarily hidden pane. Compare all
  672 replies per mode, the final lines, each GPU buffer and the visible
  markers. In Firefox at a device pixel ratio of 1.25, the middle row of
  direct canvases could look slightly different from its GPU buffers after
  composition. Record the difference. Align the same seven hosts at one
  vertical position without writing again and require exact screenshot equality.
- In WebKit on the test host, the first capture after a resize could contain
  old pixels even when both drawing buffers matched. A later capture matched
  exactly with no new paint. The [WebKit placeholder implementation](https://github.com/WebKit/WebKit/blob/146ee17de3357dd410c350733c9928c94a75cf0a/Source/WebCore/html/canvas/PlaceholderRenderingContext.cpp#L170-L215)
  illustrates how the displayed layer and placeholder updates can proceed
  separately. It does not identify the cause in a particular browser build.
  Allow up to four snapshots in the correctness test. Keep every miss and
  the actual time of the first matching image in the latency experiment.
- Before considering a default change, check other GPUs, animated hosts,
  the complete reply path, freshness of all six streams, CPU and long tails.
  Applications that need a context on the element itself must retain a
  direct surface.
