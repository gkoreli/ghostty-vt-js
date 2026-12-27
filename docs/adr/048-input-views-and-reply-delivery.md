# ADR-048 · Keep input extents stable and give each reply listener its own bytes

**Implemented in 1.18.0 · 2026-12-27**

Extends [observation independence](044-observation-independence.md),
[terminal working memory](045-terminal-working-memory.md) and
[queued output and Canvas](047-queued-output-and-canvas.md).

## Why

Two applications running the same Ghostty WebAssembly can answer a cursor query at
different times. The [1.18.0 measurements](../benchmarks/1.18.0.md#cursor-replies)
put a query after a burst of output. The reply has to describe the cursor after every
preceding byte. A host also needs to reuse its input buffer and let several observers
record a reply independently.

We found two ways for a synchronous write to consume extra bytes. A typed array
subclass can report a longer `length` than `set` actually copies. After staging `1234567`,
the next three bytes `ABC` could then print `ABC4567`. A clipboard decision could also
grow a length-tracking view while parsing its last window. The next loop iteration
would feed the newly appended bytes as if the caller had supplied them at entry.

We also reproduced the opposite failure. A low-level caller supplied a view into
the terminal's memory. Preserving a selection allocated scratch space and grew
that memory before the parser could copy the input. The host saw a write notification
even though the text and cursor query never reached Ghostty.

## One extent for a logical write

Use the [intrinsic typed-array accessors](https://tc39.es/ecma262/multipage/indexed-collections.html#sec-get-%typedarray%.prototype.length)
for length and backing storage. The [typed-array copy algorithm](https://tc39.es/ecma262/multipage/indexed-collections.html#sec-settypedarrayfromtypedarray)
uses internal slots. Our [shared reader](../../packages/ghostty-vt-js/src/domain/bytes.ts)
follows the same rule, including for views with shadowed properties. Hold the accepted
extent through the final engine call. Count strings in UTF-16 units and advance by
the units that [`encodeInto` consumed](https://developer.mozilla.org/en-US/docs/Web/API/TextEncoder/encodeInto).

The browser queue owns every byte before returning. A synchronous writer can stage
one ordinary window directly. It first copies a source in the instance's own memory,
a shared or foreign backing store, or an externally owned input spanning multiple
windows. These protect the unread tail if an allocation detaches the buffer or an
effect transfers it. A shared-memory snapshot still requires the producer to
synchronize concurrent edits to the contents.

The input owner takes the snapshot before any selection work. Only a nonempty
write prepares the selection and invalidates cached rows. The [core](../../packages/ghostty-vt-js/src/headless/core.ts)
uses the parser's acceptance result for activity notifications. Re-reading the
caller's array after the write could miss a successful write if an effect
transferred its backing store.

The [input window](../../packages/ghostty-vt-js/src/wasm/terminal.ts) reuses a bounded
byte view only while buffer identity, offset and capacity match. A shell observer
reserves a stop record at the start. Enabling it moves the writable area even if the
memory stays put. Check the buffer again after the column query, which may itself
grow memory. Ghostty's [WebAssembly example](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/wasm.h#L44-L64)
and the [memory growth contract](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Memory/grow)
explain why caching a view without checking it is unsafe.

For ordinary byte views, `TypedArray.set` can use a [native memory copy](https://github.com/v8/v8/blob/main/src/builtins/typed-array-set.tq#L241-L294)
in V8. A JavaScript loop buys no additional ownership guarantees.
[Transferring the source](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/ArrayBuffer/transfer)
would detach the caller's other views. Reading a byte stream directly into
engine memory has a different constraint. The [Streams algorithm](https://streams.spec.whatwg.org/#readable-byte-stream-controller-pull-into)
transfers the destination's backing store, while the WebAssembly instance
controls when its buffer can detach.

## One owned copy per recipient

Ghostty's [effects guide](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/effects.md#L38-L59)
limits the lifetime of borrowed bytes to the callback. Copy the bytes there.
Constructing a [typed array from another typed array](https://tc39.es/ecma262/multipage/indexed-collections.html#sec-initializetypedarrayfromtypedarray)
copies just its visible elements. This also avoids relying on a subclass's
`slice` implementation to create independent storage. Deliver the owned reply
in order after the native call returns, while the originating terminal is still
current and the program can receive input.

`EventEmitter.fireOwned(value, copy)` takes ownership. It fixes the recipient list
at the start of delivery. Each recipient except the last receives an independent
copy. The last receives the original. A single recipient therefore needs no extra
copy. The caller must relinquish the value and supply a function that copies all
mutable state. Use `fire` to share an immutable value.

Changing a subscription during delivery affects the next notification. A failed
listener cannot suppress another listener or a nested reply. The first error
reaches the caller after delivery. See the [transfer and reentry tests](../../packages/ghostty-vt-js/test/observation-independence.test.ts)
and [input lifetime tests](../../packages/ghostty-vt-js/test/input-window.test.ts).

## Keep the browser writer asynchronous

[Coder's default path](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/lib/terminal.ts#L293-L337)
can reply inside the producer's call. The same build switches to a queue when the
caller requests completion or subscribes to parsed output. In VT.js both calls
retain the same ownership and scheduling contract. A write callback sees the
prefix it acknowledges. An observer cannot change when parsing starts.

To distinguish that change of dispatch from the timing of the next frame,
[repeat the original schedule](../benchmarks/1.18.0.md#change-only-the-completion-signal)
with callbacks on both writers, then with just an `onWriteParsed` listener.
The latter event can coalesce chunks. A program waiting for one specific
chunk to finish should use that chunk's completion callback.

We tested messages, a prioritized browser task and a microtask in place of the
foreground timer. None consistently closed the three gaps. A microtask would also
move work ahead of host tasks and allow repeated drains before rendering.
The [HTML timer nesting rule](https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#timers)
applies to chains of nested timers. It does not add four milliseconds to every
fresh burst. Keep the 12 ms cooperative slice and the separate wakeup for hidden
pages. [xterm.js](https://github.com/xtermjs/xterm.js/blob/6.0.0/src/common/input/WriteBuffer.ts)
also limits work between yields.

Staging an entire burst in a private native arena removed a copy at the cost of
about two extra MiB of linear memory in the trial. It still lost on the three text
bursts. Keep the bounded window. Never answer a query by inspecting the input for
escape bytes. The [cursor report](https://ghostty.org/docs/vt/csi/dsr) depends on
the engine's parser, current position and origin mode.

## When to revisit

Recheck the decision if Ghostty adds an input ownership API or browsers expose
an immutable view that can alias an input without detaching or changing the caller's
other views. Require parity on queries, transfers, nested writes and display updates.
Report caller time, native time, reply latency and retained capacity separately.
