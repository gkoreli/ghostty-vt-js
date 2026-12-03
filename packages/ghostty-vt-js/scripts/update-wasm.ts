/**
 * Moves the package to a libghostty-vt release (docs/adr/029): Ghostty's own signed WebAssembly module, the headers
 * at the release's tag, and the ABI generated from both.
 *
 *   mise run wasm:update             the latest stable release, the highest vt-X.Y.Z tag
 *   mise run wasm:update -- 1.0.3    that release
 *   bun scripts/update-wasm.ts --check   only compare: {"current":"1.0.2","latest":"1.0.3"} (the weekly release watch)
 *
 * What it does, in order, stopping at the first thing that does not check out:
 * 1. Finds the release's tag and commit on github.com/ghostty-org/ghostty.
 * 2. Downloads SHA256SUMS and the ReleaseSmall module (ghostty-vt-VERSION-small.wasm) with their minisign signatures
 *    from release.files.ghostty.org, "the only place releases are published" (vendor/ghostty/PACKAGING-LIBGHOSTTY.md).
 * 3. Verifies both signatures with Ghostty's release key and the module against SHA256SUMS.
 * 4. Writes wasm/ghostty-vt.wasm and wasm/release.json, the record test/release.test.mts checks the module against.
 * 5. Moves vendor/ghostty to the tag, so the headers, docs and examples are the release's own.
 * 6. Regenerates src/wasm/abi.ts (scripts/generate-abi.ts), which refuses a module whose exports the headers do not declare.
 *
 * Then: read the header changes it lists and the release notes, typecheck, and run `mise run check`.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const PACKAGE = join(import.meta.dir, "..");
const ROOT = join(PACKAGE, "../..");
const SUBMODULE = join(ROOT, "vendor/ghostty");
const MODULE = join(PACKAGE, "wasm/ghostty-vt.wasm");
const RECORD = join(PACKAGE, "wasm/release.json");

const REPOSITORY = "https://github.com/ghostty-org/ghostty.git";
const RELEASES = "https://release.files.ghostty.org/libghostty-vt";
/** The key that signs Ghostty's releases and libghostty-vt's files (PACKAGING-LIBGHOSTTY.md, "Source Tarballs"). */
const SIGNING_KEY = "RWQlAjJC23149WL2sEpT/l0QKy7hMIFhYdQOFy0Z7z7PbneUgvlsnYcV";

/** wasm/release.json: which release the committed module is, and how to check it is that release's own file. */
export interface ReleaseRecord {
  library: "libghostty-vt";
  version: string;
  tag: string;
  commit: string;
  file: string;
  url: string;
  sha256: string;
  size: number;
  optimize: "ReleaseSmall";
  signature: { tool: "minisign"; publicKey: string; url: string };
}

function run(command: string[], options: { cwd?: string } = {}): string {
  const result = Bun.spawnSync(command, { cwd: options.cwd ?? ROOT, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`${command.join(" ")} exited ${result.exitCode}:\n${result.stderr.toString()}${result.stdout.toString()}`);
  }
  return result.stdout.toString();
}

/** Every stable libghostty-vt release (a vt-X.Y.Z tag, no pre-release suffix) and the commit it tags. */
function stableReleases(): Map<string, string> {
  const commits = new Map<string, string>();
  for (const line of run(["git", "ls-remote", "--tags", REPOSITORY, "refs/tags/vt-*"]).trim().split("\n")) {
    const [sha, ref] = line.split("\t");
    const match = /^refs\/tags\/vt-(\d+\.\d+\.\d+)(\^\{\})?$/.exec(ref ?? "");
    if (!match) continue;
    // An annotated tag lists its own object, then the commit it peels to (^{}); keep the commit.
    if (match[2] || !commits.has(match[1])) commits.set(match[1], sha);
  }
  return commits;
}

function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

async function download(url: string, to: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url}: ${response.status} ${response.statusText}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  writeFileSync(to, bytes);
  return bytes;
}

function verifySignature(file: string): void {
  if (Bun.which("minisign") === null) {
    throw new Error("minisign is not on PATH. Run this through `mise run wasm:update`, which installs it (.mise.toml).");
  }
  run(["minisign", "-V", "-q", "-P", SIGNING_KEY, "-m", file]);
}

function moduleVersion(bytes: Uint8Array<ArrayBuffer>): string {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
  const exports = instance.exports as { memory: WebAssembly.Memory; ghostty_version(): number };
  const memory = new Uint8Array(exports.memory.buffer);
  const start = exports.ghostty_version();
  let end = start;
  while (memory[end] !== 0) end++;
  return new TextDecoder().decode(memory.subarray(start, end));
}

const releases = stableReleases();
if (process.argv[2] === "--check") {
  const current = (JSON.parse(readFileSync(RECORD, "utf8")) as ReleaseRecord).version;
  console.log(JSON.stringify({ current, latest: [...releases.keys()].toSorted(compareVersions).at(-1) ?? current }));
  process.exit(0);
}
const requested = process.argv[2];
const version = requested ?? [...releases.keys()].toSorted(compareVersions).at(-1);
if (version === undefined) throw new Error(`No vt-X.Y.Z tag on ${REPOSITORY}.`);
const commit = releases.get(version);
if (commit === undefined) throw new Error(`libghostty-vt ${version} is not a stable release; releases: ${[...releases.keys()].join(", ")}.`);
const tag = `vt-${version}`;
const file = `ghostty-vt-${version}-small.wasm`;
const base = `${RELEASES}/${version}`;
console.log(`libghostty-vt ${version}: ${tag} at ${commit.slice(0, 12)}`);

const scratch = mkdtempSync(join(tmpdir(), `libghostty-vt-${version}-`));
await download(`${base}/SHA256SUMS`, join(scratch, "SHA256SUMS"));
await download(`${base}/SHA256SUMS.minisig`, join(scratch, "SHA256SUMS.minisig"));
const bytes = await download(`${base}/${file}`, join(scratch, file));
await download(`${base}/${file}.minisig`, join(scratch, `${file}.minisig`));

verifySignature(join(scratch, "SHA256SUMS"));
verifySignature(join(scratch, file));
const sums = new Map(
  readFileSync(join(scratch, "SHA256SUMS"), "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split(/\s+/).reverse() as [string, string]),
);
const sha256 = createHash("sha256").update(bytes).digest("hex");
if (sums.get(file) !== sha256) throw new Error(`${file}: sha256 ${sha256}, SHA256SUMS says ${sums.get(file) ?? "nothing"}.`);
const reported = moduleVersion(bytes);
if (reported !== version) throw new Error(`${file} reports ghostty_version() ${reported}, not ${version}.`);
console.log(`Verified ${file}: both signatures with ${SIGNING_KEY}, sha256 ${sha256}, ghostty_version() ${reported}`);

writeFileSync(MODULE, bytes);
const record: ReleaseRecord = {
  library: "libghostty-vt",
  version,
  tag,
  commit,
  file,
  url: `${base}/${file}`,
  sha256,
  size: bytes.length,
  optimize: "ReleaseSmall",
  signature: { tool: "minisign", publicKey: SIGNING_KEY, url: `${base}/${file}.minisig` },
};
writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`);
console.log(`Wrote ${relative(ROOT, MODULE)} (${bytes.length} bytes) and ${relative(ROOT, RECORD)}`);

if (!existsSync(join(SUBMODULE, ".git"))) run(["git", "submodule", "update", "--init", "--", "vendor/ghostty"]);
const before = run(["git", "rev-parse", "HEAD"], { cwd: SUBMODULE }).trim();
run(["git", "fetch", "--no-tags", "origin", "tag", tag], { cwd: SUBMODULE });
run(["git", "checkout", "--quiet", "--detach", tag], { cwd: SUBMODULE });
const after = run(["git", "rev-parse", "HEAD"], { cwd: SUBMODULE }).trim();
if (after !== commit) throw new Error(`vendor/ghostty at ${tag} is ${after}, but the tag on ${REPOSITORY} is ${commit}.`);

console.log(run(["bun", "scripts/generate-abi.ts"], { cwd: PACKAGE }).trim());

if (before === after) {
  console.log(`vendor/ghostty was already at ${tag}.`);
} else {
  const changes = run(["git", "log", "--oneline", `${before}..${after}`, "--", "include/"], { cwd: SUBMODULE }).trim();
  console.log(`vendor/ghostty: ${before.slice(0, 12)} -> ${tag}. Header commits:\n${changes || "  (none)"}`);
  console.log(`Read: git -C vendor/ghostty diff ${before.slice(0, 12)}..${tag} -- include/`);
  console.log("      vendor/ghostty/dist/doxygen/pages/release-notes.md");
}
console.log("Then: git add vendor/ghostty packages/ghostty-vt-js/wasm packages/ghostty-vt-js/src/wasm/abi.ts; mise run check");
