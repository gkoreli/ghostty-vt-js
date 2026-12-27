// Compare two tarballs in fresh processes, with each package first equally
// often. Each benchmark defines its workload, checks the results and reports
// nanoseconds per operation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { arch, cpus, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { identity, orders, published, vtControl } from "./benchmark-packages.mjs";

const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const n = values.length;
  assert(n && sorted.every((n) => Number.isFinite(n) && n > 0));
  return (sorted[n >> 1] + sorted[(n - 1) >> 1]) / 2;
};

export function verifyPairs(data, candidate, prior, method, validate) {
  assert.deepEqual(data.method, method);
  assert.deepEqual(data.artifact, candidate);
  assert.equal(data.prior, prior);
  assert.equal(data.results.length, 2);
  const summary = [];
  for (const { runtime, pairs } of data.results) {
    assert.equal(pairs.length, method.pairs);
    const order = orders([prior, candidate.version], method.pairs);
    for (const [i, pair] of pairs.entries()) {
      assert.deepEqual(
        pair.map((r) => r.version),
        order[i],
      );
      for (const row of pair) {
        assert.equal(row.cases.length, method.cases.length);
        for (const [index, c] of row.cases.entries()) {
          assert.equal(c.samples.length, method.trials);
          validate(c, method.cases[index]);
        }
      }
    }
    for (const [index, setting] of method.cases.entries()) {
      const times = (version) => pairs.map((p) => median(p.find((r) => r.version === version).cases[index].samples));
      const before = times(prior),
        after = times(candidate.version);
      summary.push({
        runtime,
        ...setting,
        priorNs: median(before),
        candidateNs: median(after),
        fasterPairs: after.filter((v, i) => v < before[i]).length,
      });
    }
  }
  return summary;
}

async function measure(file, pkg, method, verify) {
  const scratch = mkdtempSync(join(tmpdir(), "vt-pairs-"));
  try {
    const prior = vtControl(pkg);
    const old = await published(scratch, prior.id);
    const artifact = identity(pkg);
    assert.deepEqual(artifact.wasm, identity(old).wasm);
    const data = {
      method,
      artifact,
      prior: prior.version,
      cpu: cpus()[0].model,
      os: platform(),
      arch: arch(),
      started: new Date().toISOString(),
      results: [],
    };
    for (const [name, command] of [
      ["Node", process.versions.bun ? "node" : process.execPath],
      ["Bun", "bun"],
    ]) {
      // Bun also exposes a Node compatibility version. Identify the child
      // itself before attributing any measurements to a runtime.
      const runtime = execFileSync(
        command,
        ["-p", 'process.versions.bun ? "Bun " + process.versions.bun : "Node " + process.version'],
        { encoding: "utf8" },
      ).trim();
      assert(runtime.startsWith(name + " "), "Unexpected benchmark runtime " + runtime);
      const pairs = orders([old, pkg], method.pairs).map((pair) =>
        pair.map((dir) => JSON.parse(execFileSync(command, [file, "--sample", dir], { encoding: "utf8" }))),
      );
      data.results.push({ runtime, pairs });
    }
    data.finished = new Date().toISOString();
    assert.deepEqual(identity(pkg), artifact);
    verify(data, artifact, prior.version);
    return data;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function runPairs(file, method, sample, verify) {
  if (process.argv[2] === "--sample") console.log(JSON.stringify(await sample(process.argv[3])));
  else {
    assert.equal(process.argv.length, 3, "Supply an unpacked candidate package");
    console.log(JSON.stringify(await measure(file, resolve(process.argv[2]), method, verify), null, 2));
  }
}
