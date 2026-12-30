// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/link-detector.ts
// Substantially rewritten since; this file is ours and does not track that project.

import type { IBufferNamespace } from './interfaces.ts';
import type { ILink, ILinkProvider } from './links.ts';

/** Each completed entry belongs to the provider at the same index. A scan
 * also identifies the version of the row for which those answers are valid. */
interface RowScan {
  results: ILink[][];
  pending?: Promise<ILink[]>;
  cancel?: () => void;
}

export function covers(link: ILink, col: number, row: number): boolean {
  const { start, end } = link.range;
  return (row > start.y || (row === start.y && col >= start.x)) &&
    (row < end.y || (row === end.y && col <= end.x));
}

/** A click and a hover at different columns can share a provider request.
 * Explicit links take priority without waiting for a filesystem lookup. */
export class LinkDetector {
  private readonly providers: ILinkProvider[] = [];
  private readonly scans = new Map<number, RowScan>();
  // Only a provider that returned a range across rows can answer for another row.
  private readonly spanning = new Set<RowScan>();
  private readonly pressed = new Set<RowScan>();
  private readonly terminal: ITerminalForLinkDetector;

  constructor(terminal: ITerminalForLinkDetector) {
    this.terminal = terminal;
  }

  registerProvider(provider: ILinkProvider): void {
    this.providers.push(provider);
    this.invalidateCache();
  }

  /** Zero-based column and absolute buffer row. */
  getLinkAt(col: number, row: number): Promise<ILink | undefined> {
    return this.lookup(col, row, false);
  }

  protected async lookup(col: number, row: number, click: boolean): Promise<ILink | undefined> {
    const line = this.terminal.buffer.active.getLine(row);
    if (!line || col < 0 || col >= line.length || !line.getCell(col)) return;

    let scan = this.scans.get(row);
    if (!scan) {
      scan = { results: [] };
      this.scans.set(row, scan);
    }
    const hit = (link: ILink) => covers(link, col, row);
    for (const [index, provider] of this.providers.entries()) {
      for (const other of this.spanning) {
        const found = other.results[index]?.find(hit);
        if (found) return found;
      }
      if (!scan.results[index]) {
        if (click) this.pressed.add(scan);
        const links = await (scan.pending ?? this.query(row, scan, provider));
        // Only the original click can still use this answer, after confirming
        // the row again. Never ask another provider about the replacement.
        if (this.scans.get(row) !== scan) return click ? links.find(hit) : undefined;
      }
      const found = scan.results[index]?.find(hit);
      if (found) return found;
    }
    return;
  }

  private query(row: number, scan: RowScan, provider: ILinkProvider): Promise<ILink[]> {
    const request = Promise.withResolvers<ILink[] | undefined>();
    // Install before invoking the provider. It can answer synchronously,
    // request the same row, throw, or cause the terminal to be reset.
    scan.cancel = () => request.resolve(undefined);
    scan.pending = this.receive(row, scan, request.promise);
    try { provider.provideLinks(row, request.resolve); }
    catch (error) { request.reject(error); }
    return scan.pending;
  }

  private async receive(row: number, scan: RowScan, answer: Promise<ILink[] | undefined>): Promise<ILink[]> {
    try {
      const links = await answer ?? [];
      if (this.scans.get(row) === scan) {
        if (links.some(({ range }) => range.start.y !== row || range.end.y !== row)) this.spanning.add(scan);
        scan.results.push(links);
      }
      return links;
    } finally {
      // Publish the answer and retire its request in the same turn. A new
      // reader must never mistake this request for the next provider's.
      this.pressed.delete(scan);
      scan.cancel = undefined;
      scan.pending = undefined;
    }
  }

  /** Late answers can never populate a new scan at the same coordinates. */
  invalidateCache(): void {
    for (const scan of this.pressed) scan.cancel?.();
    this.pressed.clear();
    this.expireRows();
  }

  protected expireRows(): void {
    for (const scan of this.scans.values()) if (!this.pressed.has(scan)) scan.cancel?.();
    this.scans.clear();
    this.spanning.clear();
  }

  /** A change inside a multiline link invalidates its originating scan.
   * Until a pending answer arrives we do not know which rows it spans. */
  invalidateRows(startRow: number, endRow: number): void {
    for (const [row, scan] of this.scans) {
      if (!scan.pending && (row < startRow || row > endRow) &&
          !(this.spanning.has(scan) && scan.results.some(links =>
            links.some(({ range }) => range.start.y <= endRow && range.end.y >= startRow)))) continue;
      scan.cancel?.();
      this.scans.delete(row);
      this.spanning.delete(scan);
    }
  }

  dispose(): void {
    this.invalidateCache();
    let first: { error: unknown } | undefined;
    for (const provider of this.providers.splice(0)) {
      try { provider.dispose?.(); }
      catch (error) { first ??= { error }; }
    }
    if (first) throw first.error;
  }
}

interface LinkSurface {
  readonly buffer: IBufferNamespace;
  readonly workingDirectory: string;
}

/** A browser shows the last painted cells. A directory report and the
 * history depth follow parsing, so a new lookup waits for a coherent view. */
export class TerminalLinks extends LinkDetector {
  private readonly surface: LinkSurface;
  private view = 0;
  private revision = 0;
  private awaitingPaint = false;
  private frame?: PromiseWithResolvers<void>;

  constructor(surface: LinkSurface) {
    super(surface);
    this.surface = surface;
  }

  /** Content can change without moving the pointer. */
  output(): void {
    this.revision++;
    this.awaitingPaint = true;
    this.expireRows();
  }

  /** Resets, reflow and viewport changes invalidate even an identical row. */
  override invalidateCache(): void {
    this.view++;
    this.frame?.resolve();
    this.frame = undefined;
    super.invalidateCache();
  }

  replaceView(): void {
    this.awaitingPaint = true;
    this.invalidateCache();
  }

  painted(held: boolean): void {
    this.awaitingPaint = held;
    if (held) return;
    this.frame?.resolve();
    this.frame = undefined;
  }

  get ready(): boolean { return !this.awaitingPaint; }

  /** A click owns one answer. Output elsewhere can invalidate a hover
   * without cancelling a slow lookup or running it against a new directory. */
  async click(col: number, y: number, activate: (link: ILink) => void): Promise<void> {
    if (!this.ready) return;
    const { view, revision, surface } = this;
    const { workingDirectory, buffer: { active } } = surface;
    const row = active.viewportY + y;
    const line = active.getLine(row);
    if (!line) return;
    const link = await this.lookup(col, row, true);
    if (!link || view !== this.view) return;
    if (revision !== this.revision) {
      // Wait for an actual paint, including a synchronized-output hold.
      if (!this.ready) await (this.frame ??= Promise.withResolvers<void>()).promise;
      if (!this.ready || view !== this.view || active !== surface.buffer.active ||
          row !== active.viewportY + y || workingDirectory !== surface.workingDirectory ||
          link.range.start.y !== row || link.range.end.y !== row) return;
      // An identical label can have a different OSC 8 destination.
      const current = active.getLine(row);
      if (!current || line.getCell(col)?.getHyperlinkId() || current.getCell(col)?.getHyperlinkId() ||
          line.translateToString() !== current.translateToString()) return;
    }
    activate(link);
  }
}

/**
 * Minimal terminal interface required by LinkDetector
 * Keeps coupling low and testing easy
 */
export interface ITerminalForLinkDetector {
  buffer: {
    active: {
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
}
