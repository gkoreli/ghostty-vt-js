import { test, expect } from "bun:test";
import { loadEngine } from "../src/headless/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";

const title = "\x1b]2;build\x07";
const directory = "\x1b]7;file://remote/a%20b\x1b\\";
const hard = "\x1bc";
const soft = "\x1b[!p";

test("RIS clears the reported title and working directory while DECSTR leaves both alone", async () => {
  const engine = await loadEngine();
  const t = engine.createTerminal();
  const reports: string[] = [];
  try {
    t.onEvent((event) => {
      if (event.type === "title") reports.push("title " + event.title);
      if (event.type === "working-directory") reports.push("cwd " + event.workingDirectory);
    });
    t.write(title + directory + soft + title + directory);
    const set = ["title build", "cwd file://remote/a%20b"];
    expect(reports).toEqual(set);
    expect(t.screen()).toMatchObject({ title: "build", workingDirectory: "file://remote/a%20b" });
    t.write("\x1b");
    t.write("c" + hard + title + directory);
    expect(reports).toEqual([...set, "title ", "cwd ", ...set]);
    t.write(hard);
    expect(t.screen()).toMatchObject({ title: "", workingDirectory: "" });
    expect(t.workingDirectory).toBe("");
  } finally {
    t.dispose();
  }
});

test("the current directory stays raw through late reads, explicit clearing, replacement and restore", async () => {
  const engine = await loadEngine();
  const source = engine.createTerminal({ columns: 40, rows: 4 });
  const t = await headlessTerminal({ cols: 40, rows: 4 });
  const write = (s: string) => new Promise<void>((done) => t.write(s, done));
  const seen: string[] = [];
  try {
    expect(t.workingDirectory).toBe("");
    await write(directory);
    expect(t.workingDirectory).toBe("file://remote/a%20b");
    t.onPwdChange((value) => seen.push(value));
    await write(soft);
    expect(t.workingDirectory).toBe("file://remote/a%20b");
    await write("\x1b]7;\x07");
    expect(t.workingDirectory).toBe("");
    await write("\x1b]9;9;/path with space\x07");
    expect(t.workingDirectory).toBe("/path with space");
    await write(hard);
    expect(t.workingDirectory).toBe("");
    await write("\x1b]1337;CurrentDir=/again\x07");
    expect(t.workingDirectory).toBe("/again");
    expect(seen).toEqual(["", "/path with space", "", "/again"]);
    t.reset();
    expect(t.workingDirectory).toBe("");
    source.write(directory);
    const snap = source.snapshot();
    await new Promise<void>((done) => t.restore(snap, done));
    expect(t.workingDirectory).toBe("file://remote/a%20b");
    await write(hard);
    expect(t.workingDirectory).toBe("");
  } finally {
    t.dispose();
    source.dispose();
  }
});
