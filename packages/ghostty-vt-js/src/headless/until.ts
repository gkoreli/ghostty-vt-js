import type { IDisposable } from "../domain/event-emitter.ts";
import { alternatives, matchEvent, matchView, type WaitCondition, type WaitResult } from "../domain/conditions.ts";
import type { Screen } from "../domain/screen.ts";
import type { HeadlessTerminal, TerminalActivity } from "./terminal.ts";

export interface WaitOptions {
  /** Milliseconds. Default 30 seconds. */
  readonly timeout?: number;
  readonly signal?: AbortSignal;
}

export class TerminalTimeoutError extends Error {
  readonly screen: Screen;
  constructor(timeout: number, screen: Screen) {
    super(`Terminal condition was not met within ${timeout} ms`);
    this.name = "TerminalTimeoutError";
    this.screen = screen;
  }
}

/**
 * Subscribe before sending input. Reads the screen only for state predicates and timeout diagnostics.
 * The first matching event wins even if a later event in the same write supersedes it.
 */
export function until<C extends WaitCondition>(
  terminal: HeadlessTerminal, condition: C, { timeout = 30_000, signal }: WaitOptions = {},
): Promise<WaitResult<C>> {
  return new Promise((resolve, reject) => {
    if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 0x7fffffff) throw new RangeError("Invalid terminal timeout");
    if (signal?.aborted) return reject(signal.reason);
    const conditions = alternatives(condition);
    let subscription: IDisposable | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let silence: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    function cleanup() {
      done = true;
      subscription?.dispose();
      clearTimeout(deadline);
      clearTimeout(silence);
      signal?.removeEventListener("abort", abort);
    }
    function fail(reason: unknown) {
      cleanup();
      reject(reason);
    }
    function abort() { fail(signal!.reason); }
    function match(result: WaitResult) {
      cleanup();
      resolve(result as WaitResult<C>);
    }
    function observe(change: TerminalActivity | "initial") {
      if (done) return;
      if (change === "end") return fail(new Error("Terminal observation ended"));
      try {
        let screen: Screen | undefined;
        let quiet: number | undefined;
        for (const test of conditions) {
          if (typeof change === "object") {
            const result = matchEvent(test, change, change.type === "command" ? terminal.commands?.last() : undefined);
            if (result) return match(result);
          } else if (test.type === "prompt" || test.type === "text") {
            const result = matchView(test, screen ??= terminal.screen());
            if (result) return match(result);
          } else if (test.type === "quiet" && change !== "view") {
            quiet = Math.min(quiet ?? Infinity, test.ms);
          }
        }
        if (quiet !== undefined) {
          const ms = quiet;
          clearTimeout(silence);
          silence = setTimeout(() => match({ type: "quiet", ms }), ms);
        }
      } catch (error) { fail(error); }
    }
    subscription = terminal.onActivity(observe);
    signal?.addEventListener("abort", abort, { once: true });
    deadline = setTimeout(() => {
      try { fail(new TerminalTimeoutError(timeout, terminal.screen())); }
      catch (error) { fail(error); }
    }, timeout);
    observe("initial");
  });
}
