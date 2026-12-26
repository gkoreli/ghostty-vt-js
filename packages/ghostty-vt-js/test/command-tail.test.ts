import { expect, test } from "bun:test";
import { CommandOutputTail, planOutput } from "../src/domain/command-output.ts";
import { loadEngine, type ScreenRange } from "../src/headless/index.ts";

test("starting near the end agrees with formatting the entire attributed range", async () => {
  const engine = await loadEngine();
  let skipped = 0,
    expanded = 0;
  for (const columns of [6, 17, 120, 512]) {
    const t = engine.createTerminal({ columns, rows: 6, scrollback: 3000 });
    try {
      const full = "x".repeat(columns - 1);
      for (const body of [
        (full + "漢e\u0301😀").repeat(512),
        (full + " \r\n\r\n\x1b[3G🚀\r\n").repeat(180),
        ("abc\r\n".repeat(5) + "\r\n".repeat(36)).repeat(14),
        "line\r\n".repeat(380) + "\x1b[31m" + full + "漢字\x1b[0m" + "\r\n".repeat(80),
        "ab\r\n".repeat(480) + "trailing\r\n\x1b[3A",
        "hi\r\n" + "\r\n".repeat(520),
        "\r\n".repeat(475) + "xxx",
        "\r\n".repeat(500),
      ]) {
        t.reset();
        t.write(body);
        const end = { x: columns - 1, y: t.screen().history + t.rows - 1 };
        for (const limit of [1, 2, 3, 7, 32, 64, 255, 1024]) {
          const cursor = t.vt.outputCursor();
          const plan = planOutput({ x: 0, y: 0 }, 0, cursor, columns, t.rows, limit, null, end.y);
          if (plan.kind !== "range") throw new Error("missing range");
          const calls: ScreenRange[] = [];
          const render = (range: ScreenRange) => t.format({ range, unwrap: true });
          const whole = render(plan.range).replace(/\n+$/, "");
          const tail = CommandOutputTail.read(plan, (range, append) => {
            calls.push(range);
            append(render(range));
            return true;
          })!;
          for (const range of calls) {
            expect(range.start.y).toBeGreaterThanOrEqual(plan.range.start.y);
            expect(range.end).toEqual(plan.range.end);
          }
          if (calls.at(-1)!.start.y > plan.range.start.y) skipped++;
          if (calls.length > 1) expanded++;
          expect(tail.empty).toBe(!whole);
          expect(tail.finish(plan.complete)).toEqual({
            kind: "text",
            text: whole.slice(-limit).replace(/^[\udc00-\udfff]/, ""),
            complete: plan.complete && whole.length <= limit,
          });
        }
      }
    } finally {
      t.dispose();
    }
  }
  expect(skipped).toBeGreaterThan(0);
  expect(expanded).toBeGreaterThan(0);
});

test("exactly enough text still checks earlier rows, including a nonzero first column", () => {
  const range = { start: { x: 7, y: 1 }, end: { x: 119, y: 44 }, rectangle: false };
  const plan = { kind: "range", range, columns: 120, limit: 8, complete: true, tailRow: 42 } as const;
  const starts: number[] = [];
  const exact = CommandOutputTail.read(plan, (area, append) => {
    starts.push(area.start.y);
    append("12345678\n");
    return true;
  })!;
  expect(exact.finish(true)).toEqual({ kind: "text", text: "12345678", complete: true });
  expect(starts.at(-1)).toBe(1);
  let reads = 0;
  const failed = CommandOutputTail.read(plan, (_area, append) => {
    append("only");
    return ++reads === 1;
  });
  expect(reads).toBe(2);
  expect(failed).toBeUndefined();
});

test("dense command capture bounds the number of rows formatted independently of history depth", () => {
  const range = { start: { x: 2, y: 0 }, end: { x: 511, y: 9999 }, rectangle: false };
  const plan = { kind: "range", range, columns: 512, limit: 4096, complete: true, tailRow: 9999 } as const;
  let rows = 0;
  const tail = CommandOutputTail.read(plan, (area, append) => {
    rows += area.end.y - area.start.y + 1;
    append("x".repeat(rows * 400));
    return true;
  })!;
  expect(rows).toBe(17);
  expect(tail.finish(true)).toEqual({ kind: "text", text: "x".repeat(4096), complete: false });
});
