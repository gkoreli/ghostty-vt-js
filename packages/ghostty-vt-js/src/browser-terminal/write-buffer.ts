// Ported from https://github.com/xtermjs/xterm.js/blob/master/src/common/input/WriteBuffer.ts
// Original license: MIT (Copyright (c) 2019 The xterm.js authors).
// Re-implemented for browser-terminal: same queue/drain/time-slice semantics,
// without xterm.js's service framework, sync-write escape hatch, or ACK flow control.

import { inputBuffer, inputLength, QueuedBytes } from '../domain/bytes.ts';

/**
 * WriteBuffer — the inbound half of browser-terminal's re-entrancy safety.
 *
 * # Why a queue on `write()` (the invariant this file owns)
 *
 * libghostty-vt effect callbacks (see `../engine/vt/effects.ts`) fire
 * synchronously *inside* `ghostty_terminal_vt_write`, and the engine forbids
 * re-entering `vt_write` from them. The headless core (`../headless/`) collects
 * what they report and delivers it once a chunk is parsed, still inside the
 * write. If a listener — a test's local echo, a demo, an addon — calls
 * `Terminal.write()` then, a direct write would be parsed ahead of the chunks
 * that already wait here.
 *
 * xterm.js solved this a decade ago, in exactly this shape: its parser also
 * fires `onData` synchronously mid-parse (query responses via
 * `CoreService.triggerDataEvent`), and safety lives entirely on the write
 * path — every `write()` is enqueued and drained from a scheduled callback.
 * Re-entrant writes append to the queue instead of recursing. Safety is
 * structural, not a documentation plea.
 *
 * # Semantics (kept faithful to xterm.js)
 *
 * - **FIFO**: chunks are parsed in the exact order written.
 * - **Async drain**: parsing happens from a scheduled task, never inside the
 *   caller's stack. `write()` returns before the data is parsed.
 * - **Time-sliced**: each drain pass parses for at most
 *   {@link WRITE_TIMEOUT_MS}, then yields with a 0 ms timeout so the
 *   renderer / event loop can catch up (xterm.js `WRITE_TIMEOUT_MS = 12`,
 *   chosen to stay near 60 fps).
 * - **Per-chunk callbacks**: `write(data, cb)` fires `cb` immediately after
 *   *that chunk* has been parsed — the only reliable "parse complete" signal.
 * - **Compacted lazily**: release each consumed slot immediately. Only
 *   move pending entries at a yield, after consuming at least half the queue.
 *
 * # Deviations from xterm.js (deliberate)
 *
 * - No `writeSync()`: deprecated upstream, dangerous by design (it's the
 *   re-entrancy hole this file exists to close). We never expose it.
 * - No limit on what waits here (`_pendingData` watermarks). A browser's WebSocket has no
 *   backpressure, so the queue cannot slow a session down, and dropping output would show
 *   a wrong screen. Whoever writes can see how far it got by the callbacks.
 * - `setTimeout` instead of xterm's `TimeoutTimer` service — same scheduling,
 *   no service container. Works in browsers, Node, and Bun (no
 *   `requestAnimationFrame` dependency, so headless tests behave identically).
 * - **Messages instead of timers in a hidden page.** A browser runs a hidden page's timers
 *   once a second, and a chain of them once a minute after five minutes, which parses
 *   12 ms of output each time. Output would pile up for as long as the page stays hidden,
 *   and a bell or a finished command would be heard late. Messages are not held back.
 */

/** Max ms to spend parsing per drain pass before yielding (xterm.js value). */
const WRITE_TIMEOUT_MS = 12;

/** Minimum consumed prefix worth compacting when yielding. */
const CLEAR_THRESHOLD = 50;
const elapsedTime = () => performance.now();

/** What the buffer orders: VT bytes or text by default, or whatever its action takes, such as a snapshot to restore. */
export class WriteBuffer<WriteData = string | Uint8Array> {
  private queue: (WriteData | undefined)[] = [];
  private callbacks: ((() => void) | undefined)[] = [];
  /** Index of the next unprocessed chunk (avoids `shift()` per chunk). */
  private offset = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Wakes the queue in a hidden page. Made on first use. */
  private channel: MessageChannel | undefined;
  /** A drain is on its way or running, which sees whatever is written meanwhile. */
  private scheduled = false;
  private disposed = false;

  /**
   * @param action - Parses one chunk (for browser-terminal: feed
   *   `ghostty_terminal_vt_write` + post-parse bookkeeping). Runs only from
   *   the drain loop — never from a caller's stack.
   */
  private readonly action: (data: WriteData) => void;
  private readonly now: () => number;

  constructor(action: (data: WriteData) => void, now = elapsedTime) {
    this.action = action;
    this.now = now;
  }

  /** An action can be on the stack even with nothing pending. Its slot stays until the action and callback return. */
  get idle(): boolean {
    return this.queue.length === 0;
  }

  /** Number of chunks waiting to be parsed. */
  get pending(): number {
    return this.queue.length - this.offset;
  }

  /**
   * Enqueue data for parsing. Safe to call from anywhere — including from
   * event handlers that fire while the parser is running (the whole point).
   *
   * @param data - VT bytes/text to parse.
   * @param callback - Fired after this chunk has been parsed.
   */
  write(data: WriteData, callback?: () => void): void {
    if (this.disposed) return;
    this.queue.push(data);
    this.callbacks.push(callback);
    if (!this.scheduled) this.schedule();
  }

  /** Drain soon, on an empty stack. */
  private schedule(): void {
    this.scheduled = true;
    if (!globalThis.document?.hidden || typeof MessageChannel === 'undefined') {
      this.timer = setTimeout(() => this.drain(), 0);
      return;
    }
    if (!this.channel) {
      this.channel = new MessageChannel();
      this.channel.port1.onmessage = () => { if (!this.disposed) this.drain(); };
    }
    this.channel.port2.postMessage(null);
  }

  /**
   * Drop unparsed data and stop scheduling. Pending callbacks are discarded,
   * matching xterm.js dispose semantics (they signal "parsed", which will
   * never be true).
   */
  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.scheduled = false;
    this.channel?.port1.close();
    this.channel = undefined;
    this.queue.length = 0;
    this.callbacks.length = 0;
    this.offset = 0;
  }

  /**
   * Parse queued chunks for up to {@link WRITE_TIMEOUT_MS}, then yield and
   * reschedule if work remains. Chunks appended *during* the pass (re-entrant
   * writes from effect handlers) are seen by the same loop — order preserved.
   */
  private drain(): void {
    this.timer = undefined;
    try {
      this.parse();
    } finally {
      // Also when a listener threw. Its error is the page's to handle, and the output after it still counts.
      if (!this.disposed) this.settle();
    }
  }

  private parse(): void {
    // A clock adjustment must not extend a drain. Date.now() can also cross
    // an integer millisecond boundary just before the slice really expires.
    const deadline = this.now() + WRITE_TIMEOUT_MS;
    while (this.offset < this.queue.length) {
      const data = this.queue[this.offset]!;
      const callback = this.callbacks[this.offset];
      // Clear the slot before acting so a re-entrant dispose() can't replay it.
      this.queue[this.offset] = undefined;
      this.callbacks[this.offset] = undefined;
      this.offset++;

      this.action(data);
      callback?.();

      if (this.disposed || this.now() >= deadline) return;
    }
  }

  /** Go on later with what is left, or reset the storage. */
  private settle(): void {
    if (this.offset < this.queue.length) {
      // Splicing every 51 chunks repeatedly shifts the entire remaining burst.
      // Copy at most as many slots as we retired, so total copying stays linear.
      if (this.offset > CLEAR_THRESHOLD && this.offset >= this.pending) {
        this.queue = this.queue.slice(this.offset);
        this.callbacks = this.callbacks.slice(this.offset);
        this.offset = 0;
      }
      this.schedule();
    } else {
      this.scheduled = false;
      this.queue.length = 0;
      this.callbacks.length = 0;
      this.offset = 0;
    }
  }
}

type Output = string | Uint8Array | (() => void);
const MIN_REUSE = 4096;
const MAX_REUSE = 64 * 1024;
const SPARE_LIMIT = 2 * 1024 * 1024;

/** Inbound bytes belong to the queue from write() through the end of parsing.
 * Bursts can reuse storage after that point. The weak reference lets the runtime
 * reclaim the entire spare list between tasks, even in a live but idle pane. */
export class TerminalWriteBuffer extends WriteBuffer<Output> {
  private spare?: WeakRef<{ views: QueuedBytes[]; bytes: number }>;
  private controls = 0;

  constructor(parse: (chunk: string | Uint8Array) => void) {
    super(chunk => {
      if (typeof chunk === 'function') {
        this.controls--;
        return chunk();
      }
      try { parse(chunk); }
      finally {
        if (typeof chunk !== 'string') this.release(chunk);
      }
    });
  }

  /** A resize, reset or program boundary can still be queued after the last byte.
   * Count these infrequent actions to answer in constant time after a partial drain. */
  get hasPendingOutput(): boolean {
    return this.pending > this.controls;
  }

  override write(data: Output, callback?: () => void): void {
    if (typeof data === 'function') this.controls++;
    super.write(data, callback);
  }

  writeOutput(data: string | Uint8Array, callback?: () => void): void {
    super.write(typeof data === 'string' ? data : this.copy(data), callback);
  }

  private copy(data: Uint8Array): Uint8Array {
    // TypedArray.set copies the intrinsic element count. A subclass or an
    // own property can report a longer length and expose stale spare bytes.
    const size = inputLength(data);
    if (size < MIN_REUSE) return new Uint8Array(data);
    // Another worker can grow a shared, length-tracking view before set().
    // Use a single intrinsic snapshot in that case and for cross-realm views.
    if (size > MAX_REUSE || !(inputBuffer(data) instanceof ArrayBuffer)) {
      return new QueuedBytes(data);
    }
    const pool = this.spare?.deref();
    const last = pool?.views.pop();
    if (!pool || !last) return new QueuedBytes(data);
    const capacity = last.buffer.byteLength;
    pool.bytes -= capacity;
    // Keep the pending queue proportional to the actual input, including after a large burst.
    if (capacity < size || capacity > size * 2) return new QueuedBytes(data);
    const chunk = last.length === size ? last : new QueuedBytes(last.buffer, 0, size);
    chunk.set(data);
    return chunk;
  }

  private release(chunk: Uint8Array): void {
    if (chunk.length < MIN_REUSE || chunk.length > MAX_REUSE || !(chunk instanceof QueuedBytes)) return;
    let pool = this.spare?.deref();
    if (!pool) {
      pool = { views: [], bytes: 0 };
      this.spare = new WeakRef(pool);
    }
    const capacity = chunk.buffer.byteLength;
    if (pool.bytes + capacity > SPARE_LIMIT) return;
    pool.views.push(chunk);
    pool.bytes += capacity;
  }
}
