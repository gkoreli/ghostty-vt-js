import type { TerminalClient } from "./index.ts";

/** What the host remembers of one viewer: the connection it uses now, how much of its typing the program has, and how much it was told. */
export interface Viewer {
  client: TerminalClient;
  applied: number;
  told: number;
}

/** How many viewers are remembered. One that was forgotten is told that the session does not know it. */
const REMEMBERED_MOST = 256;

/** The viewers of a session by the names they give themselves, across their connections (the protocol's rule 6). */
export class Viewers {
  private readonly byName = new Map<string, Viewer>();

  /** Note `name`'s newest connection, and return the viewer and the connection it replaces, if any. */
  connect(name: string, client: TerminalClient): { viewer: Viewer; known: boolean; replaced: TerminalClient | undefined } {
    const known = this.byName.get(name);
    const viewer = known ?? { client, applied: 0, told: 0 };
    const replaced = viewer.client === client ? undefined : viewer.client;
    viewer.client = client;
    // To the end of the map: its order is by the last connection.
    this.byName.delete(name);
    this.byName.set(name, viewer);
    if (this.byName.size > REMEMBERED_MOST) this.byName.delete(this.byName.keys().next().value!);
    return { viewer, known: known !== undefined, replaced };
  }
}
