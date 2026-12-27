import { alternatives, matchEvent, matchView, type WaitCondition, type WaitResult } from "../domain/conditions.ts";
import type { Screen } from "../domain/screen.ts";
import type { CommandHistory } from "../domain/command-index.ts";
import type { IEvent } from "../domain/event-emitter.ts";
import type { ObservableTerminal, TerminalReader, WaitOptions } from "../domain/reader.ts";
import type { TerminalActivity } from "./core.ts";

/** The ordered observations needed to answer a wait. */
interface WaitSource extends Pick<TerminalReader, "screen"> {
  readonly onActivity: IEvent<TerminalActivity>;
  readonly commands: Pick<CommandHistory, "last"> | undefined;
}

export class TerminalTimeoutError extends Error {
  readonly screen: Screen;
  constructor(timeout: number, screen: Screen) {
    super(`Terminal condition was not met within ${timeout} ms`);
    this.name = "TerminalTimeoutError";
    this.screen = screen;
  }
}

/** Subscribe before sending input. Works with a headless terminal or a hosted session. */
export function until<C extends WaitCondition>(
  terminal: Pick<ObservableTerminal, "until">, condition: C, options?: WaitOptions,
): Promise<WaitResult<C>> {
  return terminal.until(condition, options);
}

/** Reads only for state predicates and timeout diagnostics. The first matching
 * event wins even if the same write supersedes it before a passive read. */
export function waitFor<C extends WaitCondition>(
  terminal: WaitSource, condition: C, { timeout = 30_000, signal }: WaitOptions = {},
): Promise<WaitResult<C>> {
  return new Promise((resolve, reject) => {
    if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 0x7fffffff) throw new RangeError("Invalid terminal timeout");
    if (signal?.aborted) return reject(signal.reason);
    const conditions = alternatives(condition);
    let silence: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    function cleanup() {
      done = true;
      subscription.dispose();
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
    const subscription = terminal.onActivity(observe);
    const deadline = setTimeout(() => {
      try { fail(new TerminalTimeoutError(timeout, terminal.screen())); }
      catch (error) { fail(error); }
    }, timeout);
    signal?.addEventListener("abort", abort, { once: true });
    observe("initial");
  });
}
