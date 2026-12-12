/**
 * Optional migration path for standalone browser terminals. The native entry never imports this module.
 * Serve the same /ghostty-vt.wasm as the native API. open() starts initialization. Await ready to handle failure.
 */
import { init, Terminal as NativeTerminal } from '../browser-terminal/index.ts';
import { Adapter, type ITerminalOptions } from './adapter.ts';

export { init, setGhosttyWasmUrl } from '../browser-terminal/index.ts';
export type { IDisposable, IEvent, ITheme } from '../browser-terminal/index.ts';
export type { ITerminalOptions } from './adapter.ts';

export class Terminal extends Adapter {
  constructor(options: ITerminalOptions = {}) {
    super(options, async (given) => {
      await init();
      return new NativeTerminal(given);
    });
  }
}
