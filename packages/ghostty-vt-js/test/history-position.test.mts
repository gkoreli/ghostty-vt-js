import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { headlessTerminal } from "./headless-terminal.ts";

async function logTerminal() {
  const terminal = await headlessTerminal();
  terminal.options.scrollback = 1000;
  terminal.reset();
  terminal.resize(120, 32);
  // The overlay alone needs a window and a running animation loop.
  terminal["scrollbar"].show = () => {};
  const write = (data: string) => new Promise<void>((done) => terminal.write(data, done));
  let next = 0;
  const append = (count: number) => write(Array.from({ length: count }, () => String(next++) + "\r\n").join(""));
  const active = terminal.buffer.active;
  const row = (index: number) => active.getLine(index)?.translateToString(true);
  const reading = () => row(terminal.getScrollbackLength() - Math.floor(terminal.viewportY));
  return { terminal, active, row, reading, write, append };
}

test("the active buffer exposes the actual live origin and viewport in oldest-first coordinates", async () => {
  const { terminal, active, row, append, write } = await logTerminal();
  try {
    await append(32768);
    const kept = terminal.getScrollbackLength();
    assert.ok(kept > 0);
    assert.equal(row(0), String(32768 + 1 - 32 - kept));
    assert.equal(active.baseY, kept);
    assert.equal(active.viewportY, kept);
    assert.equal(active.length, kept + 32);
    terminal.scrollToLine(7);
    assert.equal(active.viewportY, 7);
    assert.equal(active.baseY, kept);
    await write("\x1b[?1049h");
    assert.equal(terminal.buffer.active.type, "alternate");
    assert.equal(terminal.buffer.active.baseY, 0);
    assert.equal(terminal.buffer.active.viewportY, 0);
    assert.equal(terminal.viewportY, 0);
    await write("\x1b[?1049l");
    assert.equal(active.viewportY, active.baseY);
  } finally { terminal.dispose(); }
});

test("reading follows the same row through a page eviction, then clamps when that row is evicted", async () => {
  const { terminal, reading, row, append, write } = await logTerminal();
  try {
    await append(1031);
    terminal.scrollToLine(terminal.getScrollbackLength() - 12);
    const before = reading();
    assert.equal(before, "988");
    let added = 0;
    while (terminal.getScrollbackLength() >= 1000 + added && added < 1000) {
      await append(32);
      added += 32;
    }
    assert.ok(terminal.getScrollbackLength() < 1000 + added, "observed a page eviction");
    assert.equal(reading(), before);
    assert.equal(terminal.viewportY, 12 + added);
    await append(32);
    assert.equal(reading(), before);
    await append(4096);
    assert.equal(terminal.viewportY, terminal.getScrollbackLength());
    assert.equal(reading(), row(0));
    await write("\x1b[3J");
    assert.equal(terminal.viewportY, 0);
    assert.equal(terminal.getScrollbackLength(), 0);
  } finally { terminal.dispose(); }
});

test("reflow follows the first cell being read, and reset abandons the old screen", async () => {
  const { terminal, reading, write } = await logTerminal();
  try {
    await write(Array.from({ length: 110 }, (_, i) => String(i).padStart(3, "0") + " " + "a".repeat(90) + "\r\n").join(""));
    terminal.scrollToLine(22);
    assert.equal(reading()?.slice(0, 3), "022");
    terminal.resize(60, 32);
    assert.equal(reading()?.slice(0, 3), "022");
    terminal.resize(120, 32);
    assert.equal(reading()?.slice(0, 3), "022");
    terminal.reset();
    assert.equal(terminal.viewportY, 0);
    assert.equal(terminal.buffer.active.baseY, 0);
  } finally { terminal.dispose(); }
});

test("a partial scroll survives a write that does not move the first visible cell", async () => {
  const { terminal, active, append, write } = await logTerminal();
  try {
    await append(100);
    terminal.scrollLines(-0.5);
    assert.equal(terminal.viewportY, 0.5);
    assert.equal(active.viewportY, active.baseY);
    await write("progress");
    assert.equal(terminal.viewportY, 0.5);
    await write("\r\n");
    assert.equal(terminal.viewportY, 1.5);
    assert.equal(active.viewportY, active.baseY - 1);
  } finally { terminal.dispose(); }
});

test("clear runs between the writes on either side of it and keeps existing history", async () => {
  const { terminal, active, row, append, write } = await logTerminal();
  try {
    await append(100);
    const oldest = row(0);
    terminal.write("must be cleared");
    terminal.clear();
    await write("new");
    // Public live rows reflect the last paint. The headless renderer has no animation loop.
    terminal["renderer"]!.render(terminal["wasmTerm"]!, true, terminal.viewportY, terminal);
    assert.equal(row(active.baseY), "new");
    assert.equal(row(0), oldest);
  } finally { terminal.dispose(); }
});
