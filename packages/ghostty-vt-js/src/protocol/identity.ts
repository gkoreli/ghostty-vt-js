/** A correlation label, also available on pages served over plain HTTP where crypto.randomUUID is absent. */
export function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join("-");
}
