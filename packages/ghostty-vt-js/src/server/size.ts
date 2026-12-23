/**
 * Whose size a session has. Its terminal has one grid and its viewers have many screens, so somebody's proposal counts.
 *
 * The default is tmux's `window-size latest`: the grid fits the screen in use. Someone who types on a laptop gets the
 * laptop's grid, and the phone they left in their pocket shows a part of it. When they pick up the phone it is the
 * phone's.
 */

import { arbitrateGeometry, gridEquals, type CellPixels, type GeometryPolicy, type TerminalGrid } from '../protocol/index.ts';
import type { TerminalClient } from './index.ts';

/** What an attached client's terminal can hold. Watchers have none that counts. */
export interface SizeProposal {
  readonly client: TerminalClient;
  readonly viewport: TerminalGrid;
  readonly cellPixels?: CellPixels | undefined;
}

/**
 * Who decides the size: a named policy, or your own function. It gets the proposals in the order their clients were last
 * used, so `proposals.at(-1)` is the one in use now. Null leaves the size as it is.
 */
export type SizePolicy = GeometryPolicy | ((proposals: readonly SizeProposal[]) => TerminalGrid | null);

/** The grid that `policy` gives, and the cell of the proposal it follows. */
export function decideSize(proposals: readonly SizeProposal[], policy: SizePolicy): { grid: TerminalGrid; cell: CellPixels | undefined } | null {
  const grid = typeof policy === 'function' ? policy(proposals) : arbitrateGeometry(proposals.map(({ viewport }) => viewport), policy);
  if (!grid) return null;
  // The smallest and the largest grid can combine two proposals. The one that gave the columns is the closest.
  const followed = proposals.findLast(({ viewport }) => gridEquals(viewport, grid)) ?? proposals.findLast(({ viewport }) => viewport.cols === grid.cols);
  return { grid, cell: followed?.cellPixels };
}
