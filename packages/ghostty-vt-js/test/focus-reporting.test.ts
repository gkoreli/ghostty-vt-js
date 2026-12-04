/**
 * Focus reporting (DEC 1004): a program that turns it on hears CSI I when the terminal gains focus and CSI O when it
 * loses it (input guide, "Focus"). The engine encodes the report; the mode check and the notion of "the terminal's
 * focus" (the host and the hidden textarea inside it are one) are ours.
 */

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { focusReportOf, watchFocus, type FocusHost } from "../src/browser-terminal/focus.ts";
import { Ghostty } from "../src/browser-terminal/ghostty.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";

let ghostty: Ghostty;
beforeAll(async () => {
  const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
  ghostty = Ghostty.fromInstance({ exports: instance.exports });
});

test("a focus change is reported only while the program has turned on mode 1004", () => {
  const term = ghostty.createTerminal({ cols: 80, rows: 24 });
  expect([term.focusReport(true), term.focusReport(false)]).toEqual(["", ""]);
  term.write("\x1b[?1004h");
  expect([term.focusReport(true), term.focusReport(false)]).toEqual(["\x1b[I", "\x1b[O"]);
  term.write("\x1b[?1004l");
  expect([term.focusReport(true), term.focusReport(false)]).toEqual(["", ""]);
  term.free();
});

test("the page decides whether a focus change reaches the program: focusReport and disableStdin", () => {
  const term = ghostty.createTerminal({ cols: 80, rows: 24 });
  term.write("\x1b[?1004h");
  const encode = (focused: boolean) => term.focusReport(focused);
  const send = (focusReport: boolean, disableStdin: boolean) =>
    [true, false].map((focused) => focusReportOf(encode, focused, { focusReport, disableStdin }));
  expect(send(true, false)).toEqual(["\x1b[I", "\x1b[O"]);
  expect(send(false, false)).toEqual(["", ""]);
  expect(send(true, true)).toEqual(["", ""]);
  term.free();
});

/** A host element with one element inside it (the textarea), and an element elsewhere on the page. */
function page(): { host: FocusHost; textarea: object; elsewhere: object; move(type: "focusin" | "focusout", relatedTarget: object | null): void } {
  const textarea = {};
  const elsewhere = {};
  const target = new EventTarget();
  const document = { activeElement: null };
  const host = Object.assign(target, {
    ownerDocument: document,
    contains: (node: unknown) => node === host || node === textarea,
  }) as unknown as FocusHost;
  const move = (type: "focusin" | "focusout", relatedTarget: object | null) => {
    target.dispatchEvent(Object.assign(new Event(type), { relatedTarget }));
  };
  return { host, textarea, elsewhere, move };
}

test("the host and its textarea are one focus: only entering and leaving them are changes", () => {
  const { host, textarea, elsewhere, move } = page();
  const changes: boolean[] = [];
  const stop = watchFocus(host, (focused) => changes.push(focused));

  move("focusin", elsewhere); // a click on the terminal focuses the host
  move("focusout", textarea); // the host hands focus to its textarea
  move("focusin", host);
  move("focusout", null); // another window takes focus
  move("focusin", null); // and gives it back
  move("focusout", elsewhere); // tab to another control
  expect(changes).toEqual([true, false, true, false]);

  stop();
  move("focusin", elsewhere);
  expect(changes).toEqual([true, false, true, false]);
});

test("a host that already has focus when watched reports leaving it first", () => {
  const { host, elsewhere, move } = page();
  (host.ownerDocument as { activeElement: unknown }).activeElement = host;
  const changes: boolean[] = [];
  watchFocus(host, (focused) => changes.push(focused));
  move("focusin", null);
  move("focusout", elsewhere);
  expect(changes).toEqual([false]);
});
