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

import type { ILink, ILinkProvider } from '../links.ts';

export class OSC8LinkProvider implements ILinkProvider {
  private terminal: ITerminalForOSC8Provider;

  constructor(terminal: ITerminalForOSC8Provider) {
    this.terminal = terminal;
  }

  /**
   * Provide all OSC 8 link segments on the given buffer row.
   */
  provideLinks(y: number, callback: (links: ILink[] | undefined) => void): void {
    const terminal = this.terminal.wasmTerm;
    const line = this.terminal.buffer.active.getLine(y);
    if (!terminal || !line) return callback(undefined);

    const links: ILink[] = [];
    const row = y - terminal.getScrollbackLength();
    let current: ILink | undefined;
    for (let x = 0; x < line.length; x++) {
      const uri = !line.getCell(x)?.getHyperlinkId() ? null
        : row < 0 ? terminal.getScrollbackHyperlinkUri(y, x) : terminal.getHyperlinkUri(row, x);
      if (!uri) {
        current = undefined;
      } else if (current?.text === uri) {
        current.range.end.x = x;
      } else {
        current = {
          text: uri,
          range: { start: { x, y }, end: { x, y } },
          activate(event) {
            if (event.ctrlKey || event.metaKey) window.open(uri, '_blank', 'noopener,noreferrer');
          },
        };
        links.push(current);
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
