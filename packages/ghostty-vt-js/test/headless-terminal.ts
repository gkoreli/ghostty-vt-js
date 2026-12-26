import { Ghostty, type GhosttyTerminal } from "../src/engine/ghostty.ts";
import { TerminalSelection, type SelectionHost } from "../src/browser-terminal/selection.ts";
import type { ITerminalOptions } from "../src/browser-terminal/interfaces.ts";
import { Terminal } from "../src/browser-terminal/index.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";

/** A browser terminal with real writes, effects and frame reads, without a DOM or a running paint loop. */
export async function headlessTerminal(options: ITerminalOptions = {}): Promise<Terminal> {
  const ghostty = Ghostty.fromInstance(await instantiateEmulator());
  const { cols = 80, rows = 24, scrollback = 0 } = options;
  const terminal = new Terminal({ ...options, ghostty, cols, rows, scrollback });
  const renderer = {
    resize() {}, clear() {}, dispose() {},
    render(term: GhosttyTerminal) {
      term.beginFrame();
      term.endFrame();
    },
  };
  // Supply the parts of open() that need a page. As in open(), paint the initial blank screen.
  Object.assign(terminal, {
    isOpen: true, renderer,
    geometry: { metrics: { width: 8, height: 16 }, devicePixelRatio: 1, applyDecision() {}, panFor: () => ({ x: 0, y: 0 }) },
    requestRender() {},
  });
  terminal["core"] = terminal["createCore"]();
  renderer.render(terminal.wasmTerm!);
  return terminal;
}

/** Keep the real selection and formatter. Skip only the DOM pointer listeners. */
export function installSelection(terminal: Terminal): void {
  const host: Pick<SelectionHost, "exports" | "terminal" | "setSelection"> = {
    exports: terminal["ghostty"]!.exports,
    terminal: () => terminal.wasmTerm!.handle,
    setSelection: range => terminal["core"]!.setSelection(range),
  };
  terminal["selection"] = Object.assign(Object.create(TerminalSelection.prototype), {
    host, events: { change: () => terminal["selectionChangeEmitter"].fire() }, listeners: [],
  });
}
