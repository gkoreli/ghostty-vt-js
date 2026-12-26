/** A private snapshot that only the output queue can reach during parsing.
 * A clipboard callback can transfer the caller's array, never this one. */
export class QueuedBytes extends Uint8Array {}

/** Join owned parts into one value. A single part already belongs to the recipient. */
export function joinBytes(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0];
  const whole = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}
