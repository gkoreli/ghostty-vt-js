// The headless terminal (ADR-033) through its public entry point only: what a program that embeds it can rely on.
import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  cellsOf,
  createHeadlessTerminal,
  Engine,
  loadEngine,
  parseKey,
  type ClipboardWrite,
  type HeadlessTerminal,
  type HeadlessTerminalOptions,
  type TerminalEvent,
} from "../src/headless/index.ts";

const wasm = new URL("../wasm/ghostty-vt.wasm", import.meta.url);

let engine: Engine;
beforeAll(async () => {
  engine = await loadEngine();
});

const make = (options: HeadlessTerminalOptions = {}) => engine.createTerminal({ columns: 20, rows: 4, ...options });
const text = (bytes: Uint8Array | null) => (bytes === null ? null : new TextDecoder().decode(bytes));
const lines = (terminal: HeadlessTerminal, scrollback = 0) => terminal.screen({ scrollback }).lines.map((line) => line.text);

function listen(terminal: HeadlessTerminal) {
  const events: TerminalEvent[] = [];
  const replies: string[] = [];
  terminal.onEvent((event) => { events.push(event); });
  terminal.onReply((bytes) => { replies.push(text(bytes)!); });
  return { events, replies };
}

// ─── The engine ──────────────────────────────────────────────────────────────

test("a program with the module at hand makes a terminal without waiting", () => {
  const terminal = new Engine(readFileSync(wasm)).createTerminal();
  terminal.write("now");
  expect([terminal.columns, terminal.rows, terminal.screen().lines[0]!.text]).toEqual([80, 24, "now"]);
});

test("the engine loads from wherever the module is", async () => {
  const bytes = readFileSync(wasm);
  using server = Bun.serve({ port: 0, fetch: ({ url }) => (url.endsWith("/no") ? new Response("", { status: 404 }) : new Response(bytes, { headers: { "content-type": "application/wasm" } })) });
  for (const source of [wasm, wasm.href, bytes, await WebAssembly.compile(bytes), new Response(bytes), new URL("/yes", server.url), `${server.url}yes`]) {
    expect((await loadEngine(source)).createTerminal().engineVersion).toBe((await createHeadlessTerminal()).engineVersion);
  }
  await expect(loadEngine(`${server.url}no`)).rejects.toThrow(/404/);
  expect((await loadEngine()).module).toBe((await loadEngine()).module);
});

test("a module that is not this engine is refused with the reason", () => {
  const empty = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  expect(() => new Engine(empty).createTerminal()).toThrow(/ghostty_terminal_new is missing/);
});

// ─── The screen ──────────────────────────────────────────────────────────────

test("the screen is data: text, styles, links, cells and the cursor", () => {
  const terminal = make();
  terminal.write("\x1b[1;31mred\x1b[0m \x1b[48;2;1;2;3m \x1b[0m\r\n\x1b]8;;https://ghostty.org\x07漢字\x1b]8;;\x07\x1b[?25l\x1b[5 q");
  const screen = terminal.screen();
  expect(screen.lines[0]!.spans).toEqual([
    { x: 0, width: 3, cellWidth: 1, text: "red", style: { foreground: 1, bold: true } },
    { x: 3, width: 1, cellWidth: 1, text: " ", style: {} },
    { x: 4, width: 1, cellWidth: 1, text: " ", style: { background: "#010203" } },
  ]);
  expect(cellsOf(screen.lines[1]!)).toEqual([
    { x: 0, width: 2, text: "漢", style: {}, link: "https://ghostty.org" },
    { x: 2, width: 2, text: "字", style: {}, link: "https://ghostty.org" },
  ]);
  expect(screen.cursor).toEqual({ x: 4, y: 1, visible: false, shape: "bar", blinking: true, atPrompt: false });
  expect(JSON.parse(JSON.stringify(screen))).toEqual(screen);
});

test("every way a style can be is in the screen", () => {
  const terminal = make();
  terminal.write("\x1b[1;2;3;4:3;5;7;8;9;53;58;5;2;38;5;200;44mx");
  expect(terminal.screen().lines[0]!.spans[0]!.style).toEqual({
    foreground: 200, background: 4, bold: true, faint: true, italic: true, underline: "curly", underlineColor: 2,
    blink: true, inverse: true, invisible: true, strikethrough: true, overline: true,
  });
});

test("a screen may have a style for every cell", () => {
  const terminal = make({ columns: 50, rows: 40 });
  const colors = Array.from({ length: 2000 }, (_, i) => [i & 0xff, i >> 8, 7 * i & 0xff]);
  terminal.write(colors.map((color) => `\x1b[38;2;${color.join(";")}mx`).join(""));
  expect(terminal.screen().lines.flatMap(cellsOf).map((cell) => cell.style)).toEqual(
    colors.map((color) => ({ foreground: `#${color.map((part) => part.toString(16).padStart(2, "0")).join("")}` })),
  );
});

test("cells a program only gave a background are in the screen", () => {
  const terminal = make({ columns: 6 });
  terminal.write("\x1b[42m\x1b[2K\x1b[2;1H\x1b[48;2;9;8;7m\x1b[K");
  expect(terminal.screen().lines.slice(0, 2).map((line) => line.spans.map(({ x, width, style }) => [x, width, style.background])))
    .toEqual([[[0, 6, 2]], [[0, 6, "#090807"]]]);
});

test("history is read with the screen, and the cursor and the ranges count along", () => {
  const terminal = make({ rows: 3 });
  terminal.write(Array.from({ length: 10 }, (_, i) => `row ${i}`).join("\r\n"));
  const screen = terminal.screen({ scrollback: 2 });
  expect(screen.lines.map((line) => line.text)).toEqual(["row 5", "row 6", "row 7", "row 8", "row 9"]);
  expect([screen.top, screen.history, screen.cursor!.y]).toEqual([5, 7, 4]);
  expect(lines(terminal, Infinity)).toHaveLength(10);
  // A row of the screen, named by its place among all rows, is the same row to the formatter.
  const y = screen.top + 1;
  expect(terminal.format({ range: { start: { x: 0, y }, end: { x: 19, y }, rectangle: false } })).toBe("row 6");
  // Reading history leaves the next reading as it was.
  expect(lines(terminal)).toEqual(["row 7", "row 8", "row 9"]);
});

test("the view scrolls, holds its text while output arrives, and follows again from the bottom", () => {
  const terminal = make({ rows: 2 });
  terminal.write("a\r\nb\r\nc\r\nd");
  terminal.scroll(-1);
  expect(lines(terminal)).toEqual(["b", "c"]);
  terminal.write("\r\ne");
  expect(lines(terminal)).toEqual(["b", "c"]);
  expect(terminal.screen().cursor).toBeNull();
  expect(terminal.format()).toBe("b\nc");
  terminal.scroll("top");
  expect(lines(terminal)).toEqual(["a", "b"]);
  terminal.scroll("bottom");
  expect(lines(terminal)).toEqual(["d", "e"]);
});

test("a line the terminal broke says so, and unwraps", () => {
  const terminal = make({ columns: 5 });
  terminal.write("ab cdefg");
  expect(terminal.screen().lines.slice(0, 2).map(({ text, wraps }) => [text, wraps])).toEqual([["ab cd", true], ["efg", false]]);
  expect([terminal.format(), terminal.format({ unwrap: true })]).toEqual(["ab cd\nefg", "ab cdefg"]);
});

test("what the program asked its terminal for is in the screen", () => {
  const terminal = make();
  expect(terminal.screen()).toMatchObject({ buffer: "primary", modes: { mouseTracking: false, focusEvents: false, bracketedPaste: false } });
  terminal.write("\x1b[?1049h\x1b[?1002h\x1b[?1004h\x1b[?2004h\x1b]2;vim\x07\x1b]7;file:///tmp\x07");
  expect(terminal.screen()).toMatchObject({
    buffer: "alternate", title: "vim", workingDirectory: "file:///tmp", modes: { mouseTracking: true, focusEvents: true, bracketedPaste: true },
  });
});

test("the shell's marks tell its prompt and its input from output", () => {
  const terminal = make();
  terminal.write("\x1b]133;A\x07$ \x1b]133;B\x07ls");
  const { lines: [line], cursor } = terminal.screen();
  expect(line!.spans.map(({ text, semantic }) => [text, semantic])).toEqual([["$ ", "prompt"], ["ls", "input"]]);
  expect(cursor!.atPrompt).toBe(true);
});

test("colors are the theme's, with what the program changed", () => {
  const terminal = make({ theme: { foreground: "#111111", background: "#eeeeee", red: "#ff0000" } });
  terminal.write("\x1b]4;2;#00ff00\x07");
  const { foreground, background, palette } = terminal.colors();
  expect([foreground, background, palette[1], palette[2], palette.length]).toEqual(["#111111", "#eeeeee", "#ff0000", "#00ff00", 256]);
});

test("HTML stands on its own, or leaves the palette to the page", () => {
  const terminal = make({ theme: { red: "#ff0000" } });
  terminal.write("\x1b[31mred");
  expect(terminal.format({ format: "html" })).toContain("--vt-palette-1: #ff0000");
  expect(terminal.format({ format: "html", palette: false })).not.toContain("<style>");
  expect(terminal.format({ format: "ansi" })).toBe("\x1b[0m\x1b[38;5;1mred\x1b[0m");
});

// ─── What a program reports and asks ─────────────────────────────────────────

test("events come in order, and a title or directory only when it changes", () => {
  const terminal = make({ now: () => 7 });
  const { events } = listen(terminal);
  terminal.write("\x1b]2;a\x07\x07\x1b]2;a\x07\x1b]7;file:///x\x07\x1b]9;4;1;50\x07\x1b]133;C;cmdline=make\x07\x1b]133;D;2\x07");
  expect(events).toEqual([
    { type: "title", title: "a" },
    { type: "bell" },
    { type: "working-directory", workingDirectory: "file:///x" },
    { type: "progress", progress: { state: "set", value: 50 } },
    { type: "shell-step", step: { kind: "output", commandLine: "make" } },
    { type: "shell-step", step: { kind: "end", exitCode: 2, error: null } },
    { type: "command", command: { commandLine: "make", exitCode: 2, error: null, startedAt: 7, endedAt: 7 } },
  ]);
});

test("the terminal answers its program", () => {
  const terminal = make({ theme: { background: "#ffffff" }, cellPixels: { width: 8, height: 16 } });
  const { replies } = listen(terminal);
  terminal.write("ab\x1b[6n\x1b[14t\x1b[?996n\x1b]11;?\x07");
  expect(replies).toEqual(["\x1b[1;3R", "\x1b[4;64;160t", "\x1b[?997;2n", "\x1b]11;rgb:ffff/ffff/ffff\x07"]);
});

test("without a theme it says nothing of colors", () => {
  const terminal = make();
  const { replies } = listen(terminal);
  terminal.write("\x1b[?996n\x1b]11;?\x07");
  expect(replies).toEqual([]);
});

test("a listener may use the terminal: what it writes is parsed at once, and heard after what waited", () => {
  const terminal = make();
  const heard: string[] = [];
  terminal.onEvent((event) => {
    if (event.type !== "title") return;
    heard.push(event.title);
    if (event.title === "first") {
      terminal.write("\x1b]2;third\x07x");
      expect(lines(terminal)[0]).toBe("x");
    }
  });
  terminal.write("\x1b]2;first\x07\x1b]2;second\x07");
  expect(heard).toEqual(["first", "second", "third"]);
});

test("a listener's error reaches the caller after everyone heard everything", () => {
  const terminal = make();
  const { events } = listen(terminal);
  terminal.onReply(() => { throw new Error("the pty is gone"); });
  expect(() => terminal.write("\x1b[6n\x07after")).toThrow("the pty is gone");
  expect(events).toEqual([{ type: "bell" }]);
  expect(lines(terminal)[0]).toBe("after");
});

test("a listener may dispose the terminal", () => {
  const terminal = make();
  const { events } = listen(terminal);
  terminal.onEvent(() => terminal.dispose());
  terminal.write("\x07\x07");
  expect(events).toHaveLength(1);
  expect(() => terminal.write("x")).toThrow(/disposed/);
});

test("a clipboard write is the host's decision, and there is no clipboard without one", () => {
  const writes: ClipboardWrite[] = [];
  const write = "\x1b]52;c;aGk=\x07\x1b[c";
  const [open, closed] = [make({ clipboardWrite: (request) => { writes.push(request); return "success"; } }), make()];
  const [granted, none] = [listen(open), listen(closed)];
  open.write(write);
  closed.write(write);
  expect(writes.map(({ location, contents }) => [location, text(contents[0]!.data)])).toEqual([["standard", "hi"]]);
  // DA1 tells the program: 52 is "clipboard access".
  expect([granted.replies, none.replies]).toEqual([["\x1b[?62;22;52c"], ["\x1b[?62;22c"]]);
});

test("a policy that throws or uses the terminal does not disturb the parser", () => {
  const terminal: HeadlessTerminal = make({ clipboardWrite: () => { terminal.write("x"); return "success"; } });
  expect(() => terminal.write("a\x1b]52;c;aGk=\x07b")).toThrow(/clipboardWrite must return/);
  expect(lines(terminal)[0]).toBe("ab");
});

test("commands are tracked while the stream lasts", () => {
  const terminal = make();
  const history = terminal.trackCommands({ sessionId: "s", epoch: "1", capacity: 8, maxTextLength: 100 });
  terminal.write("\x1b]133;C;cmdline=make\x07\x1b]133;D;1\x07");
  expect(history.last()).toMatchObject({ commandLine: "make", outcome: "failed" });
  terminal.reset();
  expect(terminal.commands).toBeUndefined();
  terminal.trackCommands({ sessionId: "s", epoch: "2", capacity: 8 });
});

// ─── Input ───────────────────────────────────────────────────────────────────

test("keys are encoded by the modes the program set", () => {
  const terminal = make();
  const key = (name: string) => text(terminal.encode(parseKey(name)));
  expect([key("ctrl+c"), key("enter"), key("up"), key("a"), key("A"), key("é"), key("alt+b")]).toEqual(["\x03", "\r", "\x1b[A", "a", "A", "é", "\x1bb"]);
  terminal.write("\x1b[?1h\x1b[>1u");
  expect([key("up"), key("ctrl+c")]).toEqual(["\x1b[A", "\x1b[99;5u"]);
  expect(text(terminal.encode({ ...parseKey("a"), action: "release" }))).toBe("");
});

test("the mouse is told in cells, and only to a program that asked", () => {
  const terminal = make({ cellPixels: { width: 9, height: 18 } });
  const press = { type: "mouse", action: "press", button: "left", x: 19, y: 3 } as const;
  expect(terminal.encode(press)).toEqual(new Uint8Array());
  terminal.write("\x1b[?1002h\x1b[?1006h");
  expect(text(terminal.encode(press))).toBe("\x1b[<0;20;4M");
  expect(text(terminal.encode({ ...press, action: "move", x: 18, modifiers: ["shift"] }))).toBe("\x1b[<36;19;4M");
  expect(text(terminal.encode({ ...press, action: "release", x: 18 }))).toBe("\x1b[<0;19;4m");
  // Mode 1002 hears of moves only while a button is held.
  expect(text(terminal.encode({ type: "mouse", action: "move", x: 2, y: 2 }))).toBe("");
  expect(text(terminal.encode({ ...press, button: "wheel-down", x: 0, y: 0 }))).toBe("\x1b[<65;1;1M");
});

test("focus is told to a program that asked", () => {
  const terminal = make();
  const focus = (focused: boolean) => text(terminal.encode({ type: "focus", focused }));
  expect(focus(true)).toBe("");
  terminal.write("\x1b[?1004h");
  expect([focus(true), focus(false)]).toEqual(["\x1b[I", "\x1b[O"]);
});

test("a paste that could run commands is refused until it is allowed", () => {
  const terminal = make();
  const { replies } = listen(terminal);
  expect(text(terminal.paste("ls"))).toBe("ls");
  expect(terminal.paste("ls\n")).toBeNull();
  expect(text(terminal.paste("ls\n", { allowUnsafe: true }))).toBe("ls\r");
  terminal.write("\x1b[?2004h");
  expect(text(terminal.paste("ls\n"))).toBe("\x1b[200~ls\n\x1b[201~");
  expect(terminal.paste("ls\x1b[201~")).toBeNull();
  // Pasted bytes are the caller's to send. They are no answer to the program.
  expect(replies).toEqual([]);
});

// ─── The terminal as a value ─────────────────────────────────────────────────

test("a snapshot becomes the terminal it was taken of, in another size and with the other's options", () => {
  const source = make({ graphemeWidthMethod: "legacy", theme: { background: "#ffffff" } });
  source.write("one\r\n\x1b]2;t\x07\x1b[31mtwo\x1b[1;1H\x1b7\x1b[2;4H\x1b]2;half a ti");
  const target = make({ columns: 10, rows: 3 });
  const { events, replies } = listen(target);
  target.write("old");
  target.restore(source.snapshot());
  expect([target.columns, target.rows, ...lines(target)]).toEqual([10, 3, "one", "two", ""]);
  target.write("tle\x07!\x1b8X\x1b]11;?\x07");
  expect(lines(target)).toEqual(["Xne", "two!", ""]);
  expect(events).toEqual([{ type: "title", title: "t" }, { type: "title", title: "half a title" }]);
  expect(replies).toEqual([]);
  // It can be handed on in turn, between two halves of a sequence too.
  target.write("\x1b]2;aga");
  const third = make();
  third.restore(target.snapshot());
  third.write("in\x07");
  expect(third.screen().title).toBe("again");
});

test("bytes that are no snapshot change nothing", () => {
  const terminal = make();
  terminal.write("still here");
  expect(() => terminal.restore(new Uint8Array([1, 2, 3]))).toThrow();
  expect(lines(terminal)[0]).toBe("still here");
});

test("reset starts over, also in the middle of a sequence", () => {
  const terminal = make({ convertEol: true });
  const { events } = listen(terminal);
  terminal.write("a\nb\x1b[?1049h\x1b]2;title\x07\x1b]2;unfinished");
  terminal.reset();
  terminal.write("a\nb\x1b]2;title\x07");
  expect(terminal.screen()).toMatchObject({ buffer: "primary", history: 0, title: "title", cursor: { x: 1, y: 1 } });
  expect(lines(terminal)).toEqual(["a", "b", "", ""]);
  // The new stream's title is news, though the last one had the same.
  expect(events).toEqual([{ type: "title", title: "title" }, { type: "title", title: "title" }]);
});

// docs/comparison.md lists these as open in xterm.js and absent here.
test("what xterm.js has open issues for: RIS, reports at the last column, the cursor's style, huge counts", () => {
  const terminal = make({ columns: 5 });
  const { replies } = listen(terminal);
  terminal.write("\x1b[?25l\x1b[20h\x1bca\nb"); // #6302: RIS shows the cursor and ends line feed/new line mode
  expect(terminal.screen().cursor?.visible).toBe(true);
  expect(lines(terminal).slice(0, 2)).toEqual(["a", " b"]);
  terminal.write("\x1b[Habcde\x1b[6n"); // #6304: the last column, not the one after it
  terminal.write("\x1b[5 q\x1bP$q q\x1b\\"); // #6305: the style the program set
  expect(replies).toEqual(["\x1b[1;5R", "\x1bP1$r5 q\x1b\\"]);
  const start = performance.now();
  for (const command of "TSLM") terminal.write(`\x1b[2147483647${command}`); // #6317
  expect(performance.now() - start).toBeLessThan(1000);
});

test("resize wraps the text anew and tells a program that asked", () => {
  const terminal = make({ columns: 5 });
  const { replies } = listen(terminal);
  terminal.write("abcdefgh\x1b[?2048h");
  terminal.resize(10, 5, { width: 8, height: 16 });
  expect(lines(terminal)[0]).toBe("abcdefgh");
  expect(replies.at(-1)).toBe("\x1b[48;5;10;80;80t");
  for (const [columns, rows] of [[0, 5], [10, -1], [1.5, 5], [70_000, 5]] as const) expect(() => terminal.resize(columns, rows)).toThrow(RangeError);
  expect([terminal.columns, terminal.rows]).toEqual([10, 5]);
});

test("terminals of one engine know nothing of each other, and dispose is done once", () => {
  const [one, two] = [make(), make()];
  one.write("one");
  two.write("two");
  one.dispose();
  one.dispose();
  expect(lines(two)[0]).toBe("two");
  expect(() => one.screen()).toThrow(/disposed/);
});

test("search gives reusable screen ranges, newest first, without moving the view", () => {
  const t = make({ columns: 12, rows: 4 });
  try {
    t.write("          Error\r\n" + "blank\r\n".repeat(10) + "ERROR error");
    t.scroll("top");
    const top = t.screen().top;
    const hits = t.search("error");
    expect(hits.map(range => t.format({ range, unwrap: true }))).toEqual(["error", "ERROR", "Error"]);
    expect(t.screen().top).toBe(top);
    expect(t.search("")).toEqual([]);
    t.write("\x1b[?1049h\x1b[H東京");
    expect(t.search("error")).toEqual([]);
    expect(t.search("東京")).toHaveLength(1);
    t.write("\x1b[?1049l");
    expect(t.search("error")).toEqual(hits);
  } finally { t.dispose(); }
});

test("search normalizes duplicated and misordered page-boundary ranges", () => {
  const t = make({ columns: 120, rows: 32 });
  try {
    t.write("ordinary\r\n".repeat(382) + "error A\r\nerror B\r\n");
    expect(t.search("error").map(hit => hit.start.y)).toEqual([383, 382]);
    t.reset();
    t.write("ordinary\r\n".repeat(382) + "error" + "x".repeat(116) + "\r\n" + "other\r\n".repeat(30));
    expect(t.search("error").map(hit => hit.start.y)).toEqual([382]);
  } finally { t.dispose(); }
});
