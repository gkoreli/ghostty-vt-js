/**
 * @module wasm/manifest
 *
 * The loaded module's own description of its types, `ghostty_type_json()`, for what the ABI does not freeze: the bit
 * positions of packed values. "Bit positions aren't protected by ABI, so callers should parse them out of the manifest
 * from `ghostty_type_json`" (`render.h`, `GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW`). Struct layouts, enums and
 * functions are frozen within a major version and come from the generated `abi.ts` instead.
 *
 * Read once per module instance, on first use.
 */
import type { GhosttyExports } from "./abi.ts";
import { readCString } from "./memory.ts";

/** A field of a packed value: `width` bits from bit `lsb`; a union field also lists its arms, by its tag's values. */
export interface PackedBits {
  readonly lsb: number;
  readonly width: number;
  readonly arms?: Readonly<Record<string, { readonly bits: Readonly<Record<string, PackedBits>> }>>;
}

interface ManifestType {
  readonly kind: string;
  readonly bits?: Readonly<Record<string, PackedBits>>;
}

interface Manifest {
  readonly schema: number;
  readonly types: Readonly<Record<string, ManifestType>>;
}

const manifests = new WeakMap<WebAssembly.Memory, Manifest>();

function manifestOf(exports: GhosttyExports): Manifest {
  let manifest = manifests.get(exports.memory);
  if (manifest === undefined) {
    manifest = JSON.parse(readCString(exports.memory, exports.ghostty_type_json())) as Manifest;
    manifests.set(exports.memory, manifest);
  }
  return manifest;
}

/** A bit field, at its position in the whole packed value. */
export interface BitField {
  readonly lsb: number;
  readonly width: number;
}

/**
 * Where a field of a packed type sits, as the loaded module says: `packedField(exports, "GhosttyCell", "style_id")`,
 * or a field inside a union arm, `packedField(exports, "GhosttyCell", "content", "CODEPOINT", "codepoint")`.
 *
 * @throws {Error} If the module describes no such field.
 */
export function packedField(exports: GhosttyExports, type: string, field: string, arm?: string, armField?: string): BitField {
  const bits = manifestOf(exports).types[type]?.bits;
  const outer = bits?.[field];
  if (outer === undefined) throw new Error(`libghostty-vt's manifest has no packed field ${type}.${field}.`);
  if (arm === undefined || armField === undefined) return { lsb: outer.lsb, width: outer.width };
  const inner = outer.arms?.[arm]?.bits[armField];
  if (inner === undefined) throw new Error(`libghostty-vt's manifest has no packed field ${type}.${field}.${arm}.${armField}.`);
  return { lsb: outer.lsb + inner.lsb, width: inner.width };
}

/**
 * Read a bit field of a 64-bit packed value given as its two 32-bit halves, little-endian (`low` holds bits 0 to 31).
 * Two numbers instead of a `bigint` keep a hot loop free of allocation. Fields up to 31 bits wide.
 */
export function readBits(low: number, high: number, field: BitField): number {
  const mask = (1 << field.width) - 1;
  if (field.lsb >= 32) return (high >>> (field.lsb - 32)) & mask;
  if (field.lsb + field.width <= 32) return (low >>> field.lsb) & mask;
  return ((low >>> field.lsb) | (high << (32 - field.lsb))) & mask;
}
