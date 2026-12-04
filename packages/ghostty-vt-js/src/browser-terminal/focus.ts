/**
 * The terminal's focus as the program in it sees it, for focus reporting
 * (DEC 1004, `Terminal.focusReport` in ghostty.ts).
 *
 * The terminal has focus while its host element or anything inside it (the
 * hidden textarea that takes keyboard input) has it. Focus moving between the
 * two is no change. Leaving the page is one: when another window or tab takes
 * focus, the browser blurs the focused element with no related target, and
 * focuses it again on return (HTML "focus update steps",
 * https://html.spec.whatwg.org/multipage/interaction.html#focus-update-steps).
 */

/** Whether the page lets a focus change reach the program: `ITerminalOptions.focusReport` and `disableStdin`. */
export interface FocusReportPolicy {
  readonly focusReport: boolean;
  readonly disableStdin: boolean;
}

/**
 * What a focus change sends the program: the report the engine encodes while the program asked for one (mode 1004),
 * or nothing when the page turned focus reports off or takes no input.
 */
export function focusReportOf(encode: (focused: boolean) => string, focused: boolean, policy: FocusReportPolicy): string {
  if (!policy.focusReport || policy.disableStdin) return "";
  return encode(focused);
}

/** What {@link watchFocus} needs of the host element. */
export type FocusHost = Pick<HTMLElement, "addEventListener" | "removeEventListener" | "contains" | "ownerDocument">;

/**
 * Call `onChange` each time the host's subtree gains or loses focus, and only
 * then. Returns the function that stops watching.
 */
export function watchFocus(host: FocusHost, onChange: (focused: boolean) => void): () => void {
  let focused = host.contains(host.ownerDocument.activeElement);
  const listener = (event: Event): void => {
    // focusin always means focus is inside; focusout keeps it inside when it moves to another element of the host.
    const next = event.type === "focusin" || host.contains((event as FocusEvent).relatedTarget as Node | null);
    if (next === focused) return;
    focused = next;
    onChange(focused);
  };
  host.addEventListener("focusin", listener);
  host.addEventListener("focusout", listener);
  return () => {
    host.removeEventListener("focusin", listener);
    host.removeEventListener("focusout", listener);
  };
}
