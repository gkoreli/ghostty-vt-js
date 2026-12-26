// Called by check-scrollback.mjs after the SDK has loaded. Real Chromium input across two panes.
import assert from "node:assert/strict";
import { createHeadlessTerminal } from "../packages/ghostty-vt-js/src/headless/index.ts";

// A session host produces attachments. The browser only needs to consume them.
async function attachments() {
  const source = await createHeadlessTerminal({ columns: 24, rows: 6 });
  try {
    source.write("abcdefghij\x1b[?1002;1006h");
    return { snapshot: Array.from(source.snapshot()), replay: source.replay() };
  } finally {
    source.dispose();
  }
}

export async function checkPointer(page) {
  const { start, end, other } = await page.evaluate(async () => {
    const { Terminal } = await import("/term.js");
    const panes = [];
    for (const left of [10, 420]) {
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;top:10px;left:" + left + "px;width:360px;height:200px";
      document.body.append(host);
      const t = new Terminal({ cols: 24, rows: 6, renderer: "canvas" });
      t.open(host);
      const pane = { host, t, events: [], menus: [], selections: 0 };
      panes.push(pane);
      t.onPtyData((e) => pane.events.push(e));
      t.onSelectionEnd(() => pane.selections++);
      host.addEventListener("contextmenu", (e) => pane.menus.push(e.defaultPrevented));
    }
    window.panes = panes;
    window.writePane = (data, i = 0) => new Promise((resolve) => panes[i].t.write(data, resolve));
    await window.writePane("\x1b[?1002;1006h", 1);
    const at = (i, x) => {
      const cell = panes[i].t.cellClientRect(x, 0);
      return [cell.left + 3, cell.top + 5];
    };
    return { start: at(0, 1), end: at(0, 5), other: at(1, 1) };
  });
  const { mouse, keyboard } = page;
  const write = (data) => page.evaluate((data) => window.writePane(data), data);
  const read = () => page.evaluate(() => window.panes.map((p) => p.events.splice(0)));
  const reports = (...bytes) => bytes.map((data) => ({ source: "mouse", data }));
  const check = async (...bytes) => assert.deepEqual(await read(), [reports(...bytes), []]);
  const begin = async (mode = 1002) => {
    await page.evaluate(async (mode) => {
      const p = window.panes[0];
      p.t.options.disableStdin = false;
      p.t.reset();
      await window.writePane("abcdefghij\x1b[?" + mode + ";1006h");
      p.selections = 0;
      p.menus.length = 0;
    }, mode);
    await mouse.move(...start);
    await read(); // Mode 1003 also sends hover.
  };
  const press = "\x1b[<0;2;1M";
  try {
    for (const mode of [1000, 1002, 1003]) {
      await begin(mode);
      await mouse.down();
      await mouse.move(...other);
      await mouse.up();
      await mouse.move(...end);
      await check(
        press,
        ...(mode === 1000 ? [] : ["\x1b[<32;24;1M"]),
        "\x1b[<0;24;1m",
        ...(mode === 1003 ? ["\x1b[<35;6;1M"] : []),
      );
      await begin(mode);
      await mouse.down();
      await keyboard.down("Shift");
      await mouse.move(...end);
      await mouse.up();
      await keyboard.up("Shift");
      await check(press, ...(mode === 1000 ? [] : ["\x1b[<36;6;1M"]), "\x1b[<4;6;1m");

      await begin(mode);
      await keyboard.down("Shift");
      await mouse.down();
      await keyboard.up("Shift");
      await mouse.move(...end);
      await mouse.up();
      await check();
      const selection = await page.evaluate(() => [window.panes[0].t.getSelection(), window.panes[0].selections]);
      assert.deepEqual(selection, ["bcde", 1]);

      await begin(mode);
      await write("\x1b[>1s");
      await keyboard.down("Shift");
      await mouse.click(...start);
      await keyboard.up("Shift");
      await check("\x1b[<4;2;1M", "\x1b[<4;2;1m");

      await begin(mode);
      await mouse.click(...start, { button: "right" });
      await check("\x1b[<2;2;1M", "\x1b[<2;2;1m");
      assert.deepEqual(await page.evaluate(() => window.panes[0].menus), [true]);
    }

    // A local context menu is still usable. The page cancels it after measuring the SDK's decision.
    await begin();
    await page.evaluate(() => document.addEventListener("contextmenu", (e) => e.preventDefault(), { once: true }));
    await keyboard.down("Shift");
    await mouse.click(...start, { button: "right" });
    await keyboard.up("Shift");
    await check();
    assert.deepEqual(await page.evaluate(() => window.panes[0].menus), [false]);

    await begin();
    await mouse.down();
    await mouse.down({ button: "middle" });
    await mouse.up();
    await mouse.move(...end);
    await mouse.up({ button: "middle" });
    await check(press, "\x1b[<1;2;1M", "\x1b[<0;2;1m", "\x1b[<33;6;1M", "\x1b[<1;6;1m");

    // A read-only viewer can still select, including a double-click on a tracked screen.
    await begin();
    await page.evaluate(() => {
      window.panes[0].t.options.disableStdin = true;
    });
    await mouse.dblclick(...start);
    await check();
    assert.equal(await page.evaluate(() => window.panes[0].t.getSelection()), "abcdefghij");

    // A cancelled selection must neither copy nor claim the next press.
    await begin();
    await keyboard.down("Shift");
    await mouse.down();
    await mouse.move(...end);
    await page.evaluate(() =>
      window.panes[0].host.dispatchEvent(new PointerEvent("pointercancel", { pointerType: "mouse" })),
    );
    await keyboard.up("Shift");
    await mouse.up();
    assert.equal(await page.evaluate(() => window.panes[0].selections), 0);
    await mouse.click(...start);
    await check(press, "\x1b[<0;2;1m");

    // Ending a stream or revoking input must not leave a release waiting for a future program.
    const saved = await attachments();
    for (const reason of [
      "pointercancel",
      "lostpointercapture",
      "blur",
      "readOnly",
      "tracking",
      "reset",
      "snapshot",
      "replay",
      "dispose",
    ]) {
      await begin();
      await mouse.down();
      await page.evaluate(
        async ({ reason, attachment }) => {
          const { t, host } = window.panes[0];
          if (reason === "dispose") t.dispose();
          else if (reason === "snapshot") await new Promise((done) => t.restore(new Uint8Array(attachment), done));
          else if (reason === "replay") await new Promise((done) => t.showAttachment(attachment, done));
          else if (reason === "reset") {
            t.reset();
            await window.writePane("\x1b[?1002;1006h");
          } else if (reason === "tracking") {
            await window.writePane("\x1b[?1002l");
            await window.writePane("\x1b[?1002h");
          } else if (reason === "readOnly") {
            t.options.disableStdin = true;
            t.options.disableStdin = false;
          } else if (reason === "blur") window.dispatchEvent(new Event("blur"));
          else host.dispatchEvent(new PointerEvent(reason, { pointerType: "mouse", bubbles: true }));
        },
        { reason, attachment: saved[reason] },
      );
      await mouse.move(...end);
      await mouse.up();
      await check(press);
    }
    console.log("Chromium pointer gestures passed across panes, Shift changes, menus, chords and cancellation");
  } finally {
    await page.evaluate(() => {
      for (const { t, host } of window.panes) {
        t.dispose();
        host.remove();
      }
      delete window.panes;
      delete window.writePane;
    });
  }
}
