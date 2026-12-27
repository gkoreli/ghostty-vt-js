import { expect, test } from "bun:test";
import { InputHandler } from "../src/browser-terminal/input-handler.ts";
import type { PtyData } from "../src/browser-terminal/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";

test("a one-shot observer cannot skip the transport or add a listener to a reply in flight", async () => {
  const term = await headlessTerminal();
  try {
    const sent: string[] = [], late: string[] = [];
    const once = term.onPtyData(() => {
      once.dispose();
      term.onPtyData(event => late.push(event.data));
    });
    term.onPtyData(event => sent.push(event.data));
    await new Promise<void>(done => term.write("a\x1b[6nb\x1b[6n", done));
    expect(sent).toEqual(["\x1b[1;2R", "\x1b[1;3R"]);
    expect(late).toEqual(["\x1b[1;3R"]);
  } finally { term.dispose(); }
});

test("each registration of the same callback owns its subscription", async () => {
  const term = await headlessTerminal();
  try {
    const sent: string[] = [];
    const send = (event: PtyData) => sent.push(event.data);
    const first = term.onPtyData(send);
    term.onData(data => sent.push("other " + data));
    const second = term.onPtyData(send);
    second.dispose();
    second.dispose();
    term.input("a", true);
    first.dispose();
    term.input("b", true);
    expect(sent).toEqual(["a", "other a", "other b"]);
  } finally { term.dispose(); }
});

test("a reset requested from a bell runs after the parser finishes the current chunk", async () => {
  const term = await headlessTerminal();
  try {
    const events: string[] = [];
    const done = Promise.withResolvers<void>();
    term.onData(data => events.push(data));
    term.onPwdChange(pwd => events.push(pwd));
    const cwd = "\x1b]7;file:///work\x07";
    term.onBell(() => {
      term.reset();
      term.write(cwd + "b\x1b[6n", done.resolve);
    });
    term.write(cwd + "aa\x07a\x1b[6n", () => events.push("parsed"));
    await done.promise;
    expect(events).toEqual(["file:///work", "\x1b[1;4R", "parsed", "file:///work", "\x1b[1;2R"]);
  } finally { term.dispose(); }
});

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
    // Resetting SGR can restore the legacy encoder while the mode 1005 bit is still set.
    await new Promise<void>(done => t.write("\x1b[?1005h\x1b[?1006h\x1b[?1006l", done));
    click(110, 2);
    click(162, 136);
    expect(events[8]).toEqual({ source: "mouse", data: "\x1b[M \x8f#", binary: true });
    expect(events[10]).toEqual(events[0]);
    await new Promise<void>(done => t.write("\x1b[?1005h", done));
    click(162, 136);
    expect(events[12]).toEqual({ source: "mouse", data: "\x1b[M \xc3\xa9" });
  } finally { input.dispose(); t.dispose(); }
});
