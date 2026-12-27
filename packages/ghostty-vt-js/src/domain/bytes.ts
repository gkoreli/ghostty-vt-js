/** A private snapshot that only the output queue can reach during parsing.
 * A clipboard callback can transfer the caller's array, never this one. */
export class QueuedBytes extends Uint8Array {}

// %TypedArray%.prototype owns these accessors. Call them directly so a
// subclass, an own property or another realm cannot change what we read.
function accessor(key: "length" | "buffer") {
  return Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), key)!.get!;
}
const lengthOf = /* @__PURE__ */ accessor("length");
const bufferOf = /* @__PURE__ */ accessor("buffer");

/** The number of input units the engine will consume. TypedArray.set reads
 * the intrinsic element count even if a caller shadows length on its view. */
export function inputLength(data: string | Uint8Array): number {
  return typeof data === "string" ? data.length : lengthOf.call(data);
}

/** The backing store that allocation, transfer or another agent may change. */
export function inputBuffer(data: Uint8Array): ArrayBufferLike {
  return bufferOf.call(data);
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
