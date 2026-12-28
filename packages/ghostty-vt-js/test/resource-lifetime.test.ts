import { expect, test } from "bun:test";
import { InputHandler } from "../src/browser-terminal/input-handler.ts";
import { GridRef, KeyEncoder, PointTag, VtTerminal } from "../src/browser-terminal/index.ts";
import { Ghostty } from "../src/engine/ghostty.ts";
import { loadEngine, text, until } from "../src/headless/index.ts";
import { GhosttyResult, GhosttySearchOption, GhosttyTerminalData } from "../src/wasm/abi.ts";
import { instantiateModule } from "../src/wasm/compile.ts";
import { TerminalSearch } from "../src/wasm/search.ts";
import { SelectionGesture } from "../src/wasm/selection.ts";
import { headlessTerminal, installSelection } from "./headless-terminal.ts";

test("a broken command clock cannot truncate output, lose replies or pair across a gap", async () => {
  const engine = await loadEngine();
  for (const broken of ["start", "end", "nonfinite"]) {
    let reads = 0;
    const t = engine.createTerminal({
      now() {
        reads++;
        if (broken === "nonfinite" && reads === 1) return NaN;
        if (reads === (broken === "start" ? 1 : 2) && broken !== "nonfinite") throw new Error("clock failed");
        return reads;
      },
    });
    const history = t.trackCommands({ sessionId: "test", epoch: "1", capacity: 4, maxOutputLength: 500 });
    const messages: string[] = [];
    t.onReply((bytes) => messages.push(new TextDecoder().decode(bytes)));
    t.onEvent((event) => messages.push(event.type === "shell-step" ? event.step.kind : event.type));
    try {
      expect(() => t.write("\x1b]133;C\x07ok\x1b]133;D;0\x07!\x1b[6n")).toThrow(
        broken === "nonfinite" ? /Invalid command time/ : /clock failed/,
      );
      expect(messages).toEqual(["output", "end", "\x1b[1;4R"]);
      expect(t.screen().lines[0].text).toBe("ok!");
      expect(history.running).toBeUndefined();
      expect(history.last()?.outcome).toBe(broken === "end" ? "interrupted" : undefined);
      t.write("\r\n\x1b]133;C\x07ready\r\n\x1b]133;D;0\x07");
      expect(history.last()?.outcome).toBe("succeeded");
      expect(messages.slice(-3)).toEqual(["output", "end", "command"]);
    } finally {
      t.dispose();
    }
  }
});

test("an option getter that fails during a query reports its error only after later replies", async () => {
  const t = (await loadEngine()).createTerminal({
    get clipboardWrite(): undefined {
      throw new Error("no policy");
    },
  });
  const replies: string[] = [];
  t.onReply((bytes) => replies.push(new TextDecoder().decode(bytes)));
  try {
    expect(() => t.write("\x1b[cnext\x1b[6n")).toThrow("no policy");
    expect(t.screen().lines[0].text).toBe("next");
    expect(replies.at(-1)).toBe("\x1b[1;5R");
  } finally {
    t.dispose();
  }
});

test("advanced consumers retain display types and native class identity", async () => {
  const engine: ConstructorParameters<typeof VtTerminal>[0] = Ghostty.fromInstance(
    await instantiateModule((await loadEngine()).module),
  );
  engine.createRenderState().dispose();
  const terminal = engine.createTerminal();
  const pointTarget: Parameters<typeof GridRef.fromPoint>[0] = terminal;
  const keyTarget: Parameters<KeyEncoder["encodeFor"]>[0] = terminal;
  const keys = engine.createKeyEncoder();
  try {
    expect(terminal instanceof VtTerminal).toBe(true);
    expect(keys instanceof KeyEncoder).toBe(true);
    terminal.write("x");
    terminal.beginFrame();
    expect(pointTarget.getLine(0)?.[0]?.codepoint).toBe(120);
    expect(keyTarget.getCursor().x).toBe(1);
    terminal.endFrame();
    const cell = terminal.gridRef({ tag: PointTag.SCREEN, x: 0, y: 0 });
    try {
      expect(cell instanceof GridRef).toBe(true);
    } finally {
      cell?.dispose();
    }
  } finally {
    keys.dispose();
    terminal.dispose();
  }
});

test("selection checks in streaming panes reuse scratch storage and still read the live engine", async () => {
  const { exports: ex } = await instantiateModule((await loadEngine()).module);
  let allocations = 0,
    reads = 0;
  let whileReading: (() => void) | undefined;
  const ghostty = Ghostty.fromInstance({
    exports: {
      ...ex,
      ghostty_wasm_alloc(size) {
        allocations++;
        return ex.ghostty_wasm_alloc(size);
      },
      ghostty_terminal_get(handle, key, out) {
        const result = ex.ghostty_terminal_get(handle, key, out);
        if (key === GhosttyTerminalData.SELECTION) {
          reads++;
          const nested = whileReading;
          whileReading = undefined;
          nested?.();
        }
        return result;
      },
    },
  });
  const panes = await Promise.all(Array.from({ length: 6 }, () => headlessTerminal({ ghostty, cols: 50, rows: 10 })));
  try {
    for (const pane of panes) {
      installSelection(pane);
      pane.wasmTerm!.write("abcdef");
      expect(pane.hasSelection()).toBe(false);
    }
    const first = panes[0]!;
    const sample = () => {
      allocations = reads = 0;
      let selected = 0;
      for (let i = 0; i < 120; i++) for (const pane of panes) if (pane.hasSelection()) selected++;
      expect([reads, allocations]).toEqual([720, 0]);
      return selected;
    };
    expect(sample()).toBe(0);
    for (const pane of panes) pane.select(1, 0, 3);
    expect(sample()).toBe(720);
    const expected = { start: { x: 1, y: 0 }, end: { x: 3, y: 0 } };
    whileReading = () => {
      ex.memory.grow(1);
      // A title would overwrite the selection's first grid reference if both
      // reads shared the same active slot. The nested calls borrow separately.
      expect(first.wasmTerm!.getTitle()).toBe("");
      expect(first.getSelectionPosition()).toEqual(expected);
    };
    expect(first.getSelectionPosition()).toEqual(expected);
    expect(whileReading).toBeUndefined();
    expect(allocations).toBe(2);
    first.clearSelection();
    expect(sample()).toBe(600);
  } finally {
    for (const pane of panes) pane.dispose();
  }
});

test.each(["continue", "resize", "reset", "dispose", "cancel"] as const)(
  "selection observers can %s during a drag without reusing a retired gesture",
  async (action) => {
    const terminal = await headlessTerminal({ cols: 20, rows: 4 });
    try {
      installSelection(terminal);
      terminal.wasmTerm!.write("select this text");
      const selection = terminal["selection"]!;
      Object.assign(selection["host"], {
        surfacePoint: (x: number, y: number) => ({ x, y }),
        layout: () => ({ originX: 0, originY: 0, cellWidth: 8, cellHeight: 16, columns: 20, rows: 4, topRow: 0 }),
      });
      const pointer = (x: number) => ({ clientX: x, clientY: 6, altKey: false, timeStamp: 1 }) as MouseEvent;
      selection.mouseDown(pointer(1), false);
      const gesture = selection["gesture"]!.gesture;
      let queried = 0,
        notifications = 0;
      // Record the attempt before any call can reach a retired engine handle.
      gesture.autoscroll = () => {
        queried++;
        return "none";
      };
      terminal.onSelectionChange(() => {
        notifications++;
        if (action === "resize") terminal.resize(18, 4);
        if (action === "reset") terminal.reset();
        if (action === "dispose") terminal.dispose();
        if (action === "cancel") selection.cancelMouse();
      });
      selection.mouseMove(pointer(52));
      expect(notifications).toBe(1);
      if (action !== "continue" && action !== "cancel") expect(selection["gesture"]).toBeUndefined();
      expect(queried).toBe(action === "continue" ? 1 : 0);
    } finally {
      terminal.dispose();
    }
  },
);

test("a failed gesture owns neither the gesture nor any earlier event", async () => {
  const { exports: ex } = await instantiateModule((await loadEngine()).module);
  for (const at of [1, 2, 3]) {
    let events = 0,
      freed = 0,
      retired = 0;
    expect(
      () =>
        new SelectionGesture({
          ...ex,
          ghostty_selection_gesture_event_new(...args) {
            return ++events === at ? GhosttyResult.OUT_OF_MEMORY : ex.ghostty_selection_gesture_event_new(...args);
          },
          ghostty_selection_gesture_event_free(event) {
            if (event) freed++;
            ex.ghostty_selection_gesture_event_free(event);
          },
          ghostty_selection_gesture_free(handle, terminal) {
            expect(terminal).toBe(0);
            retired++;
            ex.ghostty_selection_gesture_free(handle, terminal);
          },
        }),
    ).toThrow(/OUT_OF_MEMORY/);
    expect({ events, freed, retired }).toEqual({ events: at, freed: at - 1, retired: 1 });
  }
});

test("a refused mouse option releases all successful native allocations", async () => {
  const { exports: ex } = await instantiateModule((await loadEngine()).module);
  for (const phase of ["scratch", "option", "event"]) {
    let handles = 0,
      storage = 0;
    const engine = Ghostty.fromInstance({
      exports: {
        ...ex,
        ghostty_mouse_encoder_new(...args) {
          handles++;
          return ex.ghostty_mouse_encoder_new(...args);
        },
        ghostty_mouse_encoder_free(ptr) {
          handles--;
          ex.ghostty_mouse_encoder_free(ptr);
        },
        ghostty_mouse_event_new(...args) {
          if (phase === "event") return GhosttyResult.OUT_OF_MEMORY;
          handles++;
          return ex.ghostty_mouse_event_new(...args);
        },
        ghostty_mouse_event_free(ptr) {
          if (ptr) handles--;
          ex.ghostty_mouse_event_free(ptr);
        },
        ghostty_wasm_alloc(size) {
          if (phase === "scratch") return 0;
          storage += size;
          return ex.ghostty_wasm_alloc(size);
        },
        ghostty_wasm_free(ptr, size) {
          storage -= size;
          ex.ghostty_wasm_free(ptr, size);
        },
        ghostty_mouse_encoder_set(...args) {
          return phase === "option" ? GhosttyResult.INVALID_VALUE : ex.ghostty_mouse_encoder_set(...args);
        },
      },
    });
    expect(() => engine.createMouseEncoder()).toThrow(/OUT_OF_MEMORY|INVALID_VALUE/);
    expect({ handles, storage }).toEqual({ handles: 0, storage: 0 });
  }
});

test("a mounted viewer creates encoders on first use only and cannot resurrect them after disposal", async () => {
  const { exports: ex } = await instantiateModule((await loadEngine()).module);
  let keys = 0,
    mice = 0;
  const engine = Ghostty.fromInstance({
    exports: {
      ...ex,
      ghostty_key_encoder_new(...args) {
        keys++;
        return ex.ghostty_key_encoder_new(...args);
      },
      ghostty_mouse_encoder_new(...args) {
        mice++;
        return ex.ghostty_mouse_encoder_new(...args);
      },
    },
  });
  const vt = engine.createTerminal();
  const target = new EventTarget() as HTMLElement;
  const reports: string[] = [];
  const handler = new InputHandler(engine, target, {
    terminal: () => vt,
    platform: () => ({ mac: false, macOptionIsMeta: false }),
    onData: (data) => reports.push(data),
    mouse: {
      hasMouseTracking: () => true,
      mouseShiftCapture: () => false,
      getCellDimensions: () => ({ width: 1, height: 1 }),
      getScreenSize: () => ({ width: 80, height: 24 }),
      gridPoint: (x, y) => ({ x, y }),
    },
  });
  const click = () =>
    handler.reportClick({ clientX: 1, clientY: 1, metaKey: false, shiftKey: false, ctrlKey: false, altKey: false });
  const type = () =>
    target.dispatchEvent(
      Object.assign(new Event("keydown"), { key: "a", code: "KeyA", getModifierState: () => false }),
    );
  try {
    handler.resetMouse();
    handler.afterWrite();
    expect([keys, mice]).toEqual([0, 0]);
    type();
    type();
    expect(reports).toEqual(["a", "a"]);
    expect([keys, mice]).toEqual([1, 0]);
    vt.write("\x1b[?1000;1006h");
    click();
    click();
    expect(reports.length).toBe(6);
    expect([keys, mice]).toEqual([1, 1]);
    handler.dispose();
    click();
    type();
    expect(reports.length).toBe(6);
    expect([keys, mice]).toEqual([1, 1]);
  } finally {
    handler.dispose();
    vt.dispose();
  }
});

test("a failed change of search text preserves the current result and its position", async () => {
  const t = (await loadEngine()).createTerminal();
  const vt = t.vt,
    ex = vt._ghostty.exports;
  let fail = false,
    settings = 0;
  const search = new TerminalSearch(
    {
      ...ex,
      ghostty_search_set(...args) {
        if (args[1] !== GhosttySearchOption.NEEDLE) settings++;
        return fail ? GhosttyResult.OUT_OF_MEMORY : ex.ghostty_search_set(...args);
      },
    },
    vt.handle,
  );
  try {
    t.write("old old new");
    const selected = search.find("old", "older");
    fail = true;
    expect(() => search.find("new", "older")).toThrow(/OUT_OF_MEMORY/);
    expect(search.state()).toEqual(selected);
    expect(settings).toBe(0);
    fail = false;
    expect(search.find("old", "older").index).toBe(1);
    expect(search.find("new", "older").total).toBe(1);
  } finally {
    search.free();
    t.dispose();
  }
});

test("a throwing observer cannot keep a terminal alive or prevent another wait from ending", async () => {
  const t = (await loadEngine()).createTerminal();
  const vt = t.vt;
  t.onActivity((change) => {
    if (change === "end") throw new Error("observer");
  });
  const end = until(t, text("unseen"));
  expect(() => t.dispose()).toThrow("observer");
  await expect(end).rejects.toThrow(/observation ended/);
  expect(() => vt.write("late")).toThrow(/disposed/);
  expect(() => t.screen()).toThrow(/disposed/);
  expect(() => t.dispose()).not.toThrow();
});

test("end notifications cannot roll back a finished reset or restore", async () => {
  const t = (await loadEngine()).createTerminal();
  const sub = t.onActivity((change) => {
    if (change === "end") throw new Error("observer");
  });
  try {
    t.write("saved");
    const bytes = t.snapshot();
    expect(() => t.reset()).toThrow("observer");
    expect(t.screen().lines[0].text).toBe("");
    expect(() => t.restore(bytes)).toThrow("observer");
    t.write("!");
    expect(t.screen().lines[0].text).toBe("saved!");
  } finally {
    sub.dispose();
    t.dispose();
  }
});

test("a throwing add-on still releases the terminal and its peers exactly once", async () => {
  const t = await headlessTerminal();
  const vt = t.wasmTerm!;
  let peers = 0;
  t.loadAddon({
    activate() {},
    dispose() {
      throw new Error("first");
    },
  });
  t.loadAddon({
    activate() {},
    dispose() {
      peers++;
    },
  });
  expect(() => t.dispose()).toThrow("first");
  t.dispose();
  expect(peers).toBe(1);
  expect(() => vt.write("late")).toThrow(/disposed/);
  expect(() => t.loadAddon({ activate() {}, dispose() {} })).toThrow(/disposed/);
});

test("an add-on that fails or closes its terminal during activation is released exactly once", async () => {
  const t = await headlessTerminal();
  let releases = 0;
  const dispose = () => {
    releases++;
  };
  expect(() =>
    t.loadAddon({
      activate() {
        throw new Error("activation");
      },
      dispose,
    }),
  ).toThrow("activation");
  expect(releases).toBe(1);
  t.loadAddon({
    activate() {
      t.dispose();
    },
    dispose,
  });
  t.dispose();
  expect(releases).toBe(2);
});

test("a search-end listener sees the replacement grid and can safely dispose it", async () => {
  const t = await headlessTerminal();
  const old = t.wasmTerm!;
  let replacement = old;
  t.search("text");
  t.onSearchResults(() => {
    replacement = t.wasmTerm!;
    t.dispose();
  });
  t.reset();
  expect(replacement).not.toBe(old);
  for (const vt of [old, replacement]) expect(() => vt.write("late")).toThrow(/disposed/);
});
