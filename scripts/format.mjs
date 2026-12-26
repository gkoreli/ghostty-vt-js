// Adopt Bun formatting without churning old SDK sources or recorded benchmark data.
import { $ } from "bun";

const paths = [
  ".github",
  ".mise.toml",
  "bunfig.toml",
  "package.json",
  "tsconfig*.json",
  "packages/*/package.json",
  "packages/*/tsconfig*.json",
  "packages/ghostty-mcp/src",
  "packages/ghostty-mcp/tests",
  "scripts/{build,capture,check,record}-*",
  "scripts/format.mjs",
  "scripts/toolchain.test.mjs",
];

// Check staged additions locally and the whole PR or push in CI. The first installation
// of this script establishes the baseline. Keep paths with spaces as single arguments.
const base = process.env.FORMAT_BASE || "HEAD";
if (base === "HEAD" || (await $`git ls-tree --name-only ${base} -- scripts/format.mjs`.text()).trim()) {
  const added = await $`git diff --cached --no-renames --diff-filter=A --name-only -z ${base} --`.text();
  paths.push(
    ...added
      .split("\0")
      .filter(Boolean)
      .map((file) => "./" + file),
  );
}

const args = process.argv.slice(2);
const result = await $`bun fmt --no-script --ignore-unknown ${args} ${paths}`.nothrow();
process.exitCode = result.exitCode;
