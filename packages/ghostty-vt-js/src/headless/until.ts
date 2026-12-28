import { alternatives, matchCommand, matchEvent, matchView, type WaitCondition, type WaitResult } from "../domain/conditions.ts";
import type { Screen } from "../domain/screen.ts";
import type { CommandHistory, CommandId, CommandLookup } from "../domain/command-index.ts";
import type { IDisposable, IEvent } from "../domain/event-emitter.ts";
import type { ObservableTerminal, TerminalReader, WaitOptions } from "../domain/reader.ts";
import type { TerminalActivity } from "./core.ts";
import type { TerminalRevisions } from "./observe.ts";

/** The ordered observations needed to answer a wait. */
interface WaitSource extends Pick<TerminalReader, "screen"> {
  readonly onActivity: IEvent<TerminalActivity>;
  readonly commands: Pick<CommandHistory, "last"> | undefined;
}

interface CommandObservation {
  readonly index: {
    lookup(id: CommandId): CommandLookup;
    onChange(listener: () => void): IDisposable;
  } | undefined;
  readonly programEnded: boolean;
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
  tracking: () => CommandObservation, stream: Pick<TerminalRevisions, "outputCompletion" | "onOutputEnd">,
): Promise<WaitResult<C>> {
  return new Promise((resolve, reject) => {
    if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 0x7fffffff) throw new RangeError("Invalid terminal timeout");
    if (signal?.aborted) return reject(signal.reason);
    const conditions = alternatives(condition);
    const followsOutput = conditions.some(test => test.type === "output-drained");
    const followsCommand = conditions.some(test => test.type === "indexed-command");
    const followsProgram = conditions.some(test => test.type !== "indexed-command" && test.type !== "output-drained");
    const tracked = tracking();
    // A different alternative can read the screen and replace the stream.
    // Keep the answer this stream had when the wait began.
    const completed = followsOutput ? stream.outputCompletion : undefined;
    let programEnded = tracked.programEnded;
    let subscription: IDisposable | undefined;
    let commandSubscription: IDisposable | undefined;
    let outputSubscription: IDisposable | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let silence: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    function cleanup() {
      done = true;
      subscription?.dispose();
      commandSubscription?.dispose();
      outputSubscription?.dispose();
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
    function observe(change: TerminalActivity | "initial" | "index") {
      if (done) return;
      if (change === "end") {
        if (!followsOutput) return fail(new Error("Terminal observation ended"));
        // Exit retires program conditions, including an armed silence timer.
        // Stream replacement reaches the output subscription separately.
        programEnded = true;
        subscription?.dispose();
        clearTimeout(silence);
        return;
      }
      try {
        let screen: Screen | undefined;
        let quiet: number | undefined;
        for (const test of conditions) {
          if (done) return;
          if (test.type === "output-drained") {
            if (change === "initial" && completed) return match(completed);
            continue;
          }
          if (test.type === "indexed-command") {
            if (change !== "initial" && change !== "index") continue;
            const result = matchCommand(test, tracked.index?.lookup(test.id) ?? "not-tracked");
            if (result) return match(result);
            continue;
          }
          if (programEnded || change === "index") continue;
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
        if (!done && !programEnded && quiet !== undefined) {
          const ms = quiet;
          clearTimeout(silence);
          silence = setTimeout(() => match({ type: "quiet", ms }), ms);
        }
      } catch (error) { fail(error); }
    }
    try {
      if (programEnded && !followsCommand && !followsOutput) return fail(new Error("Terminal observation ended"));
      // Subscribe before evaluating any alternative. Neither an ID nor a drain needs a per-write listener.
      if (followsProgram && !programEnded) subscription = terminal.onActivity(observe);
      if (followsCommand) commandSubscription = tracked.index?.onChange(() => observe("index"));
      if (followsOutput && !completed) outputSubscription = stream.onOutputEnd(result => {
        if (result) match(result);
        else fail(new Error("Terminal observation ended"));
      });
      deadline = setTimeout(() => {
        try { fail(new TerminalTimeoutError(timeout, terminal.screen())); }
        catch (error) { fail(error); }
      }, timeout);
      signal?.addEventListener("abort", abort, { once: true });
      observe("initial");
    } catch (error) { fail(error); }
  });
}
