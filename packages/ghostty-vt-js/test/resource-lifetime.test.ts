import { expect, test } from "bun:test";
import { InputHandler } from "../src/browser-terminal/input-handler.ts";
import { GridRef, KeyEncoder, PointTag, VtTerminal } from "../src/browser-terminal/index.ts";
import { Ghostty } from "../src/engine/ghostty.ts";
import { loadEngine, text, until } from "../src/headless/index.ts";
import { GhosttyResult, GhosttySearchOption } from "../src/wasm/abi.ts";
import { instantiateModule } from "../src/wasm/compile.ts";
import { TerminalSearch } from "../src/wasm/search.ts";
import { SelectionGesture } from "../src/wasm/selection.ts";
import { headlessTerminal } from "./headless-terminal.ts";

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
