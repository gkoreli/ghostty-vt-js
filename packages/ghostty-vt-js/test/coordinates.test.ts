import { expect, test } from "bun:test";
import { loadEngine } from "../src/headless/index.ts";
import { GhosttyPointTag } from "../src/wasm/abi.ts";
import { setTerminalSelection, terminalSelection } from "../src/wasm/selection.ts";
import { trackCell } from "../src/wasm/tracked-row.ts";

test("out-of-range JavaScript numbers cannot alias a different cell through wasm32 narrowing", async () => {
  const t = (await loadEngine()).createTerminal({ columns: 8, rows: 3 });
  try {
    t.write("first\r\nsecond");
    const vt = t.vt, ex = vt._ghostty.exports;
    const range = { start: { x: 0, y: 0 }, end: { x: 4, y: 0 }, rectangle: false };
    expect(t.format({ range })).toBe("first");
    for (const cell of [
      { x: 65536, y: 0 }, { x: -65536, y: 0 }, { x: 0, y: 2 ** 32 }, { x: 0, y: -(2 ** 32) },
      { x: 0.25, y: 0 }, { x: 0, y: 0.5 }, { x: NaN, y: 0 }, { x: 0, y: Infinity },
    ]) {
      expect(t.format({ range: { ...range, start: cell } })).toBe("");
      expect(t.format({ range: { ...range, end: cell } })).toBe("");
      expect(vt.gridRef({ tag: GhosttyPointTag.SCREEN, ...cell })).toBeNull();
      expect(trackCell(ex, vt.handle, cell)).toBeNull();
      setTerminalSelection(ex, vt.handle, range);
      setTerminalSelection(ex, vt.handle, { ...range, end: cell });
      expect(terminalSelection(ex, vt.handle)).toBeNull();
    }
    expect(() => t.screen({ scrollback: NaN })).toThrow(RangeError);
    expect(() => t.format({ scrollback: NaN })).toThrow(RangeError);
    expect(() => t.replay({ scrollback: NaN })).toThrow(RangeError);
    t.resize(6, 2);
    t.write("!");
    expect(t.format({ scrollback: Infinity })).toContain("second");
  } finally { t.dispose(); }
});
