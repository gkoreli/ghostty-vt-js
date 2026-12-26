import type { TerminalEvent } from "./events.ts";
import type { ProgramStatus } from "./program.ts";
import { textOf, type Screen } from "./screen.ts";
import type { Command } from "./shell.ts";
import type { IndexedCommand } from "./command-index.ts";

/** Events must arrive after subscription. State conditions also check the current view. */
export function commandEnded() { return { type: "command" } as const; }
export function programBlocked(filter: { kind?: ProgramStatus["kind"]; id?: string } = {}) {
  return { type: "blocked", kind: filter.kind, id: filter.id } as const;
}
export function atPrompt() { return { type: "prompt" } as const; }
export function text(needle: string, options: { in?: "output" | "screen" } = {}) {
  if (!needle.length) throw new RangeError("A text wait needs nonempty text");
  return { type: "text", needle, in: options.in ?? "output" } as const;
}

/** Silence is a heuristic. A quiet program can still be running. */
export function quietFor(ms: number) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 0x7fffffff) throw new RangeError("Invalid quiet interval");
  return { type: "quiet", ms } as const;
}

type Single = ReturnType<typeof commandEnded | typeof programBlocked | typeof atPrompt | typeof text | typeof quietFor>;
export function anyOf<const T extends readonly [Single, ...Single[]]>(...conditions: T) {
  if (!conditions.length) throw new RangeError("A wait needs at least one condition");
  return { type: "any", conditions } as const;
}
export type WaitCondition = Single | ReturnType<typeof anyOf>;
export function alternatives(condition: WaitCondition): readonly Single[] {
  return condition.type === "any" ? condition.conditions : [condition];
}

export type WaitResult<C extends WaitCondition = WaitCondition> =
  C extends { type: "any"; conditions: readonly (infer S extends Single)[] } ? WaitResult<S> :
  C extends { type: "command" } ? { type: "command"; command: Command; indexed?: IndexedCommand } :
  C extends { type: "blocked" } ? { type: "blocked"; status: ProgramStatus } :
  C extends { type: "quiet" } ? { type: "quiet"; ms: number } :
  { type: C["type"]; screen: Screen };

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
