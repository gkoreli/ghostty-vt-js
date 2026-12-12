import { Ghostty, type GhosttyTerminal } from "../src/browser-terminal/ghostty.ts";
import type { ITerminalOptions } from "../src/browser-terminal/interfaces.ts";
import { Terminal } from "../src/browser-terminal/terminal.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";

/** A browser terminal with real writes, effects and frame reads, without a DOM or a running paint loop. */
export async function headlessTerminal(options: ITerminalOptions = {}): Promise<Terminal> {
  const ghostty = Ghostty.fromInstance(await instantiateEmulator());
  const { cols = 80, rows = 24, scrollback = 0 } = options;
  const terminal = new Terminal({ ...options, ghostty, cols, rows, scrollback });
  const wasmTerm = ghostty.createTerminal({ cols, rows, maxScrollback: scrollback });
  const renderer = {
    resize() {}, clear() {}, dispose() {},
    render(term: GhosttyTerminal) {
      term.beginFrame();
      term.endFrame();
    },
  };
  // Supply the parts of open() that need a page. As in open(), paint the initial blank screen.
  Object.assign(terminal, {
    isOpen: true, wasmTerm, renderer,
    geometry: { metrics: { width: 8, height: 16 }, devicePixelRatio: 1, applyDecision() {} },
    requestRender() {},
  });
  terminal["installTerminalEffects"]();
  renderer.render(wasmTerm);
  return terminal;
}
