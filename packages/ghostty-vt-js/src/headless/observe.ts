import type { ObserveOptions, TerminalChange, TerminalObservation } from "../domain/reader.ts";

const done = Object.freeze({ done: true, value: undefined } as const);

/**
 * One source per terminal. It owns no screen, terminal handle, timer or consumer
 * callback. Only outstanding pulls need registration. A busy consumer needs
 * just its last revision, regardless of how much arrives before the next pull.
 */
export class TerminalRevisions {
  private stream = 0;
  private revision = 0;
  private programEnded = false;
  private waiting?: Set<() => void>;

  advance(programEnded: boolean): void {
    this.revision++;
    this.programEnded = programEnded;
    this.wake();
  }

  /** The previous stream's cursors must never cross a reset, restore or disposal. */
  replace(): void {
    this.stream++;
    this.revision = 0;
    this.programEnded = false;
    this.wake();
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
        return { done: false, value: Object.freeze({ revision: seen, programEnded: this.programEnded }) };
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
