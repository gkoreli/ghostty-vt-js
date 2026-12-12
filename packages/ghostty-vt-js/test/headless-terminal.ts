import { Ghostty, type GhosttyTerminal } from "../src/browser-terminal/ghostty.ts";
import { Terminal } from "../src/browser-terminal/terminal.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";

/** A browser terminal with real writes, effects and frame reads, without a DOM or a running paint loop. */
export async function headlessTerminal(): Promise<Terminal> {
  const ghostty = Ghostty.fromInstance(await instantiateEmulator());
  const grid = { cols: 80, rows: 24 };
  const terminal = new Terminal({ ghostty, ...grid, scrollback: 0 });
  const wasmTerm = ghostty.createTerminal({ ...grid, maxScrollback: 0 });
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
    startRenderLoop() {},
  });
  terminal["installTerminalEffects"]();
  renderer.render(wasmTerm);
  return terminal;
}
