// Benchmark controls only. Verify the complete published archives before extracting them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { wtermRelease } from "./peers/wterm.mjs";

const controls = {
  headless: [
    "@xterm/headless",
    "6.0.0",
    "sha512-5Yj1QINYCyzrZtf8OFIHi47iQtI+0qYFPHmouEfG8dHNxbZ9Tb9YGSuLcsEwj9Z+OL75GJqPyJbyoFer80a2Hw==",
  ],
  vt: [
    "@gkoreli/ghostty-vt-js",
    "1.16.0",
    "sha512-Wy0Vm7TwsJelx5ftUS71Pu+xjhimKnXLL2URZgzCSOdxwKT96KEvC3ElZ3uJyYfjQXNolrYrkIiynQMUwnX+PA==",
  ],
  vt117: [
    "@gkoreli/ghostty-vt-js",
    "1.17.0",
    "sha512-/HcSl3XPFsDywVggqv0gsHCgAelCtAl0bk3oYeU0q5LvqDynvtBnLmQvrQhsVzaXbxvuwWFLfHnR9DlRRjcH3Q==",
  ],
  vt118: [
    "@gkoreli/ghostty-vt-js",
    "1.18.0",
    "sha512-ubY9QzhKw5DFBbD5voRSrzdnD1EAps/FUMnFcDZHgv7fxBrhb7zmb6qtpKz7bOBl0t7ACbxTcCSE+g9cqTSi/w==",
  ],
  vt119: [
    "@gkoreli/ghostty-vt-js",
    "1.19.0",
    "sha512-vKscz7cVBHaIogxInJyGpN9/rfYxYAYpbP9oScS5HCnKuxFtGYvBbG+dh/A08uHDnUg5rqwMv2Fk+cRhV+bYKQ==",
  ],
  wtermGhostty: [
    "@wterm/ghostty",
    "0.6.2",
    "sha512-LBXU0UApYhO1s/MdYlSlfdVGpCPigIeDoG20SOsMrW+3RiGNTMPeOByhyaX4e6tuQVJympSYAc8r7j852B9oFA==",
  ],
  webgl: [
    "@xterm/addon-webgl",
    "0.19.0",
    "sha512-b3fMOsyLVuCeNJWxolACEUED0vm7qC0cy4wRvf3oURSzDTYVQiGPhTnhWZwIHdvC48Y+oLhvYXnY4XDXPoJo6A==",
  ],
  coder: [
    "ghostty-web",
    "0.4.0",
    "sha512-0puDBik2qapbD/QQBW9o5ZHfXnZBqZWx/ctBiVtKZ6ZLds4NYb+wZuw1cRLXZk9zYovIQ908z3rvFhexAvc5Hg==",
  ],
  next: [
    "ghostty-web",
    "0.4.0-next.66.gf027daf",
    "sha512-Ay7k2DcYlby42n430GKy/efPF8eTahjtU9yExIiEaazU+2HThEw5S6DFn98hF03Ht24SUfhJCmfWc60QiR3lAA==",
  ],
  xterm: [
    "@xterm/xterm",
    "6.0.0",
    "sha512-TQwDdQGtwwDt+2cgKDLn0IRaSxYu1tSUjgKarSDkUM0ZNiSRXFpjxEsvc/Zgc5kq5omJ+V0a8/kIM2WD3sMOYg==",
  ],
};

// Keep each release reproducible after a newer version is published. Never
// pick a moving registry tag or compare a packed release to itself.
export function vtControl(pkg) {
  const { name, version } = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
  const id = version === "1.17.0" ? "vt" : "vt117";
  assert.equal(name, controls[id][0]);
  return { id, version: controls[id][1] };
}

export function packagePin(id, requested) {
  if (id === "wterm" || id === "wcore") return wtermRelease(requested)[id];
  const [name, version, integrity] = controls[id];
  if (requested !== undefined) assert.equal(version, requested);
  return { name, version, integrity };
}

export async function published(root, id, requested) {
  const { name, version, integrity } = packagePin(id, requested);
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

/** Balance first-position and predecessor effects. Three packages get all six permutations. */
export function orders(items, rounds = 2 * items.length) {
  const randomOrder = [...items];
  // A fixed seed keeps the starting permutation reproducible.
  let seed = 0x4652414d;
  for (let i = items.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor((seed / 2 ** 32) * (i + 1));
    [randomOrder[i], randomOrder[j]] = [randomOrder[j], randomOrder[i]];
  }
  return Array.from({ length: rounds }, (_, i) => {
    const start = i % items.length;
    const row = [...randomOrder.slice(start), ...randomOrder.slice(0, start)];
    return Math.floor(i / items.length) % 2 ? row.reverse() : row;
  });
}

/** Reproducible across npm's tar headers and package documentation changes. */
export function identity(dir) {
  const { name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.equal(name, "@gkoreli/ghostty-vt-js");
  const dist = readdirSync(join(dir, "dist"), { recursive: true })
    .map((path) => path.replaceAll("\\", "/"))
    .sort();
  function files(extension) {
    const hash = createHash("sha256");
    let count = 0,
      bytes = 0;
    for (const path of dist) {
      if (!path.endsWith(extension)) continue;
      const data = readFileSync(join(dir, "dist", path));
      hash.update(path + "\0" + data.length + "\0").update(data);
      count++;
      bytes += data.length;
    }
    assert(count > 0);
    return { count, bytes, sha256: hash.digest("hex") };
  }
  const wasm = readFileSync(join(dir, "wasm/ghostty-vt.wasm"));
  const signed = JSON.parse(readFileSync(join(dir, "wasm/release.json"), "utf8"));
  assert.equal(createHash("sha256").update(wasm).digest("hex"), signed.sha256);
  return {
    name,
    version,
    javascript: files(".js"),
    declarations: files(".d.ts"),
    wasm: { version: signed.version, bytes: wasm.length, sha256: signed.sha256 },
  };
}
