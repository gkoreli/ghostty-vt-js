/**
 * Who a mouse button belongs to, Ghostty's rule (`mouseButtonCallback` in `src/Surface.zig`, with the default
 * `mouse-shift-capture = false`): while the program reports the mouse (DEC 1000 and later), its presses, releases
 * and motion are the program's; Shift takes them back for selecting text. The input handler reports what this gives
 * the program, and the selection handles the rest, so a press is never both.
 */
export function mouseGoesToProgram(event: { readonly shiftKey: boolean }, programTracksMouse: boolean): boolean {
  return programTracksMouse && !event.shiftKey;
}
