import { ptyString } from "../browser-terminal/encoding.ts";
import type { ITheme } from "../browser-terminal/interfaces.ts";
import { applyTheme, themeScheme } from "../browser-terminal/theme.ts";
import { installEffects, type InstalledEffects } from "../browser-terminal/vt/effects.ts";
import type { CellPixels, TerminalGrid } from "../protocol/index.ts";
import type { GhosttyExports } from "../wasm/abi.ts";
import type { PtyHandle } from "./index.ts";

/** Query answers from the mirror. No measured client yet means zero device pixels, as on a headless screen. */
export class SessionQueries {
  enabled = true;
  cell: CellPixels = { width: 0, height: 0 };
  private readonly replies: Uint8Array[] = [];
  private flushing = false;
  grid: TerminalGrid;

  constructor(grid: TerminalGrid) {
    this.grid = grid;
  }

  install(exports: GhosttyExports, terminal: number, theme?: ITheme): InstalledEffects {
    applyTheme(exports, terminal, theme);
    const scheme = themeScheme(theme);
    return installEffects(exports, terminal, {
      onWritePty: (bytes) => {
        if (this.enabled) this.replies.push(bytes);
      },
      reportSize: () => ({
        columns: this.grid.cols, rows: this.grid.rows, cellWidth: this.cell.width, cellHeight: this.cell.height,
      }),
      reportColorScheme: () => scheme,
    });
  }

  /**
   * Only after the parser returns and the frame has gone to every client. Even a synchronous pty can now emit
   * output without re-entering the parser or overtaking that frame. New replies append behind those already waiting.
   */
  flush(pty: PtyHandle): void {
    if (this.flushing || this.replies.length === 0) return;
    this.flushing = true;
    try {
      for (const bytes of this.replies) pty.write(ptyString(bytes));
    } finally {
      this.replies.length = 0;
      this.flushing = false;
    }
  }
}
