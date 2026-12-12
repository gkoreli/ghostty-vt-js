/**
 * Optional migration path for standalone browser terminals. The native entry never imports this module.
 * Serve the same /ghostty-vt.wasm as the native API. open() starts initialization. Await ready to handle failure.
 */
import { init, Terminal as NativeTerminal } from '../browser-terminal/index.ts';
import { Adapter, type ITerminalAddon, type ITerminalOptions } from './adapter.ts';

export { init, setGhosttyWasmUrl } from '../browser-terminal/index.ts';
export type { IBufferRange, IDisposable, IEvent, ITheme } from '../browser-terminal/index.ts';
export type { ITerminalAddon, ITerminalOptions } from './adapter.ts';

export class Terminal extends Adapter {
  constructor(options: ITerminalOptions = {}) {
    super(options, async (given) => {
      await init();
      return new NativeTerminal(given);
    });
  }
}

/** Standalone replacement for @xterm/addon-fit. Only the native geometry owner measures the host. */
export class FitAddon implements ITerminalAddon {
  private terminal?: Terminal;
  activate(terminal: Terminal): void { this.terminal = terminal; }
  proposeDimensions(): { cols: number; rows: number } | undefined { return this.terminal?.proposeDimensions(); }
  fit(): void { this.terminal?.fit(); }
  dispose(): void { this.terminal = undefined; }
}
