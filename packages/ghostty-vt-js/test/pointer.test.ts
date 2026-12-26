import { expect, test } from "bun:test";
import { InputHandler } from "../src/browser-terminal/input-handler.ts";
import type { PtyData } from "../src/browser-terminal/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";

// One CSS pixel per cell. Drive the real signed encoder, including coordinates too large for legacy reports.
async function surface(modes: string) {
  const t = await headlessTerminal({ cols: 250, rows: 150 });
  const target = new EventTarget() as HTMLElement;
  const events: PtyData[] = [];
  const input = new InputHandler(t["ghostty"]!, target, {
    terminal: () => t.wasmTerm!,
    platform: () => ({ mac: false, macOptionIsMeta: false }),
    onData: (data, source, binary) => t["sendInput"](data, source, binary),
    mouse: {
      hasMouseTracking: () => t.wasmTerm!.hasMouseTracking(),
      mouseShiftCapture: () => t.wasmTerm!.mouseShiftCapture(),
      getCellDimensions: () => ({ width: 1, height: 1 }),
      getScreenSize: () => ({ width: 250, height: 150 }),
      gridPoint: (x, y) => ({ x, y }),
    },
  });
  t.onPtyData(e => events.push(e));
  const write = async (data: string) => {
    await new Promise<void>(done => t.write(data, done));
    input.afterWrite();
  };
  await write("\x1b[?" + modes + "h");
  function send(type: string, init: MouseEventInit = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), { button: 0, buttons: 0, clientX: 1, clientY: 2 }, init);
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return { send, events, write, target, dispose() { input.dispose(); t.dispose(); } };
}

test("the encoder decides which presses exist, including X10 press-only mode", async () => {
  const { send, events, dispose } = await surface("9");
  try {
    send("mousedown", { buttons: 1, ctrlKey: true });
    send("mousemove", { buttons: 1, clientX: 3 });
    send("mouseup");
    expect(events).toEqual([{ source: "mouse", data: "\x1b[M \"#", binary: true }]);
  } finally { dispose(); }
});

test("a filtered legacy press cannot leak a later motion or release at a representable position", async () => {
  const { send, events, dispose } = await surface("1002");
  try {
    send("mousedown", { buttons: 1, clientX: 230 });
    send("mousemove", { buttons: 1 });
    send("mouseup");
    expect(events).toEqual([]);
    send("mousedown", { buttons: 1, clientX: 162, clientY: 136 });
    send("mouseup", { clientX: 162, clientY: 136 });
    expect(events).toEqual([
      { source: "mouse", data: "\x1b[M \xc3\xa9", binary: true },
      { source: "mouse", data: "\x1b[M#\xc3\xa9", binary: true },
    ]);
  } finally { dispose(); }
});

test("a missing physical button ends only that button, without a guessed release", async () => {
  const { send, events, dispose } = await surface("1003;1006");
  try {
    send("mousedown", { button: 2, buttons: 2 });
    send("mousedown", { button: 1, buttons: 6 });
    send("mousemove", { buttons: 2, clientX: 4 });
    send("mouseup", { button: 1, buttons: 2 });
    send("mousemove", { buttons: 0, clientX: 5 });
    send("mouseup", { button: 2 });
    expect(events.map(e => e.data)).toEqual(["\x1b[<2;2;3M", "\x1b[<1;2;3M", "\x1b[<34;5;3M", "\x1b[<35;6;3M"]);
  } finally { dispose(); }
});

test("shifted local presses stay local while an application button remains down", async () => {
  const { send, events, dispose } = await surface("1002;1006");
  try {
    send("mousedown", { button: 1, buttons: 4 });
    send("mousedown", { button: 0, buttons: 5, shiftKey: true });
    send("mousemove", { buttons: 5, clientX: 2, altKey: true });
    send("mouseup", { button: 0, buttons: 4 });
    send("mouseup", { button: 1, ctrlKey: true });
    expect(events.map(e => e.data)).toEqual(["\x1b[<1;2;3M", "\x1b[<41;3;3M", "\x1b[<17;2;3m"]);
  } finally { dispose(); }
});

test("a held gesture uses the live format and ignores unrelated touch cancellations", async () => {
  const { send, events, write, target, dispose } = await surface("1002;1006");
  try {
    send("mousedown", { buttons: 1 });
    target.dispatchEvent(Object.assign(new Event("pointercancel"), { pointerType: "touch" }));
    await write("\x1b[?1006l\x1b[?1005h");
    send("mouseup", { clientX: 162 });
    expect(events).toEqual([
      { source: "mouse", data: "\x1b[<0;2;3M" },
      { source: "mouse", data: "\x1b[M#\u00c3#" },
    ]);
  } finally { dispose(); }
});

test("context menu suppression belongs to one application click, even when the menu follows release", async () => {
  const { send, target, dispose } = await surface("1000;1006");
  try {
    send("mousedown", { button: 2, buttons: 2 });
    send("mouseup", { button: 2 });
    expect(send("contextmenu", { button: 2 })).toBe(true);
    expect(send("contextmenu")).toBe(false);
    send("mousedown", { button: 2, buttons: 2 });
    send("mouseup", { button: 2 });
    target.dispatchEvent(Object.assign(new Event("keydown"), { key: "ContextMenu", code: "ContextMenu", getModifierState: () => false }));
    expect(send("contextmenu")).toBe(false);
  } finally { dispose(); }
});
