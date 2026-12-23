import type { TerminalClient } from "./index.ts";

/** What the host knows of one viewer. A viewer with a name keeps it across its connections. */
export interface Viewer {
  /** The connection it uses now. */
  client: TerminalClient;
  /** How much of its typing the program has. */
  applied: number;
  /** How much of its typing it was told the program has. */
  told: number;
  /** When it was last used, counted in uses of the session. */
  used: number;
  /** It says what its terminal has applied. An older client never does, so its pace is unknown. */
  confirms: boolean;
}

/** How many viewers are remembered. One that was forgotten is told that the session does not know it. */
const REMEMBERED_MOST = 256;

/** The viewers of a session by the names they give themselves (the protocol's rule 6), and the order they were used in. */
export class Viewers {
  private readonly byName = new Map<string, Viewer>();
  private uses = 0;

  /** A new viewer. It counts as used, since somebody has just opened it. */
  meet(client: TerminalClient): Viewer {
    const viewer = { client, applied: 0, told: 0, used: 0, confirms: false };
    this.use(viewer);
    return viewer;
  }

  /** Note `name`'s newest connection, and return the viewer and the connection it replaces, if any. */
  connect(name: string, client: TerminalClient): { viewer: Viewer; known: boolean; replaced: TerminalClient | undefined } {
    const known = this.byName.get(name);
    // A page that reconnects by itself is not in use for that: the viewer keeps its place.
    const viewer = known ?? this.meet(client);
    const replaced = viewer.client === client ? undefined : viewer.client;
    viewer.client = client;
    // To the end of the map: its order is by the last connection.
    this.byName.delete(name);
    this.byName.set(name, viewer);
    if (this.byName.size > REMEMBERED_MOST) this.byName.delete(this.byName.keys().next().value!);
    return { viewer, known: known !== undefined, replaced };
  }

  /** Someone uses this viewer now. False when it was the last one used already. */
  use(viewer: Viewer): boolean {
    if (viewer.used === this.uses && this.uses > 0) return false;
    viewer.used = ++this.uses;
    return true;
  }
}
