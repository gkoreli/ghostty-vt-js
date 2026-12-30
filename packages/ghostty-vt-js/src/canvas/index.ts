/** Fixed Canvas 2D entry for applications that need no GPU backend. */
import { BrowserTerminal } from '../browser-terminal/terminal.ts';
import { CanvasRenderer } from '../browser-terminal/renderer.ts';
import type { ITerminalOptions as NativeOptions } from '../browser-terminal/interfaces.ts';

export type { ScreenMemory, TerminalMemory } from "../domain/memory.ts";
export { init, isInitialized, setGhosttyWasmUrl } from '../browser-terminal/init.ts';
export type { CommandHistory, CommandId, CommandIndexOptions, CommandOutput, CommandStatus, IndexedCommand, RunningCommand } from '../domain/command-index.ts';
export type { NotificationRequest, ProgramStatus } from '../domain/program.ts';
export type { LineText } from '../browser-terminal/line-text.ts';
export type { PtyData } from '../browser-terminal/terminal.ts';
export type { ITheme, IEvent, IDisposable, SearchResults } from '../browser-terminal/interfaces.ts';

export type ITerminalOptions = Omit<NativeOptions, 'renderer'> & { readonly renderer?: 'canvas' };

export class Terminal extends BrowserTerminal {
  declare readonly options: Required<ITerminalOptions>;

  constructor(options: ITerminalOptions = {}) {
    if (options.renderer !== undefined && options.renderer !== 'canvas') {
      throw new TypeError('Use the package root for auto or gpu rendering.');
    }
    super({ ...options, renderer: 'canvas' }, (canvas, settings) => new CanvasRenderer(canvas, settings));
    Object.defineProperty(this.options, 'renderer', { writable: false });
  }
}
