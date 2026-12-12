import { expect, test } from "bun:test";
import { InputHandler } from "../src/browser-terminal/input-handler.ts";
import type { PtyData } from "../src/browser-terminal/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";

test("a read-only pane leaves focus traversal to the browser and handles paging locally", async () => {
  const t = await headlessTerminal({ disableStdin: true });
  const target = new EventTarget();
  const output: string[] = [], pages: number[] = [];
  const input = new InputHandler(t["ghostty"]!, target as HTMLElement, {
    terminal: () => t.wasmTerm!,
    platform: () => ({ mac: false, macOptionIsMeta: false }),
    readOnly: () => !!t.options.disableStdin,
    onData: data => output.push(data),
    onPage: direction => pages.push(direction),
    customKeyEventHandler: event => event.altKey,
  });
  const press = (key: string, modifiers: KeyboardEventInit = {}) => {
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      code: key, key, getModifierState: () => false, ...modifiers,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  try {
    expect(press("Tab")).toBe(false);
    expect(press("Tab", { shiftKey: true })).toBe(false);
    expect(press("PageUp", { shiftKey: true })).toBe(true);
    expect(press("PageDown")).toBe(true);
    expect(press("PageUp", { ctrlKey: true })).toBe(false);
    expect(press("PageUp", { isComposing: true })).toBe(false);
    expect(press("PageUp", { altKey: true })).toBe(true); // the host's custom binding
    expect(output).toEqual([]);
    t.options.disableStdin = false;
    expect(press("Tab")).toBe(true);
    expect(press("PageUp", { shiftKey: true })).toBe(true);
    expect(output).toEqual(["\t", "\x1b[5;2~"]);
    expect(pages).toEqual([-1, 1]);
  } finally { input.dispose(); t.dispose(); }
});

test("identical strings retain distinct PTY origins without duplicating onData", async () => {
  const term = await headlessTerminal();
  try {
    const events: PtyData[] = [];
    const data: string[] = [];
    const stream = term.onPtyData(event => events.push(event));
    term.onData(value => data.push(value));
    const reply = "\x1b[1;1R";
    await new Promise<void>(done => term.write("\x1b[6n", done));
    term.input(reply, true);
    term.paste(reply);
    expect(events).toEqual([
      { data: reply, source: "reply" },
      { data: reply, source: "keyboard" },
      { data: " [1;1R", source: "paste" }, // Ghostty sanitizes the ESC in a plain paste.
    ]);
    expect(data).toEqual(events.map(event => event.data));
    stream.dispose();
    term.input("x", true);
    expect(data.at(-1)).toBe("x");
    expect(events).toHaveLength(3);
  } finally { term.dispose(); }
});

test("deferring replies retains all bracketed paste bytes with their origin across reset", async () => {
  const term = await headlessTerminal();
  try {
    const events: PtyData[] = [];
    term.onPtyData(event => events.push(event));
    term.options.deferQueries = true;
    term.reset();
    await new Promise<void>(done => term.write("\x1b[?2004h\x1b[6n", done));
    term.paste("café");
    expect(events.map(event => event.data).join("")).toBe("\x1b[200~café\x1b[201~");
    expect(events.every(event => event.source === "paste")).toBe(true);
    term.options.deferQueries = false;
    await new Promise<void>(done => term.write("\x1b[6n", done));
    expect(events.at(-1)).toEqual({ data: "\x1b[1;1R", source: "reply" });
  } finally { term.dispose(); }
});

test("legacy coordinates that happen to form valid UTF-8 remain two distinct bytes", async () => {
  const t = await headlessTerminal({ cols: 200, rows: 150 });
  const input = new InputHandler(t["ghostty"]!, new EventTarget() as HTMLElement, {
    terminal: () => t.wasmTerm!,
    platform: () => ({ mac: false, macOptionIsMeta: false }),
    onData: (data, source, binary) => t["sendInput"](data, source, binary),
    mouse: {
      getTerminalHandle: () => t.wasmTerm?.handle, hasMouseTracking: () => true,
      getCellDimensions: () => ({ width: 1, height: 1 }),
      getScreenSize: () => ({ width: 200, height: 150 }),
      gridPoint: (x, y) => ({ x, y }),
    },
  });
  const events: PtyData[] = [];
  const click = (clientX: number, clientY: number) => input.reportClick({
    clientX, clientY, altKey: false, shiftKey: false, metaKey: false, ctrlKey: false,
  });
  t.onPtyData(data => events.push(data));
  try {
    await new Promise<void>(done => t.write("\x1b[?1000h", done));
    click(162, 136);
    expect(events[0]).toEqual({ source: "mouse", data: "\x1b[M \xc3\xa9", binary: true });
    expect(events[1]).toEqual({ source: "mouse", data: "\x1b[M#\xc3\xa9", binary: true });
    click(1, 2);
    expect(events[2].binary).toBe(true);
    await new Promise<void>(done => t.write("\x1b[?1005h", done));
    click(1, 2);
    expect(events[4].binary).toBeUndefined();
    await new Promise<void>(done => t.write("\x1b[?1005l\x1b[?1006h", done));
    click(162, 136);
    expect(events[6]).toEqual({ source: "mouse", data: "\x1b[<0;163;137M" });
  } finally { input.dispose(); t.dispose(); }
});
