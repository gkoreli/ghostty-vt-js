/**
 * Writes src/wasm/abi.ts and src/wasm/abi/, the package's view of libghostty-vt's C ABI, from the pinned release and nothing else
 * (ADR-029 Decision 2):
 *
 * - the release's WebAssembly module (wasm/ghostty-vt.wasm): its own manifest, ghostty_type_json(), gives every enum
 *   with its values, every struct's layout, every alias, packed struct and opaque handle;
 * - the headers at the matching tag (vendor/ghostty/include/ghostty/vt): every GHOSTTY_API function, with the first
 *   sentence of its documentation, and every integer #define.
 *
 * A function is typed for WebAssembly by the C ABI's rules for wasm32, checked against the module: an aggregate
 * passed by value is a pointer, one returned by value is a pointer passed first, and a 64-bit integer is a bigint.
 *
 * Run: bun scripts/generate-abi.ts            (regenerates the bindings)
 *      bun scripts/generate-abi.ts --check    (exits 1 when any committed output differs)
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const PACKAGE = join(import.meta.dir, "..");
const HEADERS = join(PACKAGE, "../../vendor/ghostty/include/ghostty/vt");
const MODULE = join(PACKAGE, "wasm/ghostty-vt.wasm");
const OUTPUT = join(PACKAGE, "src/wasm");

type ManifestType =
  | { kind: "enum"; size: number; prefix: string; underlying: string; values: Record<string, number> }
  | { kind: "struct" | "union"; size: number; align: number; fields: Record<string, { offset: number; size: number; type: string; elem?: string; count?: number }> }
  | { kind: "alias"; size: number; type: string }
  | { kind: "packed"; size: number; underlying: string }
  | { kind: "opaque" | "callback"; size: number };

interface Manifest {
  schema: number;
  abi: { target: string; pointer_size: number; usize_size: number; max_alignment: number; endian: string };
  library_version: string;
  types: Record<string, ManifestType>;
}

// ─── The module's own manifest ───────────────────────────────────────────────

const instance = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(MODULE)), {});
const exports = instance.exports as Record<string, unknown> & { memory: WebAssembly.Memory; ghostty_type_json(): number };
const exportedFunctions = new Map<string, number>(
  Object.entries(exports).flatMap(([name, value]) => (typeof value === "function" ? [[name, (value as (...args: unknown[]) => unknown).length]] : [])),
);

function readCString(pointer: number): string {
  const bytes = new Uint8Array(exports.memory.buffer);
  let end = pointer;
  while (bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(pointer, end));
}

const manifest = JSON.parse(readCString(exports.ghostty_type_json())) as Manifest;
if (manifest.schema !== 1) throw new Error(`ghostty_type_json() schema ${manifest.schema}; this generator reads schema 1.`);
if (manifest.abi.target !== "wasm32" || manifest.abi.pointer_size !== 4) throw new Error(`Not a wasm32 module: ${JSON.stringify(manifest.abi)}`);

// ─── The headers ─────────────────────────────────────────────────────────────

interface HeaderFunction {
  name: string;
  header: string;
  returns: string;
  parameters: { type: string; name: string }[];
  brief: string;
}

function headerFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return headerFiles(path);
    return entry.name.endsWith(".h") ? [path] : [];
  });
}

/** The first sentence of a doc comment, on one line, without Doxygen commands. */
function briefOf(comment: string): string {
  const text = comment
    .replace(/^\/\*\*|\*\/$/g, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, ""))
    .join("\n")
    .split(/\n\s*\n|\n\s*@/)[0]!
    .replace(/\s+/g, " ")
    .replace(/@ref\s+(\S+)/g, "$1")
    .trim();
  const sentence = text.match(/^(.*?[.!?])(\s|$)/);
  return (sentence ? sentence[1]! : text).replaceAll("*/", "* /");
}

function parseParameters(list: string): { type: string; name: string }[] {
  const trimmed = list.trim();
  if (trimmed === "" || trimmed === "void") return [];
  return trimmed.split(",").map((parameter, index) => {
    const match = parameter.trim().match(/^(.*?)([A-Za-z_][A-Za-z0-9_]*)$/);
    if (!match || /[*\s]$/.test(match[1]!) === false) return { type: parameter.trim(), name: `arg${index}` };
    return { type: match[1]!.trim(), name: match[2]! };
  });
}

const functions: HeaderFunction[] = [];
const defines: { name: string; expression: string; header: string; brief: string }[] = [];

for (const path of headerFiles(HEADERS).sort()) {
  const header = relative(join(HEADERS, ".."), path);
  const source = readFileSync(path, "utf8");
  // Comments out of the way first: a doc comment's example code can hold a GHOSTTY_API of its own. Each comment
  // becomes a marker, and a declaration's doc comment is the marker just before it.
  const comments: string[] = [];
  const code = source
    .replace(/\/\*(?:(?!\*\/)[\s\S])*\*\/|\/\/[^\n]*/g, (comment) => ` \u0000${comments.push(comment) - 1}\u0000 `)
    .replace(/^[ \t]*#(?:[^\n]*\\\r?\n)*[^\n]*$/gm, "");
  // eslint-disable-next-line no-control-regex -- NUL delimits a comment index in the preprocessed header.
  for (const match of code.matchAll(/(?:\u0000(\d+)\u0000\s*)?GHOSTTY_API\s+([^;]*?)\s*;/g)) {
    // eslint-disable-next-line no-control-regex -- Remove embedded NUL markers from the prototype.
    const declaration = match[2]!.replace(/\u0000\d+\u0000/g, " ").replace(/GHOSTTY_DEPRECATED(\([^)]*\))?/g, "").replace(/\s+/g, " ").trim();
    const prototype = declaration.match(/^(.*?)\b(ghostty_[a-z0-9_]+)\s*\((.*)\)$/);
    if (!prototype) throw new Error(`Cannot read the declaration in ${header}: ${declaration}`);
    const doc = match[1] === undefined ? undefined : comments[Number(match[1])];
    functions.push({
      name: prototype[2]!,
      header,
      returns: prototype[1]!.trim(),
      parameters: parseParameters(prototype[3]!),
      brief: doc?.startsWith("/**") ? briefOf(doc) : "",
    });
  }
  const joined = source.replace(/\\\r?\n/g, " ");
  for (const match of joined.matchAll(/^#define\s+(GHOSTTY_[A-Z0-9_]+)[ \t]+(.+)$/gm)) {
    const [, name, rest] = match;
    const brief = rest!.match(/\/\*\*<\s*(.*?)\s*\*\//)?.[1] ?? "";
    defines.push({ name: name!, expression: rest!.replace(/\/\*(?:(?!\*\/)[\s\S])*\*\//g, "").trim(), header, brief });
  }
}

// ─── Types for WebAssembly ───────────────────────────────────────────────────

type WasmType = "number" | "bigint" | "void";

const PRIMITIVES: Record<string, WasmType> = {
  void: "void", bool: "number", char: "number", int: "number", unsigned: "number", float: "number", double: "number",
  int8_t: "number", int16_t: "number", int32_t: "number", uint8_t: "number", uint16_t: "number", uint32_t: "number",
  size_t: "number", uintptr_t: "number", int64_t: "bigint", uint64_t: "bigint",
};

const MANIFEST_SCALARS: Record<string, WasmType> = { u8: "number", u16: "number", u32: "number", i8: "number", i16: "number", i32: "number", u64: "bigint", i64: "bigint", bool: "number" };

/** How a C type crosses into WebAssembly: as a value, or (an aggregate) through a pointer. */
function wasmTypeOf(cType: string): { type: WasmType; aggregate: boolean } {
  const base = cType.replace(/\bconst\b/g, "").replace(/\bstruct\b/g, "").trim();
  if (base.includes("*")) return { type: "number", aggregate: false };
  if (base in PRIMITIVES) return { type: PRIMITIVES[base]!, aggregate: false };
  const described = manifest.types[base];
  if (!described) throw new Error(`The manifest does not describe ${base}.`);
  switch (described.kind) {
    case "struct":
    case "union":
      return { type: "number", aggregate: true };
    case "alias":
      return described.type in MANIFEST_SCALARS ? { type: MANIFEST_SCALARS[described.type]!, aggregate: false } : wasmTypeOf(described.type);
    case "packed":
      return { type: described.size > 4 ? "bigint" : "number", aggregate: false };
    case "enum":
    case "opaque":
    case "callback":
      return { type: "number", aggregate: false };
  }
}

interface WasmFunction extends HeaderFunction {
  wasmParameters: { name: string; type: WasmType; cType: string }[];
  wasmReturns: WasmType;
}

const wasmFunctions: WasmFunction[] = functions.map((fn) => {
  const returned = wasmTypeOf(fn.returns);
  const wasmParameters = fn.parameters.map((parameter) => ({ name: parameter.name, type: wasmTypeOf(parameter.type).type, cType: parameter.type }));
  if (returned.aggregate) wasmParameters.unshift({ name: "out", type: "number", cType: `${fn.returns} *` });
  return { ...fn, wasmParameters, wasmReturns: returned.aggregate ? "void" : returned.type };
});

const problems: string[] = [];
for (const fn of wasmFunctions) {
  const arity = exportedFunctions.get(fn.name);
  if (arity === undefined) problems.push(`${fn.name} (${fn.header}) is not exported by the module.`);
  else if (arity !== fn.wasmParameters.length) problems.push(`${fn.name}: the module takes ${arity} parameters, the header gives ${fn.wasmParameters.length}.`);
}
const declared = new Set(wasmFunctions.map((fn) => fn.name));
for (const name of exportedFunctions.keys()) if (!declared.has(name)) problems.push(`${name} is exported by the module and declared in no header.`);
if (problems.length > 0) throw new Error(`The headers and the module disagree:\n${problems.join("\n")}`);

// ─── Integer #defines ────────────────────────────────────────────────────────
const defineValues = new Map<string, number>();
// An expression may name an enumerator, by its C name: the manifest gives each enum's prefix and values.
for (const type of Object.values(manifest.types)) {
  if (type.kind === "enum") for (const [key, value] of Object.entries(type.values)) defineValues.set(`${type.prefix}${key}`, value);
}
const enumerators = new Set(defineValues.keys());
const skipped: string[] = [];
for (const define of defines) {
  let expression = define.expression
    .replace(/ghostty_mode_new\(\s*(\d+)\s*,\s*(true|false)\s*\)/g, (_, value: string, ansi: string) => String((Number(value) & 0x7fff) | ((ansi === "true" ? 1 : 0) << 15)))
    .replace(/\((?:Ghostty[A-Za-z]+|u?int\d+_t)\)/g, "")
    .replace(/\b(0x[0-9a-fA-F]+|\d+)[uUlL]+\b/g, "$1");
  expression = expression.replace(/\bGHOSTTY_[A-Z0-9_]+\b/g, (name) => (defineValues.has(name) ? String(defineValues.get(name)) : name));
  if (!/^[\s0-9a-fA-Fx|&~<>()+-]+$/.test(expression) || /GHOSTTY/.test(expression)) {
    skipped.push(`${define.name} = ${define.expression}`);
    continue;
  }
  const value = Function(`"use strict"; return (${expression});`)() as number;
  if (!Number.isInteger(value)) throw new Error(`${define.name} is not an integer: ${define.expression}`);
  defineValues.set(define.name, value >>> 0 === value || value >= 0 ? value : value >>> 0);
}

// ─── Output ──────────────────────────────────────────────────────────────────

/** A field's type as the manifest gives it, in C's words: `GhosttyString`, `u8 *`, `u64[4]`. */
function describeField(layout: { type: string; elem?: unknown; count?: number }): string {
  const element = (elem: unknown): string => (typeof elem === "string" ? elem : describeField(elem as { type: string; elem?: unknown; count?: number }));
  if (layout.type === "pointer") return `${element(layout.elem)} *`;
  if (layout.type === "array") return `${element(layout.elem)}[${layout.count}]`;
  return layout.type;
}

// Generate the signatures separately so preloading a module can omit struct layouts and terminal selectors.
const generated = new Map<string, string>();
const banner = "// Generated by scripts/generate-abi.ts from libghostty-vt " + manifest.library_version + ". Do not edit.";
const functionLines = [
  banner,
  'import type { GhosttyExports } from "../abi.ts";',
  "",
  `export const LIBRARY_VERSION = ${JSON.stringify(manifest.library_version)};`,
  "",
  'type FunctionName = keyof Omit<GhosttyExports, "memory" | "__indirect_function_table">;',
  "",
  "/** Index by parameter count. Every exported function occurs exactly once. */",
  "export const FUNCTIONS_BY_ARITY: readonly (readonly FunctionName[])[] = [",
];
const byArity = Object.groupBy(wasmFunctions, fn => fn.wasmParameters.length);
const maxArity = Math.max(...wasmFunctions.map(fn => fn.wasmParameters.length));
for (let arity = 0; arity <= maxArity; arity++) {
  const names = (byArity[arity] ?? []).map(fn => fn.name).sort();
  functionLines.push(`  // Arity ${arity}`, "  [", ...names.map(name => `    "${name}",`), "  ],");
}
functionLines.push("];", "");
generated.set("abi/functions.ts", functionLines.join("\n"));

// Import these namespaces directly at each call site. Some bundlers retain an entire
// re-exported namespace for a single read. The full index stays available for ABI checks.
// Reflective tables such as GhosttyKey stay ordinary objects in declaration order.
const selectors = new Set([
  "GhosttyBuildInfo", "GhosttyRenderStateData", "GhosttySnapshotDecoderData", "GhosttyTerminalData", "GhosttyTerminalOption",
]);

const lines: string[] = [];
const out = (line = "") => lines.push(line);
const camel = (name: string) => name.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const types = Object.entries(manifest.types).toSorted(([a], [b]) => a.localeCompare(b));
const aggregates = types.flatMap(([name, type]) =>
  type.kind === "struct" || type.kind === "union" ? [{ name, type }] : [],
);

out("/**");
out(` * libghostty-vt ${manifest.library_version}'s C ABI as WebAssembly sees it. Generated by scripts/generate-abi.ts from`);
out(" * the release's module (its ghostty_type_json() manifest) and the headers at its tag. Do not edit: regenerate.");
out(" *");
out(" * @module wasm/abi");
out(" */");
out();
out('export { LIBRARY_VERSION, FUNCTIONS_BY_ARITY } from "./abi/functions.ts";');
out();
out(`/** The module's ABI: wasm32, ${manifest.abi.pointer_size}-byte pointers, ${manifest.abi.endian}-endian. */`);
out(`export const ABI = ${JSON.stringify({ pointerSize: manifest.abi.pointer_size, usizeSize: manifest.abi.usize_size, maxAlignment: manifest.abi.max_alignment })} as const;`);
out();
out("// ─── Functions ───────────────────────────────────────────────────────────────");
out();
out("/** Every function the module exports, by its C name, typed for WebAssembly. */");
out("export interface GhosttyExports {");
out("  /** The module's linear memory. Its buffer changes when a call grows it: read `memory.buffer` again after any call. */");
out("  readonly memory: WebAssembly.Memory;");
out("  /** The table C function pointers index; JavaScript callbacks are installed into it (wasm/fn-table.ts). */");
out("  readonly __indirect_function_table: WebAssembly.Table;");
for (const fn of wasmFunctions.toSorted((a, b) => a.name.localeCompare(b.name))) {
  const parameters = fn.wasmParameters.map((parameter) => `${camel(parameter.name)}: ${parameter.type}`).join(", ");
  const doc = [fn.brief, `\`${fn.returns} ${fn.name}(${fn.parameters.map((p) => `${p.type} ${p.name}`).join(", ")})\`, ${fn.header}.`].filter(Boolean).join(" ");
  out(`  /** ${doc} */`);
  out(`  ${fn.name}(${parameters}): ${fn.wasmReturns};`);
}
out("}");
out();
out("// ─── Enums ───────────────────────────────────────────────────────────────────");
out();
for (const [name, type] of types) {
  if (type.kind !== "enum") continue;
  const entries = Object.entries(type.values).filter(([key]) => !key.endsWith("MAX_VALUE"));
  out(`/** \`${name}\`: the C enumerators ${type.prefix}*, by their names without the prefix. */`);
  if (selectors.has(name)) {
    const path = `abi/${name}.ts`;
    const members = entries.map(([key, value]) => `export const ${key} = ${value};`);
    generated.set(path, [banner, ...members, ""].join("\n"));
    out(`export * as ${name} from "./${path}";`);
    out(`export type ${name} = (typeof import("./${path}"))[keyof typeof import("./${path}")];`);
    out();
    continue;
  }
  out(`export const ${name} = {`);
  for (const [key, value] of entries) out(`  ${/^[0-9]/.test(key) ? JSON.stringify(key) : key}: ${value},`);
  out("} as const;");
  out(`export type ${name} = (typeof ${name})[keyof typeof ${name}];`);
  out();
}
out("// ─── Integer #defines ────────────────────────────────────────────────────────");
out();
for (const define of defines) {
  if (!defineValues.has(define.name) || enumerators.has(define.name)) continue;
  const value = defineValues.get(define.name)!;
  out(`/** ${define.brief ? `${define.brief}. ` : ""}\`${define.name}\`, ${define.header}. */`);
  out(`export const ${define.name} = ${value > 255 ? `0x${value.toString(16)}` : value};`);
}
out();
out("// ─── Struct layouts ──────────────────────────────────────────────────────────");
out();
out("/** Every struct and union's size, alignment and fields, as the module's manifest gives them. */");
out("export const LAYOUTS = {");
for (const { name, type } of aggregates) {
  const fields = Object.entries(type.fields).map(([field, layout]) => `${field}: { offset: ${layout.offset}, size: ${layout.size}, type: ${JSON.stringify(describeField(layout))} }`);
  out(`  ${name}: { kind: "${type.kind}", size: ${type.size}, align: ${type.align}, fields: { ${fields.join(", ")} } },`);
}
out("} as const;");
out();
out("// Import each layout by name so a read of one field never retains the whole manifest.");
for (const [name, type] of types) {
  if (type.kind === "struct" || type.kind === "union") {
    const fields = Object.entries(type.fields).map(([field, layout]) => `${field}: ${layout.offset}`);
    out(`export const ${name}Layout = { size: ${type.size}, offset: { ${fields.join(", ")} } } as const;`);
  } else {
    out(`export const ${name}Layout = { size: ${type.size} } as const;`);
  }
}
out();
out("// ─── Callbacks ───────────────────────────────────────────────────────────────");
out();
out("/**");
out(" * Every callback typedef's WebAssembly signature, as the manifest gives its parameters and result: the types a");
out(" * JavaScript function installed in the function table must take (wasm/fn-table.ts). `i32` is a pointer, a handle,");
out(" * an enum or a 32-bit integer; `i64` a 64-bit integer.");
out(" */");
out("export const CALLBACKS = {");
for (const [name, type] of types) {
  if (type.kind !== "callback") continue;
  const callback = type as unknown as { params: { type: string }[]; return: { type: string } };
  const valueType = (cType: string): string => {
    if (cType === "f32") return "f32";
    if (cType === "f64") return "f64";
    if (cType === "void") return "";
    const scalar = MANIFEST_SCALARS[cType] ?? (manifest.types[cType] ? wasmTypeOf(cType).type : "number");
    return scalar === "bigint" ? "i64" : "i32";
  };
  const params = callback.params.map((param) => JSON.stringify(valueType(param.type)));
  const result = valueType(callback.return.type);
  out(`  ${name}: { params: [${params.join(", ")}], results: [${result ? JSON.stringify(result) : ""}] },`);
}
out("} as const;");

for (const name of selectors) {
  if (!generated.has(`abi/${name}.ts`)) throw new Error(`Missing selector enum ${name} in the release manifest`);
}
generated.set("abi.ts", `${lines.join("\n")}\n`);
if (process.argv.includes("--check")) {
  for (const [path, content] of generated) {
    if (readFileSync(join(OUTPUT, path), "utf8") !== content) {
      console.error(`src/wasm/${path} differs from the pinned release. Run bun scripts/generate-abi.ts`);
      process.exit(1);
    }
  }
  console.log(`All ${generated.size} ABI files match libghostty-vt ${manifest.library_version}.`);
} else {
  mkdirSync(join(OUTPUT, "abi"), { recursive: true });
  for (const [path, content] of generated) writeFileSync(join(OUTPUT, path), content);
  console.log(`Wrote ${generated.size} ABI files for libghostty-vt ${manifest.library_version} with ${wasmFunctions.length} functions, ${types.filter(([, type]) => type.kind === "enum").length} enums and ${defines.filter((d) => defineValues.has(d.name) && !enumerators.has(d.name)).length} #defines.`);
  if (skipped.length > 0) console.log(`Not integers, left out:\n  ${skipped.join("\n  ")}`);
}
