/**
 * The committed engine is a libghostty-vt release's own file, and the generated ABI is that release's (docs/adr/029).
 *
 * - wasm/ghostty-vt.wasm is the file wasm/release.json names: its sha256, its size, its own ghostty_version().
 * - vendor/ghostty, where the headers come from, is pinned to the commit the release's tag names. Read from the git
 *   index, so it holds without the submodule checked out (CI checks out only its headers); a checkout is checked too.
 * - src/wasm/abi.ts says the same as the module's own manifest, ghostty_type_json(): the version, every enum, every
 *   struct and union layout, every size, and the parameter count of every function.
 * - With the headers checked out, scripts/generate-abi.ts --check: every binding is what the generator makes of them.
 *
 * Run: bun test test/release.test.mts
 */

import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import * as abi from "../src/wasm/abi.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";
import type { ReleaseRecord } from "../scripts/update-wasm.ts";

const PACKAGE = join(import.meta.dir, "..");
const ROOT = join(PACKAGE, "../..");
const record = JSON.parse(readFileSync(join(PACKAGE, "wasm/release.json"), "utf8")) as ReleaseRecord;
const bytes = readFileSync(join(PACKAGE, "wasm/ghostty-vt.wasm"));

function cString(memory: WebAssembly.Memory, pointer: number): string {
  const view = new Uint8Array(memory.buffer);
  let end = pointer;
  while (view[end] !== 0) end++;
  return new TextDecoder().decode(view.subarray(pointer, end));
}

test("wasm/ghostty-vt.wasm is the file wasm/release.json records: its sha256, its size, its ghostty_version()", async () => {
  assert.equal(record.library, "libghostty-vt");
  assert.equal(record.tag, `vt-${record.version}`);
  assert.equal(record.file, `ghostty-vt-${record.version}-small.wasm`);
  assert.equal(bytes.length, record.size, "the module's size is the release file's");
  assert.equal(createHash("sha256").update(bytes).digest("hex"), record.sha256, "the module is the release file, byte for byte");
  const { exports, version } = await instantiateModule(await compileFromBytes(bytes));
  assert.equal(version, record.version, "the loader read the module's own ghostty_version()");
  assert.equal(cString(exports.memory, exports.ghostty_version()), record.version);
});

test("vendor/ghostty is pinned to the commit the release's tag names", () => {
  const git = (cwd: string, ...args: string[]): string => {
    const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
    assert.equal(result.exitCode, 0, `git ${args.join(" ")}: ${result.stderr.toString()}`);
    return result.stdout.toString().trim();
  };
  // "160000 <commit> 0\tvendor/ghostty": the gitlink the next commit records.
  const pinned = /^160000 ([0-9a-f]{40}) 0\tvendor\/ghostty$/.exec(git(ROOT, "ls-files", "--stage", "--", "vendor/ghostty"))?.[1];
  assert.equal(pinned, record.commit, `vendor/ghostty is pinned to ${record.tag} (${record.commit.slice(0, 12)}): git add vendor/ghostty`);
  if (existsSync(join(ROOT, "vendor/ghostty/.git"))) {
    assert.equal(git(join(ROOT, "vendor/ghostty"), "rev-parse", "HEAD"), record.commit, `vendor/ghostty is checked out at ${record.tag}`);
  }
});

test("src/wasm/abi.ts agrees with the module's manifest: every type, layout, size and function", async () => {
  const { exports } = await instantiateModule(await compileFromBytes(bytes));
  const manifest = JSON.parse(cString(exports.memory, exports.ghostty_type_json())) as {
    library_version: string;
    types: Record<string, { kind: string; size: number; align?: number; values?: Record<string, number>; fields?: Record<string, { offset: number; size: number }> }>;
  };
  assert.equal(abi.LIBRARY_VERSION, manifest.library_version);
  assert.equal(abi.LIBRARY_VERSION, record.version);
  const generated = abi as unknown as Record<string, unknown>;
  const layouts = abi.LAYOUTS as Record<string, { kind: string; size: number; align: number; fields: Record<string, { offset: number; size: number }> }>;
  for (const [name, type] of Object.entries(manifest.types)) {
    const runtime = generated[`${name}Layout`] as { size: number; offset?: Record<string, number> };
    assert.equal(runtime.size, type.size, `${name}'s runtime size`);
    if (type.kind === "enum") {
      const expected = Object.fromEntries(Object.entries(type.values ?? {}).filter(([key]) => !key.endsWith("MAX_VALUE")));
      assert.deepEqual({ ...(generated[name] as object) }, expected, `${name}'s enumerators`);
    }
    if (type.kind === "struct" || type.kind === "union") {
      const layout = layouts[name];
      assert.ok(layout, `LAYOUTS.${name}`);
      assert.equal(layout.size, type.size, `${name}'s size`);
      assert.equal(layout.align, type.align, `${name}'s alignment`);
      const expectedOffsets = Object.fromEntries(Object.entries(type.fields ?? {}).map(([field, at]) => [field, at.offset]));
      assert.deepEqual(runtime.offset, expectedOffsets, `${name}'s runtime offsets`);
      for (const [field, at] of Object.entries(type.fields ?? {})) {
        assert.equal(layout.fields[field]?.offset, at.offset, `${name}.${field}'s offset`);
        assert.equal(layout.fields[field]?.size, at.size, `${name}.${field}'s size`);
      }
    }
  }
  const arities = abi.FUNCTIONS_BY_ARITY.flatMap((names, arity) => names.map(name => [name, arity] as const));
  const exported = Object.entries(exports).filter(([, value]) => typeof value === "function");
  assert.equal(arities.length, exported.length, "one declaration per exported function");
  assert.equal(new Set(arities.map(([name]) => name)).size, exported.length, "no duplicate declarations");
  for (const [name, arity] of arities) {
    assert.equal(exports[name].length, arity, `${name}'s arity`);
  }
});

// Needs the headers at the tag: the whole submodule, or only include/ghostty/vt as CI checks out.
const HEADERS_CHECKED_OUT = existsSync(join(ROOT, "vendor/ghostty/include/ghostty/vt.h"));

test.skipIf(!HEADERS_CHECKED_OUT)("The ABI files match what scripts/generate-abi.ts makes of the module and the headers at the tag", () => {
  const result = Bun.spawnSync(["bun", "scripts/generate-abi.ts", "--check"], { cwd: PACKAGE, stdout: "pipe", stderr: "pipe" });
  assert.equal(result.exitCode, 0, result.stderr.toString());
});
