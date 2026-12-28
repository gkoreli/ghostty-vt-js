import type { TerminalEvent } from "./events.ts";
import type { ProgramStatus } from "./program.ts";
import { textOf, type Screen } from "./screen.ts";
import type { Command } from "./shell.ts";
import {
  commandIdentity, type CommandId, type CommandLookup, type CommandUnavailableReason, type IndexedCommand,
} from "./command-index.ts";

type NextCommand = { readonly type: "command" };
type KnownCommand = { readonly type: "indexed-command"; readonly id: CommandId };

/** With no argument, wait for the next paired shell end. With a CommandId,
 * follow that exact record, including interruption. An unavailable ID
 * resolves immediately. An explicit undefined must never mean "next". */
export function commandEnded<A extends [] | [id: CommandId]>(...args: A) {
  const condition = args.length === 0
    ? { type: "command" } as const
    : Object.freeze({ type: "indexed-command", id: commandIdentity(args[0]) });
  return condition as A extends [] ? NextCommand : KnownCommand;
}

export function programBlocked(filter: { kind?: ProgramStatus["kind"]; id?: string } = {}) {
  return { type: "blocked", kind: filter.kind, id: filter.id } as const;
}
export function atPrompt() { return { type: "prompt" } as const; }

/** The owner delivered all output. The parser can still hold an unfinished sequence. */
export interface OutputCompletion {
  readonly type: "output-drained";
  readonly continuation: "none" | "utf8" | "control" | "unavailable";
}

/** Wait for explicit end of output, including after process exit. */
export function outputDrained() { return { type: "output-drained" } as const; }

export function text(needle: string, options: { in?: "output" | "screen" } = {}) {
  if (!needle.length) throw new RangeError("A text wait needs nonempty text");
  return { type: "text", needle, in: options.in ?? "output" } as const;
}

/** Silence is a heuristic. A quiet program can still be running. */
export function quietFor(ms: number) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 0x7fffffff) throw new RangeError("Invalid quiet interval");
  return { type: "quiet", ms } as const;
}

type Single = ReturnType<typeof commandEnded | typeof programBlocked | typeof atPrompt | typeof text | typeof quietFor | typeof outputDrained>;
export function anyOf<const T extends readonly [Single, ...Single[]]>(...conditions: T) {
  if (!conditions.length) throw new RangeError("A wait needs at least one condition");
  return { type: "any", conditions } as const;
}
export type WaitCondition = Single | ReturnType<typeof anyOf>;

/** A condition may have crossed a worker or JSON boundary. Own the choices
 * and copy the nested ID before a later mutation can redirect a live wait. */
export function alternatives(condition: WaitCondition): readonly Single[] {
  const choices = condition.type === "any" ? condition.conditions : [condition];
  return choices.map(test => test.type === "indexed-command" ? commandEnded(test.id) : { ...test });
}

export type WaitResult<C extends WaitCondition = WaitCondition> =
  C extends { type: "any"; conditions: readonly (infer S extends Single)[] } ? WaitResult<S> :
  C extends KnownCommand ?
    | { type: "indexed-command"; indexed: IndexedCommand }
    | { type: "command-unavailable"; id: CommandId; reason: CommandUnavailableReason } :
  C extends { type: "command" } ? { type: "command"; command: Command; indexed?: IndexedCommand } :
  C extends { type: "output-drained" } ? OutputCompletion :
  C extends { type: "blocked" } ? { type: "blocked"; status: ProgramStatus } :
  C extends { type: "quiet" } ? { type: "quiet"; ms: number } :
  { type: C["type"]; screen: Screen };

/** Only a known, running ID can produce a different answer later. */
export function matchCommand(test: KnownCommand, lookup: CommandLookup): WaitResult<KnownCommand> | undefined {
  if (lookup === "running") return;
  if (typeof lookup === "string") return { type: "command-unavailable", id: test.id, reason: lookup };
  return { type: "indexed-command", indexed: lookup };
}

/** Only explicit program reports indicate permission, question or authentication requests. */
export function matchEvent(test: Single, event: TerminalEvent, indexed?: IndexedCommand): WaitResult | undefined {
  if (test.type === "command" && event.type === "command") {
    return { ...event, ...(indexed && { indexed }) };
  }
  if (test.type !== "blocked" || event.type !== "program-status") return;
  const { status } = event;
  if (status.state !== "blocked") return;
  if (test.kind !== undefined && test.kind !== status.kind) return;
  if (test.id !== undefined && test.id !== status.id) return;
  return { type: "blocked", status };
}

export function matchView(test: Extract<Single, { type: "prompt" | "text" }>, screen: Screen): WaitResult | undefined {
  if (test.type === "prompt" ? screen.cursor?.atPrompt : matchesText(screen, test)) {
    return { type: test.type, screen };
  }
}

/** Search logical lines. A prompt or input span is a separator, never a bridge between two matches. */
function matchesText(screen: Screen, condition: ReturnType<typeof text>): boolean {
  if (condition.in === "screen") return textOf(screen).includes(condition.needle);
  let part = "";
  const { needle } = condition;
  for (const line of screen.lines) {
    for (const span of line.spans) {
      if (span.semantic) {
        if (part.includes(needle)) return true;
        part = "";
      } else part += span.text;
    }
    if (!line.wraps) part += "\n";
  }
  return (part.endsWith("\n") ? part.slice(0, -1) : part).includes(needle);
}
