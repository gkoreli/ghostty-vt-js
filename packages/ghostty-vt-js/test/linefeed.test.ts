import { test, expect } from "bun:test";
import { createTerminalScreen } from "../src/terminal-screen-emulator/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";

test("line-oriented output uses the engine for text, split UTF-8 and changes of newline mode", async () => {
  const t = await headlessTerminal({ convertEol: true });
  const replies: string[] = [];
  t.onData(data => replies.push(data));
  try {
    // No CR insertion in JavaScript, including when a UTF-8 character spans chunks.
    t.write("ab\ncd\r\n");
    t.write(Uint8Array.of(0xc3));
    t.write(Uint8Array.of(0xa9, 10, 97));
    t.write("\x1b[6n\x1b[20$p");
    t.write("\x1b[20l\nx\x1b[6n");
    await new Promise<void>(done => t.write("\x1bcyy\nz\x1b[6n", done));
    expect(replies).toEqual(["\x1b[4;2R", "\x1b[20;1$y", "\x1b[5;3R", "\x1b[2;2R"]);
    t.reset();
    await new Promise<void>(done => t.write("again\nx\x1b[6n", done));
    expect(replies.at(-1)).toBe("\x1b[2;2R");
  } finally { t.dispose(); }
});

test("an output option change takes its place between the writes it affects", async () => {
  const t = await headlessTerminal();
  const replies: string[] = [];
  t.onData(data => replies.push(data));
  try {
    t.write("ab\nc\x1b[6n");
    t.options.convertEol = true;
    t.write(new TextEncoder().encode("de\nf\x1b[6n"));
    t.options.convertEol = false;
    await new Promise<void>(done => t.write("gh\ni\x1b[6n", done));
    expect(replies).toEqual(["\x1b[2;4R", "\x1b[3;2R", "\x1b[4;5R"]);
  } finally { t.dispose(); }
});

test("switching streams resets both screens and history between queued writes", async () => {
  const t = await headlessTerminal({ rows: 4, cols: 24, scrollback: 1000, disableStdin: true });
  const events: string[] = [];
  t.onData(data => events.push(data));
  try {
    t.write("OLD\r\n".repeat(12) + "\x1b[?1049hALT", () => events.push(t.buffer.active.type));
    t.options.convertEol = true;
    t.reset();
    t.write("NEW\nNEXT\x1b[6n");
    t.options.convertEol = false;
    await new Promise<void>(done => t.write("\nx\x1b[6n\x1b[?1049l", done));
    expect(events).toEqual(["alternate", "\x1b[2;5R", "\x1b[3;6R"]);
    expect(t.buffer.active.type).toBe("normal");
    expect(t.buffer.active.baseY).toBe(0);
    expect(t.findPrevious("OLD")).toBe(false);
    expect(t.findPrevious("ALT")).toBe(false);
    expect(t.findPrevious("NEW")).toBe(true);
  } finally { t.dispose(); }
});

test("a snapshot keeps its live mode and takes the receiving pane's reset default", async () => {
  const source = await createTerminalScreen({ columns: 80, rows: 24 });
  const t = await headlessTerminal({ convertEol: true });
  const replies: string[] = [];
  t.onData(data => replies.push(data));
  try {
    source.write("ab");
    t.restore(source.snapshot());
    await new Promise<void>(done => t.write("\nc\x1b[6n\x1bcab\nc\x1b[6n", done));
    expect(replies).toEqual(["\x1b[2;4R", "\x1b[2;2R"]);
  } finally { source.dispose(); t.dispose(); }
});
