// What a changed `options` prop does to the terminal that is open (src/react/live-options.ts).
import { expect, test } from "bun:test";

import { applyChanges } from "../src/react/live-options.ts";
import { headlessTerminal } from "./headless-terminal.ts";

function recorder() {
  const set: [string, unknown][] = [];
  return { set, terminal: { options: new Proxy({}, { set: (_, key, value) => { set.push([String(key), value]); return true; } }) } };
}

test("only what differs in value is given to the terminal", () => {
  const { set, terminal } = recorder();
  applyChanges(terminal, { fontSize: 13, theme: { background: "#000" }, ligatures: ["=>"] }, { fontSize: 13, theme: { background: "#000" }, ligatures: ["=>"] });
  expect(set).toEqual([]);
  applyChanges(terminal, { fontSize: 13, theme: { background: "#000" }, ligatures: ["=>"] }, { fontSize: 14, theme: { background: "#fff" }, ligatures: ["=>", "->"] });
  expect(set).toEqual([["fontSize", 14], ["theme", { background: "#fff" }], ["ligatures", ["=>", "->"]]]);
  applyChanges(terminal, undefined, undefined);
  expect(set).toHaveLength(3);
});

test("a function made anew at every render is the one the terminal calls", () => {
  const { set, terminal } = recorder();
  const allow = () => true;
  applyChanges(terminal, { allowUnsafePaste: () => false }, { allowUnsafePaste: allow });
  expect(set).toEqual([["allowUnsafePaste", allow]]);
});

test("an option taken away is the default again", async () => {
  const terminal = await headlessTerminal({ fontSize: 20, theme: { background: "#ffffff" }, linkSchemes: ["vscode"] });
  terminal["renderer"] = Object.assign(terminal["renderer"]!, { setFontSize() {}, setTheme: () => true });
  Object.assign(terminal["geometry"]!, { remeasure: () => false });
  applyChanges(terminal, { fontSize: 20, theme: { background: "#ffffff" }, linkSchemes: ["vscode"] }, {});
  expect(terminal.options.fontSize).toBe(15);
  expect(terminal.options.theme).toEqual({});
  expect(terminal.options.linkSchemes).toBeUndefined();
});
