// Exercise actual pointer handlers and the interval between parsing and paint on both backends.
import assert from "node:assert/strict";

export async function checkLinks(page, renderer) {
  const result = await page.evaluate(async (renderer) => {
    const { Terminal } = await import("/term.js");
    const host = document.querySelector("#host");
    const t = new Terminal({ renderer, cols: 30, rows: 5, cursorBlink: false });
    const opened = [],
      pending = [];
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const settle = async () => {
      await frame();
      await frame();
    };
    const write = async (data) => {
      await new Promise((done) => t.write(data, done));
      await settle();
    };
    const mouse = (type, col = 1) => {
      const rect = t.cellClientRect(col, t.buffer.active.viewportY);
      host.dispatchEvent(new MouseEvent(type, { ctrlKey: true, clientX: rect.left + 2, clientY: rect.top + 2 }));
    };
    const launch = window.open;
    window.open = (uri) => opened.push(uri);
    try {
      t.open(host);
      t.registerLinkProvider({
        provideLinks(row, done) {
          const line = t.lineText(row);
          const text = line.text.trimEnd();
          const range = line.range(0, text.length);
          const cwd = t.workingDirectory;
          if (!range) return done();
          pending.push(() => done([{ text, range, activate: () => opened.push(cwd + "/" + text) }]));
        },
      });

      await write("\x1b]7;file:///src\x07one.ts");
      mouse("mousemove");
      await settle();
      mouse("click");
      await settle();
      const shared = pending.length;
      pending.shift()();
      await settle();
      const active = host.style.cursor;

      // A callback means parsed. During the callback the last painted row
      // can still read one.ts. It cannot populate a cache for two.ts.
      await new Promise((done) =>
        t.write("\rtwo.ts", () => {
          mouse("mousemove");
          done();
        }),
      );
      await settle();
      const between = pending.length;
      const cleared = host.style.cursor;
      mouse("click");
      await settle();
      const old = pending.shift();
      await write("\x1b]7;file:///lib\x07");
      old();
      await settle();
      mouse("click");
      await settle();
      pending.shift()();
      await settle();

      await write("\r\x1b[2Kthree.ts");
      mouse("mousemove");
      await settle();
      mouse("mouseleave");
      pending.shift()();
      await settle();
      const left = host.style.cursor;

      // A stale result cannot open either the original file or a new
      // OSC 8 destination with the same on-screen label.
      await write("\r\x1b[2Kfour.ts");
      mouse("click");
      await settle();
      await write("\r\x1b]8;;https://example.org\x07four.ts\x1b]8;;\x07");
      pending.shift()();
      await settle();
      const before = opened.slice();
      mouse("click");
      await settle();
      // The packed flag is one for *both* links. Only the destination
      // under the pointer should have a blue underline. Sample during
      // onRender, before WebGL releases its frame.
      await write("\r\x1b[2K\x1b[?25l\x1b]8;;https://one.test\x07ONE\x1b]8;;https://two.test\x07TWO\x1b]8;;\x07");
      const canvas = t.renderer.getCanvas();
      const gl = renderer === "gpu" ? canvas.getContext("webgl2") : null;
      const blue = (col) => {
        const rect = t.cellClientRect(col, 0),
          box = canvas.getBoundingClientRect();
        const x = Math.floor(((rect.left + rect.width / 2 - box.left) * canvas.width) / box.width);
        const y = Math.floor(((rect.top - box.top) * canvas.height) / box.height);
        const h = Math.ceil((rect.height * canvas.height) / box.height) + 1;
        const strip = gl ? new Uint8Array(h * 4) : canvas.getContext("2d").getImageData(x, y, 1, h).data;
        if (gl) gl.readPixels(x, canvas.height - y - h, 1, h, gl.RGBA, gl.UNSIGNED_BYTE, strip);
        for (let i = 0; i < strip.length; i += 4) if (strip[i + 2] - strip[i] > 50 && strip[i + 1] > 40) return true;
        return false;
      };
      const underlines = [];
      let painted;
      t.onRender(() => {
        painted = [blue(1), blue(4)];
      });
      for (const col of [1, 4, null]) {
        painted = undefined;
        if (col === null) mouse("mouseleave");
        else mouse("mousemove", col);
        await settle();
        underlines.push(painted);
      }
      return {
        underlines,
        backend: t.renderer.backend,
        shared,
        active,
        cleared,
        between,
        left,
        before,
        opened,
        waiting: pending.length,
      };
    } finally {
      window.open = launch;
      t.dispose();
    }
  }, renderer);
  const before = ["file:///src/one.ts", "file:///lib/two.ts"];
  assert.deepEqual(result, {
    backend: renderer === "canvas" ? "canvas" : "webgl2",
    underlines: [
      [true, false],
      [false, true],
      [false, false],
    ],
    shared: 1,
    active: "pointer",
    cleared: "text",
    between: 0,
    left: "text",
    before,
    opened: [...before, "https://example.org"],
    waiting: 0,
  });
}
