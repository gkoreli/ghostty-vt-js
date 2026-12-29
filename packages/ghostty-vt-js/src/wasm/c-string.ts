/** Read a NUL-terminated UTF-8 string the module returned, such as `ghostty_version()` or `ghostty_type_json()`. */
export function readCString(memory: WebAssembly.Memory, pointer: number): string {
  const view = new Uint8Array(memory.buffer);
  const end = view.indexOf(0, pointer);
  if (pointer < 0 || end < 0) throw new RangeError("Invalid or unterminated native string");
  return new TextDecoder().decode(view.subarray(pointer, end));
}
