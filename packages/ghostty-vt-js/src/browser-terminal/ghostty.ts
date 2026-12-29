import { Ghostty } from "../engine/ghostty.ts";
import { initializedInstance } from "./init.ts";

let ghostty: Ghostty | undefined;

/** Get the shared browser engine. Throws until `init()` completes. */
export function getGhostty(): Ghostty {
  return (ghostty ??= Ghostty.fromInstance(initializedInstance()));
}
