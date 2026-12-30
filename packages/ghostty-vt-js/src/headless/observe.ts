import type { ObserveOptions, TerminalChange, TerminalObservation, TerminalRevision } from "../domain/reader.ts";
import type { OutputCompletion } from "../domain/conditions.ts";
import { EventEmitter } from "../domain/event-emitter.ts";

const done = Object.freeze({ done: true, value: undefined } as const);

/**
 * One source per terminal. It owns no screen, terminal handle or timer.
 * Only outstanding pulls and output waits register. A busy consumer needs
 * just its last revision, regardless of how much arrives before the next pull.
 */
export class TerminalRevisions {
  private stream = 0;
  private revision = 0;
  private programEnded = false;
  private completion?: OutputCompletion;
  private endings?: EventEmitter<OutputCompletion | undefined>;
  private waiting?: Set<() => void>;
  private captured?: { value: TerminalRevision; retire(): void };

  /** One small flag per observed boundary. Retaining it keeps no engine or listener alive. */
  capture(): TerminalRevision {
    if (!this.captured) {
      let current = true;
      this.captured = {
        value: Object.freeze({ get current() { return current; } }),
        retire() { current = false; },
      };
    }
    return this.captured.value;
  }

  retireCapture(): void {
    if (!this.captured) return;
    this.captured.retire();
    this.captured = undefined;
  }

  get outputCompletion(): OutputCompletion | undefined { return this.completion; }

  /** A drain wait needs a single boundary, even on a stream with millions of writes. */
  onOutputEnd(listener: (result: OutputCompletion | undefined) => void) {
    return (this.endings ??= new EventEmitter()).event(listener);
  }

  /** Seal immediately. Return a notification bound to the old stream's waiters
   * so the owner can publish it after any effects already in its outbox. */
  endOutput(continuation: OutputCompletion["continuation"]): (() => void) | undefined {
    if (this.completion) return;
    const result = Object.freeze({ type: "output-drained", continuation } as const);
    this.completion = result;
    this.advance(this.programEnded);
    const endings = this.takeEndings();
    if (endings) return () => endings.fire(result);
  }

  private takeEndings() {
    const endings = this.endings;
    this.endings = undefined;
    return endings;
  }

  advance(programEnded: boolean): void {
    this.retireCapture();
    this.revision++;
    this.programEnded = programEnded;
    this.wake();
  }

  /** The previous stream's cursors must never cross a reset, restore or disposal. */
  replace(): void {
    this.retireCapture();
    this.stream++;
    this.revision = 0;
    this.programEnded = false;
    this.completion = undefined;
    this.wake();
    this.takeEndings()?.fire(undefined);
  }

  private wake(): void {
    if (!this.waiting?.size) return;
    for (const resume of this.waiting) resume();
    this.waiting.clear();
  }

  observe({ signal }: ObserveOptions = {}): TerminalObservation {
    const stream = this.stream;
    let seen = -1;
    let stopped = false;
    let pending: (() => void) | undefined;
    const closed = () => stopped || signal?.aborted || stream !== this.stream;
    const dispose = () => {
      stopped = true;
      if (pending) {
        this.waiting?.delete(pending);
        pending();
      }
    };
    const next = async (): Promise<IteratorResult<TerminalChange, void>> => {
      if (closed()) return done;
      if (pending) throw new TypeError("Only one next() may be pending per terminal observation");
      const { promise, resolve } = Promise.withResolvers<void>();
      pending = resolve;
      const wait = seen === this.revision;
      try {
        if (wait) {
          (this.waiting ??= new Set()).add(resolve);
          signal?.addEventListener("abort", dispose, { once: true });
        } else resolve();
        // Resume outside the writer. A burst, including synchronous PTY echo,
        // becomes one current revision. Close wins over an undelivered wakeup.
        await promise;
        if (closed()) return done;
        seen = this.revision;
        return { done: false, value: Object.freeze({
          revision: seen, programEnded: this.programEnded, outputDrained: this.completion !== undefined,
        }) };
      } finally {
        pending = undefined;
        if (wait) {
          this.waiting?.delete(resolve);
          signal?.removeEventListener("abort", dispose);
        }
      }
    };
    return {
      next,
      dispose,
      async return() {
        dispose();
        return done;
      },
      [Symbol.asyncIterator]() {
        return this;
      },
    };
  }
}
