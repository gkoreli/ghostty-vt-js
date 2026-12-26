// Benchmark controls only. Verify the complete published archives before extracting them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const controls = {
  vt: [
    "@gkoreli/ghostty-vt-js",
    "1.16.0",
    "sha512-Wy0Vm7TwsJelx5ftUS71Pu+xjhimKnXLL2URZgzCSOdxwKT96KEvC3ElZ3uJyYfjQXNolrYrkIiynQMUwnX+PA==",
  ],
  coder: [
    "ghostty-web",
    "0.4.0",
    "sha512-0puDBik2qapbD/QQBW9o5ZHfXnZBqZWx/ctBiVtKZ6ZLds4NYb+wZuw1cRLXZk9zYovIQ908z3rvFhexAvc5Hg==",
  ],
  xterm: [
    "@xterm/xterm",
    "6.0.0",
    "sha512-TQwDdQGtwwDt+2cgKDLn0IRaSxYu1tSUjgKarSDkUM0ZNiSRXFpjxEsvc/Zgc5kq5omJ+V0a8/kIM2WD3sMOYg==",
  ],
};

export async function published(root, id) {
  const [name, version, integrity] = controls[id];
  const url = `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
  const response = await fetch(url);
  assert(response.ok, `${url}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal("sha512-" + createHash("sha512").update(bytes).digest("base64"), integrity);
  const dir = join(root, id);
  mkdirSync(dir);
  execFileSync("tar", ["-xzf", "-", "--strip-components=1", "-C", dir], { input: bytes });
  return dir;
}
