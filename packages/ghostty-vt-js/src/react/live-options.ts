/**
 * Props change while a session goes on, so a changed option goes to the terminal that is there. A new terminal would lose
 * the selection, the scroll position and what was typed on the way.
 */
import type { ITerminalOptions } from '../browser-terminal/index.ts';

type Options = Omit<ITerminalOptions, 'cols' | 'rows' | 'deferQueries' | 'ghostty'>;

/** Give `terminal` what differs in value: a component that writes its options inline makes new objects at every render. */
export function applyChanges(terminal: { readonly options: Options }, before: Options = {}, after: Options = {}): void {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)] as (keyof Options)[])) {
    if (!sameValue(before[key], after[key])) Object.assign(terminal.options, { [key]: after[key] });
  }
}

/** Whether two options say the same: one value, or a list or record of the same values. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const [ours, theirs] = [new Map(Object.entries(a)), new Map(Object.entries(b))];
  return ours.size === theirs.size && [...ours].every(([key, value]) => theirs.has(key) && sameValue(value, theirs.get(key)));
}
