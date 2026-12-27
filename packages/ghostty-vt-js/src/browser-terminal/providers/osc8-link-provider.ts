// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/providers/osc8-link-provider.ts
// Substantially rewritten since; this file is ours and does not track that project.
// Modified: typed activate(event: MouseEvent) (TS7006 fix).

/**
 * OSC 8 Hyperlink Provider
 *
 * Detects hyperlinks created with OSC 8 escape sequences.
 * Each row contributes its own segment of a wrapped link.
 *
 * OSC 8 format: \x1b]8;;URL\x07TEXT\x1b]8;;\x07
 *
 * A nonzero hyperlink_id marks a linked cell. Adjacent cells can have
 * different destinations, so compare their URIs when grouping them.
 */

import type { IBufferRange, ILink, ILinkProvider } from '../links.ts';

export class OSC8LinkProvider implements ILinkProvider {
  private terminal: ITerminalForOSC8Provider;

  constructor(terminal: ITerminalForOSC8Provider) {
    this.terminal = terminal;
  }

  /**
   * Provide all OSC 8 link segments on the given buffer row.
   */
  provideLinks(y: number, callback: (links: ILink[] | undefined) => void): void {
    const links: ILink[] = [];
    const visitedPositions = new Set<number>(); // Track which columns we've already processed

    const line = this.terminal.buffer.active.getLine(y);
    if (!line) {
      callback(undefined);
      return;
    }

    // Scan through this line looking for hyperlink_id
    for (let x = 0; x < line.length; x++) {
      // Skip already processed positions
      if (visitedPositions.has(x)) continue;

      const cell = line.getCell(x);
      if (!cell) continue;

      const hyperlinkId = cell.getHyperlinkId();

      // Skip cells without links
      if (hyperlinkId === 0) {
        continue;
      }

      // Get the URI from WASM
      // The y parameter is a buffer row - we need to determine if it's in
      // scrollback or the active viewport and use the appropriate API
      if (!this.terminal.wasmTerm) continue;
      const scrollbackLength = this.terminal.wasmTerm.getScrollbackLength();
      const viewportRow = y - scrollbackLength;

      let uri: string | null;
      if (viewportRow < 0) {
        // Row is in scrollback - use scrollback API
        // y is the buffer row (0 = oldest), scrollback offset is also 0 = oldest
        uri = this.terminal.wasmTerm.getScrollbackHyperlinkUri(y, x);
      } else {
        // Row is in active viewport
        uri = this.terminal.wasmTerm.getHyperlinkUri(viewportRow, x);
      }

      if (uri) {
        // Find the end of this link by scanning forward until we hit a cell
        // without a hyperlink or with a different URI
        let endX = x;
        for (let col = x + 1; col < line.length; col++) {
          const nextCell = line.getCell(col);
          if (!nextCell || nextCell.getHyperlinkId() === 0) break;

          // Check if this cell has the same URI (use appropriate API for scrollback vs viewport)
          const nextUri =
            viewportRow < 0
              ? this.terminal.wasmTerm!.getScrollbackHyperlinkUri(y, col)
              : this.terminal.wasmTerm!.getHyperlinkUri(viewportRow, col);
          if (nextUri !== uri) break;

          endX = col;
        }

        // Mark all columns in this link as visited
        for (let col = x; col <= endX; col++) {
          visitedPositions.add(col);
        }

        const range: IBufferRange = {
          start: { x, y },
          end: { x: endX, y },
        };

        links.push({
          text: uri,
          range,
          activate: (event: MouseEvent) => {
            // Open link if Ctrl/Cmd is pressed
            if (event.ctrlKey || event.metaKey) {
              window.open(uri, '_blank', 'noopener,noreferrer');
            }
          },
        });
      }
    }

    callback(links.length > 0 ? links : undefined);
  }

  dispose(): void {
    // No resources to clean up
  }
}

/**
 * Minimal terminal interface required by OSC8LinkProvider
 */
export interface ITerminalForOSC8Provider {
  buffer: {
    active: {
      length: number;
      getLine(y: number):
        | {
            length: number;
            getCell(x: number):
              | {
                  getHyperlinkId(): number;
                }
              | undefined;
          }
        | undefined;
    };
  };
  wasmTerm?: {
    getHyperlinkUri(row: number, col: number): string | null;
    getScrollbackHyperlinkUri(offset: number, col: number): string | null;
    getScrollbackLength(): number;
  };
}
