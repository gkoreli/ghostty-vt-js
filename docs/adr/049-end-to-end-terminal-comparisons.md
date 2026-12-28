# ADR-049 · End-to-end terminal comparisons

**Accepted 2026-12-27**

## Why

A host can own its input again, a program can receive a cursor report, and the browser
can still be waiting to show the result. In the [WebGL2 investigation](../benchmarks/1.18.0/webgl/README.md)
an earlier render event coincided with _more_ time inside renderer methods. An observer
that waits for the previous reply before sending the next key can also hide queue growth.
Each endpoint answers a different question.

We need measurements a host can reproduce without depending on one renderer's definition
of a completed frame. The engineering tests for [input ownership](048-input-views-and-reply-delivery.md)
and [render scheduling](047-queued-output-and-canvas.md) remain useful for locating costs.

## Decisions

### Compare the packages an application can install

Use the stable npm `latest` tags on the measurement date. Pin the versions, SHA-512
archive integrities and actual browser assets. Keep the default configurations of
VT.js, xterm.js, ghostty-web and wterm together. Report optional renderer choices
separately and check their actual backends. The same terminal at two releases belongs
in its release history. A duplicate of the identical VT.js build measures variation
in this experiment and never enters the product rankings.

Count the minified JavaScript and required stylesheets and engine files. Count embedded
engines once. Report asset bytes separately from opening the terminal over local HTTP.
Give each terminal the same grid, nominal font, cursor setting and history request.
Record actual history and surface geometry since libraries implement these differently.

### Follow the transaction to its consumer

- **A program waiting for an answer.** Send a [browser key](https://playwright.dev/docs/api/class-keyboard)
  to a focused terminal. Require a trusted event and the expected input byte. Forward
  it through a loopback WebSocket and a [raw pseudoterminal](https://bun.com/docs/runtime/child-process#pseudo-terminals-pty)
  to a foreground process with echo disabled. The process writes the response and a
  [cursor request](https://ghostty.org/docs/vt/csi/dsr). The timer ends when the
  controller receives confirmation that the process read the correct answer.
  Give each transaction a distinct queried position so a late duplicate cannot
  substitute for a missing answer. Restore the final cursor after the query.
- **A person looking for output.** In a separate pass, omit the query. Encode a unique
  marker using terminal background cells. End the timer on receipt of the first
  [captured page frame](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-startScreencast)
  with that marker. Timestamp the frame in the same controller that initiated the input,
  acknowledge immediately, and decode the PNGs after capture. Include transport and
  encoding overhead. Capture can perturb drawing or omit intermediate frames.
  Count all scheduled responses in coverage and deadline fractions. Show latency for
  observed markers alongside coverage. A missing capture says nothing by itself about
  physical presentation. [Event Timing](https://www.w3.org/TR/event-timing/) alone
  cannot identify the later pixels of an asynchronous PTY response.
- **An application calling a browser API.** Time the public byte writes through the
  cursor reply on the page clock. Record the return time too. Use normal writes with
  no completion callbacks, no renderer hooks and no capture. Target eight points in
  the measured frame interval. Retain the actual arrival offsets and keep each browser
  separate. The [rendering opportunities](https://html.spec.whatwg.org/multipage/webappapis.html#update-the-rendering)
  can differ even on one machine. Check a second path with no retained history
  on the alternate screen. Check intermediate rows and synchronized holds in an
  untimed replay, since a correct last row alone cannot establish either.
- **An agent consuming output.** Run each library in its own Node or Bun process.
  Measure writing a fixed corpus through actual completion, then separate tasks from
  a screen change through an owned UTF-8 answer. Check the exact bytes and cursor.
  Use the library's public interface for the result, including any required
  serialization. Separate the cost of many populated terminals from operation timings.
  Check creation after disposal independently of the clean-instance timings.

Use fixed deadlines for input within each scenario. Record launch lateness. For the
background tests send output at a fixed rate independently of the observed terminal.
Check actual delivery against keydown timestamps on the browser clock and the
last update in every pane. Use finite workloads, a bounded local bridge
and explicit byte accounting. Reject lost input and transport overflow. A real
unbounded producer needs [flow control](https://xtermjs.org/docs/guides/flowcontrol/).
Keep the same message boundaries for all implementations regardless of operating
system PTY read sizes.

### Check whether the measurement changes the answer

A status marker costs hundreds of bytes and a cursor query can change scheduling.
Add a separate capture control in Chrome where a PTY simply returns one space
per keystroke. Set a background color once before any keys so each new space
can be identified in the captured image. The one-byte control needs no marker
or query in its timed path. A single image can confirm several cells.

Run the program round trip on Chrome, Firefox and WebKit. Browser automation
can contribute different delays to each, so compare libraries within a browser.
Use Chrome for the separate capture and task counters. The same capture
protocol is unavailable on the other two.

An [xterm.js scheduling decision](https://github.com/xtermjs/xterm.js/blob/6.0.0/src/common/input/WriteBuffer.ts#L103-L126)
depends on recent user input. In an untimed control, check when the browser
application forwards a correct cursor report. Vary only whether the writes
follow a real browser key and whether the query shares the first write.
Use the identical response bytes and a drained terminal each time. This
establishes which calls can reply before returning. It cannot apportion
elapsed time to that behavior.

### Follow up on incomplete image capture

In the first image blocks the screencast sometimes omitted a command's
final marker even with roughly 211 ms between commands. Restricting the
analysis to the images we received can favor a terminal with more omissions.
Keep both the original results and the fraction captured. Also report
nearest-rank times against **all** issued inputs. For example, when 118 of
128 answers arrive, there is no time at which capture reached 95%.

Run a separate control with the same commands and bytes. Request an explicit
[surface screenshot](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-captureScreenshot)
125 ms after launching each command and before issuing the next. Count
which markers arrived on the screencast before the request and which appear
in the requested image. A request itself can [trigger compositor work](https://github.com/chromium/chromium/blob/main/components/viz/service/frame_sinks/compositor_frame_sink_support.cc).
That later image can establish the state at inspection only.

Repeat the control with motion outside the terminal. Compare a fixed square
and an animated square in separate pages, alternating their order. Verify
its position in the images. [Chromium's capturer](https://github.com/chromium/chromium/blob/main/components/viz/service/frame_sinks/video_capture/frame_sink_video_capturer_impl.cc)
decides whether to sample a compositor update and when to retry. Continuing
damage can offer further opportunities to capture a completed update.
This control can also affect scheduling. Keep its results separate from
the timings and do not infer physical visibility from either observation.

### When a page falls behind the offered load

A Firefox preflight completed all program replies, but some key events
arrived after the finite output stream ended. An average over those keys
would claim load that was absent. Extending the stream just for one
library would change both the amount of work and the comparison.

Keep the identical finite schedule, all raw results and explicit counts
of blocks where the load spanned the input. If any block fails that check,
withhold the entire affected browser, configuration and workload from the
timed comparison, including its pairwise differences. Do not select only
the blocks that kept up. Require the recording and the offline check to
agree on each failed condition. All bytes, key events, replies, final
screens and message boundaries still have to pass.

### Locate the delay with multiple panes

In the first Chrome capture cycle, the foreground terminal could have a
slower captured response beside six active neighbors despite lower main-thread
task time in a separate window. A task counter does not locate the delay.
Use the same VT.js root import in all panes and vary the foreground and
neighbor renderer settings independently. Cross those four combinations
with capture off and on in the same balanced design.

Time the trusted keydown, arrival of the status message and first `onRender`
covering its verified marker on the browser clock. Keep the controller's
capture timer separate. This control adds a render listener. It can identify
which renderer choices a delay follows and whether the application has
already received its event. It cannot identify a particular driver, GPU
command or display time.

In that control the all-WebGL2 layout reached the render event at about
the same time as the mixed layouts but took longer to appear in captured
images. Check two narrower possibilities. First vary how many of the six
neighbors use WebGL2, holding all seven panes and their traffic fixed.
Then keep all seven on WebGL2 and vary whether the foreground and neighbor
contexts include an alpha channel. [MDN documents a platform-specific
cost for opaque contexts](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices#avoid_alphafalse_which_can_be_expensive).
Use the public theme setting at creation and make every theme opaque before
input. Verify actual attributes and compare the complete settled images
of the four all-WebGL2 arrangements. This is a diagnostic of one workload.
Keep it out of the default rankings.

### Separate timing variation from broken work

Use [blocks](https://www.itl.nist.gov/div898/handbook/pri/section3/pri332.htm) so each
setup experiences different positions and predecessors. A browser cycle uses all
eight rows of a balanced Williams design. Repeat with a second seed and a fresh
browser in each block. Run one timed job at a time. Report sample counts, medians
and nearest-rank 95th percentiles. For paired timing contrasts take within-block
differences at matching workload positions, summarize each block and show how
the results vary across blocks. Use whole blocks for uncertainty, since samples
in a page share runtime state. See [Kalibera and Jones on levels of repetition](https://kar.kent.ac.uk/33611/).

For captured output, monitor 33.33 ms as a fixed two-frame budget at 60 Hz.
This threshold helps compare results and cannot predict what a person will notice. With a 120 Hz
source a browser running at 60 Hz can combine updates. Count the distinct
statuses observed and verify the last one. Avoid interpreting that fraction as
physical frames per second. Treat small differences comparable to the
identical-build control or differences that reverse across runs as unresolved.

### Reuse completed measurements · 2026-12-28

A peer release can change one engine between an investigation and publication.
For 1.19.0, wterm 0.6.2 changed its WebAssembly and browser code. The VT.js
release carried the same measured JavaScript, declarations and engine as the
candidate. This called for new evidence about wterm and a file comparison for
VT.js. Repeating the original graphics diagnostics would answer questions
that already had direct measurements.

- Recompute tables and charts offline. Given the same recordings, the inputs,
  checks and displayed statistics must be reproducible. A new live trial adds
  observations. Scheduling, browser load and garbage collection can change times.
- Keep package identities, workloads, browser versions, surface checks, trial
  order and sample counts with each dataset. A metadata change alone need
  not invalidate unchanged executable files. Check the files actually used,
  including the compiled browser assets, before linking a result to a release.
- A repeat invocation on the same output verifies complete matching cycles
  and skips their visits. It must stop on an incomplete or inconsistent file
  without overwriting it. Use a new output directory for a deliberate repeat.
  Preview new visits with `--plan`.
- For one changed peer, compare both its renderer configurations and both
  VT.js surfaces in a smaller balanced design. Keep the same workload and
  verification. Keep results separate from the original comparison. Pair
  observations only within the same block. A narrower comparison cannot
  establish a new ranking against peers that did not run in it.

The [release report](../benchmarks/1.19.0.md) identifies the original
recordings and the follow-up. The [archive](../benchmarks/terminals.md)
keeps the earlier package versions, even when a later measurement exists.

### Publication

Archive the inputs and deterministic recipe, raw times, conditions, observed
marker colors, failures and aggregate calculations. Publish limitations and
regressions beside wins. Check the recorded work, output and chart values
offline. Never gate a release on the timing order. Keep release-specific
measurements available even when the current comparison changes.
