/** A private snapshot that only the output queue can reach during parsing.
 * A clipboard callback can transfer the caller's array, never this one. */
export class QueuedBytes extends Uint8Array {}

/** The number of input units the engine will consume. TypedArray.set reads
 * the intrinsic element count even if a caller shadows length on its view. */
export function inputLength(data: string | Uint8Array): number {
  return typeof data === "string" ? data.length : Reflect.get(Uint8Array.prototype, "length", data);
}

/** The backing store that allocation, transfer or another agent may change. */
export function inputBuffer(data: Uint8Array): ArrayBufferLike {
  return Reflect.get(Uint8Array.prototype, "buffer", data);
}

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
