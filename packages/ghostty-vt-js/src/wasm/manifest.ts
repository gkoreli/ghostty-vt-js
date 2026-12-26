/**
 * @module wasm/manifest
 *
 * The loaded module's own description of its types, `ghostty_type_json()`, for what the ABI does not freeze: the bit
 * positions of packed values. "Bit positions aren't protected by ABI, so callers should parse them out of the manifest
 * from `ghostty_type_json`" (`render.h`, `GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW`). Struct layouts, enums and
 * functions are frozen within a major version and come from the generated `abi.ts` instead.
 *
 * Read on first use. Keep only the bit fields we actually use.
 */
import type { GhosttyExports } from "./abi.ts";
import { readCString } from "./memory.ts";

/** A field of a packed value: `width` bits from bit `lsb`; a union field also lists its arms, by its tag's values. */
interface PackedBits {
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

/** A bit field, at its position in the whole packed value. */
export interface BitField {
  readonly lsb: number;
  readonly width: number;
}

// A compiled module determines the layouts. Instances never share pointers, memory,
// or tables. External instances without a known module fall back to their own memory.
const modules = new WeakMap<WebAssembly.Memory, WebAssembly.Module>();
const layouts = new WeakMap<WebAssembly.Memory | WebAssembly.Module, CellFields>();

export function recordModule(memory: WebAssembly.Memory, module: WebAssembly.Module): void {
  modules.set(memory, module);
}

export type CellFields = ReturnType<typeof readCellFields>;

export function cellFields(ex: GhosttyExports): CellFields {
  const key = modules.get(ex.memory) ?? ex.memory;
  let fields = layouts.get(key);
  if (!fields) {
    fields = readCellFields(ex);
    layouts.set(key, fields);
  }
  return fields;
}

function readCellFields(ex: GhosttyExports) {
  const manifest = JSON.parse(readCString(ex.memory, ex.ghostty_type_json())) as Manifest;
  const bits = manifest.types.GhosttyCell?.bits;
  function field(name: string, arm?: string, member?: string): BitField {
    const outer = bits?.[name];
    const inner = arm && member ? outer?.arms?.[arm]?.bits[member] : outer;
    if (!outer || !inner) throw new Error(`Missing GhosttyCell field ${[name, arm, member].filter(Boolean).join(".")}`);
    const lsb = arm ? outer.lsb + inner.lsb : outer.lsb;
    const width = inner.width;
    if (!Number.isInteger(lsb) || !Number.isInteger(width) || lsb < 0 || width < 1 || width > 31 || lsb + width > 64) {
      throw new Error(`Invalid GhosttyCell layout for ${name}`);
    }
    return Object.freeze({ lsb, width });
  }
  return Object.freeze({
    contentTag: field("content_tag"),
    codepoint: field("content", "CODEPOINT", "codepoint"),
    styleId: field("style_id"),
    wide: field("wide"),
    hyperlink: field("hyperlink"),
    semantic: field("semantic_content"),
    palette: field("content", "BG_COLOR_PALETTE", "index"),
    red: field("content", "BG_COLOR_RGB", "r"),
    green: field("content", "BG_COLOR_RGB", "g"),
    blue: field("content", "BG_COLOR_RGB", "b"),
  });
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
