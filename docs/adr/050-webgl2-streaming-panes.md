# ADR-050 · WebGL2 with several streaming terminals

**Accepted 2026-12-27**

## Why

A person typing in one pane should see its answer promptly while the other panes
keep updating. The [published terminal study](../benchmarks/terminals/results.md#a-foreground-terminal-with-six-streaming-neighbors)
found a delay with seven WebGL2 terminals. Changing either the foreground or its
neighbors to Canvas reduced the captured median by about 11 ms. The time to the
matching `onRender` event moved by less than a millisecond. Optimizing the parser
alone could easily miss that problem.

A session has several meaningful completion points. The PTY can receive a reply
while an image waits for a rendering opportunity. The browser can also keep
showing a completed image while another one waits to be drawn. Keep the separate
clocks and correctness checks in [ADR-049](049-end-to-end-terminal-comparisons.md).

## What led to the decision

- [xterm.js 6.0.0](https://github.com/xtermjs/xterm.js/blob/f447274f430fd22513f6adbf9862d19524471c04/addons/addon-webgl/src/WebglRenderer.ts#L79-L90)
  uses a WebGL2 context per terminal. Its [glyph renderer](https://github.com/xtermjs/xterm.js/blob/f447274f430fd22513f6adbf9862d19524471c04/addons/addon-webgl/src/GlyphRenderer.ts#L355-L368)
  submits instanced quads. Terminals with the same configuration can share a
  [glyph atlas](https://github.com/xtermjs/xterm.js/blob/f447274f430fd22513f6adbf9862d19524471c04/addons/addon-webgl/src/CharAtlasCache.ts#L58-L67).
  Its [writer](https://github.com/xtermjs/xterm.js/blob/f447274f430fd22513f6adbf9862d19524471c04/src/common/input/WriteBuffer.ts#L103-L126)
  can parse the first write to an empty queue inline after user input.
- [wterm 0.6.1](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/gpu-renderer.ts#L293-L336)
  draws tiles into a shared offscreen WebGL2 surface. A resize observer
  [batches the copies to visible canvases](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/gpu-renderer.ts#L406-L433). It shares an [animation callback](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/wterm.ts#L1312-L1352)
  and [limits input positioning](https://github.com/vercel-labs/wterm/blob/v0.6.1/packages/@wterm/dom/src/input.ts#L301-L312)
  on desktop. The [copy timing test](../benchmarks/webgl2-panes/results.md#how-long-did-the-shared-webgl2-copies-take)
  found a substantial wait in Firefox on the recorded Mac. A shared context
  would also couple the recovery of independent panes.
- In slow Chrome 159 traces, opening six terminals spanned multiple frame
  deadlines. Some first writes parsed before the first animation callback and
  others after it. The first resize notifications then scheduled another layout
  and paint of surfaces that already had the right dimensions. Later compositor
  activations could wait nearly a refresh interval for a draw throughout the run.
  Other launches of the same build drew promptly.
- Chromium describes this trade between throughput and latency in its
  [compositor guide](https://chromium.googlesource.com/chromium/src/+/main/docs/how_cc_works.md).
  The [scheduler](https://github.com/chromium/chromium/blob/159.0.8154.113/cc/scheduler/scheduler_state_machine.cc#L1298-L1311)
  can reach a deadline with a commit or a tree still pending. Removing identical
  resize work or letting the page settle before streaming each avoided the
  persistent delay in controlled trials. Reducing the canvas area and flushing
  WebGL commands explicitly both left slow launches. This evidence supports
  removing redundant work. It cannot assign every slow draw to a specific GPU operation.

## Decisions

### Reconcile the surface once

`TerminalGeometry` owns the decided canvas dimensions. Use them before acquiring
the WebGL2 context. Pass that context to the renderer. The [resize observer specification](https://www.w3.org/TR/resize-observer/)
requires an initial observation for a rendered box with area. Compare the exact
box against the one already applied, including fractional changes that leave the
grid size alone. Remember a new box only after layout succeeds. Cancel pending
layout if the box returns to the applied size.
Forget the applied box on suspension. A pane restored at its previous size still
needs a new canvas and a complete image.

Queue both shader programs before asking for their link status, following the
[WebGL recommendations](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices#compile_shaders_and_link_programs_in_parallel).
A failed link collects the corresponding shader logs. Free the temporary shaders
and release partially created resources on failure. The first paint and context
restoration still have a definite success or failure. Polling a parallel compile
extension would add a new pending state to both paths.

### Reuse rows only when the visible state permits it

Ghostty updates [cursor metadata](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/render.zig#L1033-L1047)
independently of cell damage. Keep the last submitted position, visibility and
color by value. A clean live screen can still need a new cursor. A cursor in its
blink-off phase still interrupts ligatures. A view into history has no cursor.

Both renderers match [ligatures](036-ligatures-by-joined-runs.md) in their existing
row walk. Match narrow code points before resolving paint. At the first matching
column, use the configured sequence and its cell count. Continue painting each
cell’s background and decorations. Empty cells can still show fills, a selection,
a search hit, an underline or a link. Test the fast path against a full rebuild.

Each visible frame and each key that clears a selection asks the engine
for its [tracked endpoints](031-selection-search-paste-from-the-engine.md).
Use `VtTerminal.getSelectionRange()` for that read. Keep the two native
selections and one coordinate in distinct slots of the terminal's existing
scratch buffer. Return the endpoint values before releasing it. A nested
read borrows elsewhere. The [resource test](../../packages/ghostty-vt-js/test/resource-lifetime.test.ts)
checks 120 reads on six terminals, including with text selected. All 720
queries still reach Ghostty and no new WebAssembly allocation is needed
after warmup. The test also grows memory during a read. Caching the range
would miss an engine change when a program scrolls or swaps screens.

A hidden cursor in an unfocused terminal can move on every packet. Leave the
invisible input in place until focus returns. Synchronize it on focus, on
composition and whenever the cursor is visible. A local context menu borrows
the input at the pointer position until the menu closes. Copy, paste and a
resumed composition can release it without a click or a keydown. Test a focus
change between frames, a moving preedit and a write during the menu. This refines the
[candidate-window rule](032-input-widths-reattach-by-ghosttys-rules.md).

### Allocate texture pages when glyphs arrive

Keep one scratch canvas and 2D context per rasterizer. The [canvas sizing rules](https://html.spec.whatwg.org/multipage/canvas.html#concept-canvas-set-bitmap-dimensions)
reset drawing state even on a same-size assignment. Change only the dimension
that differs, clear the image and reapply the text state. Retain the second
color probe. A glyph drawn in white could be a tintable mask or a white emoji.
Prepare a replacement font before disposing the previous atlas. Its page size
already respects the device limit, so a font change during context loss does
not need to query the graphics process.

Keep each terminal’s glyph atlas independent. Track which pages are pinned on
the pages themselves. A clean row can still reference any of those pages.
[Immutable texture storage](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/texStorage3D)
starts on demand. Use one layer if it will hold the first upload. If more layers
are needed, allocate the configured capacity once. Preserve the first page with
a temporary [read framebuffer](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/framebufferTextureLayer)
and a [GPU copy](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/copyTexSubImage3D).
If the copy fails, rebuild every row from the same frame.

An [allocation error](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/getError)
can arrive without an exception. Check storage before publishing its capacity
or deleting the old texture. If storage fails, discard the uncommitted texture
and invalidate the placements. Leave damage pending, restore the live viewport
and schedule one retry. Two consecutive failures switch `auto` to Canvas. An
explicit `gpu` terminal reports `glyph-storage` through `onRendererFailure` once.
A later invalidation can try again. Browser context loss keeps its own fallback
and watchdog. A rejected allocation produces no completed render event.

For the default 512 × 512 RGBA8 atlas, a single layer requests 1 MiB. The full
array requests 4 MiB. Growth can briefly hold both. A page with a large
alphabet can still use the whole array. Limit [synchronous checks](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices#avoid_blocking_api_calls_in_production)
to allocation and copying. Test transparent RGB, colored glyphs, padding,
recycling, growth, insufficient storage, failed copies and context loss.

### Send the glyph rectangle once

Every destination glyph uses the same extent as its cropped bitmap. Keep
the destination's full floating-point position so negative bearings and
large coordinates survive. Both the origin and extent within an atlas page
fit in pairs of 16-bit integers because a page has at most 4096 texels on
each axis. Send these two words, color and page metadata as one
[integer vertex attribute](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/vertexAttribIPointer).
The vertex shader uses [textureSize](https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf#page=106)
to normalize the sampling coordinates. A glyph occupies 24 bytes, including
its position. Keep the layout test independent of the shader. Also read the
actual pixels and measure the data given to WebGL.

### Keep the entire image when the alphabet changes

An atlas can outlive thousands of screens in a streaming pane. Key each
placement once, with the same numeric key for a single code point whether it
came from a cell or a string. A page knows exactly which entries to evict.
Clusters keep their full text, font style and width. A rasterized space can
have ink in a custom font. Confirmed blanks consume no texture space, so page
recycling alone cannot bound their keys. Keep at most 512 recent misses and
skip miss keys longer than 128 UTF-16 code units. Forgetting a miss costs one
future rasterization. Reusing the wrong glyph would change the screen.

For example, two full pages can hold four letters each. A new screen needs
one letter from each page plus a ninth letter. Both pages are pinned, even
though all three letters fit on one fresh page. Repack from the current
snapshot whenever no page can be recycled. When even the fresh packing
overflows, [submit a batch](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices#batch_draw_calls)
before recycling a page. Preserve the order of overhanging glyphs. Paint all
backgrounds first and all decorations and the cursor last. A split image can
stay on screen. Its next edit must rebuild the placements, including clean
rows whose texture slots have been reused.

An interrupted second batch can otherwise leave just the backgrounds and
the first glyphs on the canvas. First try a fresh packing before touching
the visible image. If the live frame needs multiple batches, stage them in
a temporary RGBA8 renderbuffer. Check the framebuffer and
[blit the completed image](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/blitFramebuffer)
to the canvas. Release both handles on success or failure. This path adds
four bytes per drawing-buffer pixel and a copy for the duration of the draw.
Ordinary single-batch frames have neither cost.

An earlier batch can leave a GL error just as a later scratch read throws.
One interruption then looks like two failures if the next allocation picks
up the old flag. Check the [WebGL error state](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/getError)
even on the exceptional exit from staging. Drain every flag at that boundary.
Preserve programming errors instead of classifying them as storage pressure.
Test both orders of simultaneous flags and verify that a successful retry
still presents a complete image.

A single glyph larger than a page follows the storage failure path. A
[lost scratch canvas](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/isContextLost)
can return transparent pixels. Check it after each readback where supported,
including the second color probe. The [WebGL loss event](https://registry.khronos.org/webgl/specs/latest/1.0/#CONTEXT_LOST)
arrives asynchronously. Check the context after drawing before acknowledging
the frame. Exercise loss during page growth and compare all RGBA bytes with
a roomy atlas, including an edit to a single row after a split. Interrupt
the second batch after the first actual draw. The last image must survive,
and a retry without another write must paint the complete new image.

### Keep input and display scheduling independent

For the default surface keep [queued writes](047-queued-output-and-canvas.md), the reserved animation
callback, synchronized output and per-pane context recovery. Experiments with
prioritized tasks and microtasks changed startup timing. The identical-box fix
addressed the redundant work without changing callback order or the cooperative
parser budget. Never slow a neighbor, change its backend, invent a local echo
or use the presence of a listener to choose another scheduling path.
The [OffscreenCanvas option](051-offscreen-webgl2.md) gives output a
separate submission path on a transferred WebGL2 surface.

The writer cannot choose a task until the socket delivers output. A
[MessageChannel](https://html.spec.whatwg.org/multipage/web-messaging.html#channel-messaging)
gives a port its own message queue. A browser with
[prioritized scheduling](https://developer.mozilla.org/en-US/docs/Web/API/Scheduler/postTask)
can give a new task user-visible or user-blocking priority. Both choices
still leave the preceding wait for the socket. In local trials we changed
only the first wakeup of an idle visible queue and verified that all seven
panes used the requested path. Neither alternative consistently shortened
the time until the program confirmed a reply. Keep the visible timer and
the message-based wakeup for hidden pages. Parsing the first response
inline would also let a reply listener run before `write` returned.

In a [separate control](../../scripts/peers/draw-order.mjs), the
same packed renderer can submit a draw as soon as a status has parsed. Check
for the WebGL call inside that interval and then check when the matching image
arrived. In local trials, an earlier call gave the graphics process more time
before a presentation opportunity without reliably moving the image forward.
Keep the host's overlay ordering and the synchronized output contract.

Chrome can [defer tasks after keyboard input](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/common/features.cc#L450-L481)
when a frame is [already pending](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/platform/widget/input/main_thread_event_queue.cc#L236-L246).
The [scheduler](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/platform/scheduler/main_thread/main_thread_scheduler_impl.cc#L2834-L2856)
can hold [eligible queues](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/platform/scheduler/main_thread/main_thread_scheduler_impl.cc#L2110-L2156)
until the main frame task finishes.

The [WebSocket channel](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/modules/websockets/websocket_channel_impl.cc#L265-L282)
uses the networking task runner to watch for readable data. When Chrome
[chooses a queue](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/platform/scheduler/main_thread/frame_scheduler_impl.cc#L682-L688)
its [default policy](https://github.com/chromium/chromium/blob/159.0.8154.113/third_party/blink/renderer/platform/scheduler/main_thread/frame_scheduler_impl.cc#L1441-L1495)
allows it to defer networking for rendering. This can leave the terminal
waiting for input even after a program has sent its answer. Record the
scheduler state and message receipt in the same trace. Check the effect
of disabling that policy in a separate diagnostic. Use ordinary browser
settings for all product comparisons.

Chromium introduced this policy to [shorten the delay to the next paint](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/docs/speed/metrics_changelog/2025_01_inp.md).
The next paint can contain six fresh progress bars while the program’s answer
is still in transit. Check the matching foreground marker even if the browser
reports a prompt paint. Asking for a [desynchronized canvas](https://developer.chrome.com/blog/desynchronized)
permits tearing and gives no guarantee about WebSocket delivery. Keep the
composited surface so the terminal and its overlays can present together.

The [host experiment](../benchmarks/webgl2-panes/README.md#does-it-help-to-put-the-neighbors-in-a-separate-process)
holds the window, two sockets and six active neighbors constant. Chrome may
place a cross-site child in another renderer process. Record which process
ran each document, compare the foreground and the freshness of all six panes
and include every missed image. A terminal library should leave site boundaries
to the host. It cannot assume that a different port gets a different process.

## How to check

The [pane study](../benchmarks/webgl2-panes/README.md) records the packed build,
peers, environment, workload and replay checks. Check the matching image, program
reply, coverage, work in the other panes and main-thread time together. A frame
event or a driver trace alone cannot establish visible latency. Recheck on more
hardware before changing the renderer default.
