/** Whether a terminal can have this size: the engine counts columns and rows in 16 bits, and has no empty terminal. */
export function isTerminalSize(columns: number, rows: number): boolean {
  return [columns, rows].every((count) => Number.isInteger(count) && count >= 1 && count <= 0xffff);
}
