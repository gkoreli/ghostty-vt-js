/** Mouse state read at the event, shared by selection and the input handler. */
export interface MouseTracking {
  hasMouseTracking(): boolean;
  /** XTSHIFTESCAPE, or null before the program sets it. */
  mouseShiftCapture?(): boolean | null;
}

/**
 * Ghostty's mouseButtonCallback and mouseShiftCapture (src/Surface.zig). Shift selects text by default.
 * While tracking, the program can request shifted events too. A press goes to exactly one handler.
 */
export function mouseGoesToProgram(event: { readonly shiftKey: boolean }, mouse: MouseTracking | undefined): boolean {
  return !!mouse?.hasMouseTracking() && (!event.shiftKey || mouse.mouseShiftCapture?.() === true);
}
