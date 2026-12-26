/** Paint attributes shared by the Canvas row and typed GPU frame. The low
 * eight bits retain the established style layout. Color alone cannot tell a
 * program's opaque fill from the default showing the page underneath. */
export const CellFlags = {
  BOLD: 1 << 0,
  ITALIC: 1 << 1,
  UNDERLINE: 1 << 2,
  STRIKETHROUGH: 1 << 3,
  INVERSE: 1 << 4,
  INVISIBLE: 1 << 5,
  BLINK: 1 << 6,
  FAINT: 1 << 7,
  EXPLICIT_BACKGROUND: 1 << 8,
} as const;
export type CellFlags = number;
