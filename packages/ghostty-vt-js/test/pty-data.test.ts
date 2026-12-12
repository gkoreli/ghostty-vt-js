import { expect, test } from "bun:test";
import type { PtyData } from "../src/browser-terminal/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";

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
