import { expect, test } from "bun:test";
import { createDemoPrompt } from "../demo/demo-prompt.ts";
import { headlessTerminal } from "./headless-terminal.ts";

test("the demo hands the same terminal back to the user after each playback", async () => {
  const terminal = await headlessTerminal();
  let done = Promise.withResolvers<void>();
  let results = 0;
  const prompt = createDemoPrompt(terminal, {
    status: { textContent: "" }, reducedMotion: true,
    controls(busy) { if (!busy) done.resolve(); },
    fail(error) { done.reject(error); },
    async results() { results++; },
  });
  const type = (keys: string) => terminal.input(keys, true);
  const enter = async () => {
    done = Promise.withResolvers<void>();
    type("\r");
    await done.promise;
  };
  try {
    type("ignored\r");
    await prompt.open();
    type("echo first");
    await enter();
    type("unfinished");
    prompt.suspend();
    type("ignored\r");
    terminal.write("\r\nDemo complete");
    await prompt.open();
    type("\x1b[A");
    type("\x7f!");
    await enter();
    type("echo 漢e\u0301");
    type("\x7f");
    await enter();
    type("results");
    await enter();
    expect(results).toBe(1);
    terminal.resize(80, 25); // Paint once in the headless fixture.
    const screen = Array.from({ length: terminal.rows }, (_, i) =>
      terminal.buffer.active.getLine(i)?.translateToString(true)).join("\n");
    expect(screen).toContain("echo first\nfirst");
    expect(screen).toContain("Demo complete\nghostty ❯ echo firs!\nfirs!");
    expect(screen).toContain("echo 漢\n漢");
    expect(screen).not.toContain("ignored");
    expect(screen).not.toContain("Unknown");
  } finally {
    terminal.dispose();
  }
});
