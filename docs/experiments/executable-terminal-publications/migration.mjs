// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ghostty-vt-js contributors
// Optional SQLite migration for ADR-056. Use the disposable lab in the README.
// Linux runs without guest networking, a shared mount or a host database.
// Arguments are the pinned Unkernel source directory and the SQLite executable.
import { readFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { TextDecoder } from "node:util";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { loadEngine, parseKey } from "@gkoreli/ghostty-vt-js/headless";
import { TerminalSessionHost } from "@gkoreli/ghostty-vt-js/server";

const [project, sqlitePath] = process.argv.slice(2);
if (!project || !sqlitePath) throw Error("Usage: node migration.mjs <unkernel source> <sqlite3 for Linux arm64>");
const sdk = await import(pathToFileURL(resolve(project, "js/node.ts")));
const moduleBytes = readFileSync(new URL(import.meta.resolve("unkernel/unkernel.wasm")));
const kernel = await WebAssembly.compile(moduleBytes);
const image = WebAssembly.Module.customSections(kernel, "unkernel.datadisk")[0];
const engine = await loadEngine();
const size = { cols: 92, rows: 26 };
const db = "/data/lesson.sqlite";
const cli = "/tmp/sqlite3";
const waitFor = async (predicate, description) => {
  const until = performance.now() + 12000;
  while (!predicate()) {
    if (performance.now() > until) throw new Error(description());
    await delay(10);
  }
};
const terminal = () =>
  engine.createTerminal({
    columns: size.cols,
    rows: size.rows,
    scrollback: 120,
  });
const snapshotText = (term) => term.format().trimEnd();
const query = async (vm, sql, expectLock = false) => {
  const r = await vm.exec(cli, ["-batch", "-list", "-noheader", "-init", "/dev/null", db, sql]);
  if (expectLock) {
    assert.notEqual(r.exitCode, 0);
    assert.match(r.stderr, /database is locked/);
    return "locked";
  }
  assert.equal(r.exitCode, 0, r.stderr);
  assert.equal(r.stderr, "");
  return r.stdout.trim();
};

const ready = (stream) => stream.raw.endsWith("sqlite> ");
function observe(tty, sink) {
  let raw = "",
    error;
  const done = (async () => {
    const decoder = new TextDecoder();
    for await (const b of tty.output) {
      sink(b);
      raw += decoder.decode(b, { stream: true });
    }
  })().catch((e) => {
    error = e;
  });
  return {
    done,
    get raw() {
      if (error) throw error;
      return raw;
    },
  };
}

// Each result includes the row revision. The pristine query also counts columns.
const first = "blue|north star|1";
const last = "blue north|star|1";
const row = "SELECT part1,part2,revision FROM labels;";
const pristine = "SELECT label, revision, (SELECT count(*) FROM pragma_table_info('labels')) FROM labels;";
const sourceRow = "blue north star|1|2";
const stage = [
  "BEGIN IMMEDIATE; ALTER TABLE labels ADD COLUMN part1 TEXT; ALTER TABLE labels ADD COLUMN part2 TEXT;",
  "SAVEPOINT split;",
  "UPDATE labels SET part1=substr(label,1,instr(label,' ')-1),part2=substr(label,instr(label,' ')+1); ",
].join(" ");
// This single fixture has three words. Split on its second space.
const alternate = [
  "ROLLBACK TO split;",
  "WITH positions(cut) AS (SELECT instr(label,' ')+instr(substr(label,instr(label,' ')+1),' ') FROM labels)",
  "UPDATE labels SET part1=substr(label,1,(SELECT cut FROM positions)-1),part2=substr(label,(SELECT cut FROM positions)+1); ",
].join(" ");

// Propose Enter, make any competing updates in separate processes, then
// test independently what the PTY accepted and what SQLite committed.
async function verifyWrite({ action, vm, output, view, host, grant, stageLine, submit, flushed }) {
  // After commit, another process in this same disposable branch can write.
  const conditional = action !== "blind-write";
  const statement =
    "UPDATE labels SET part1='mine',revision=revision+1" + (conditional ? " WHERE revision=1" : "") + ";";
  await stageLine(statement);
  const guarded = host.guardInput(grant);
  const revision = view.captureRevision();
  const before = output.raw;
  const outside = [];
  if (action !== "uncontended-write") {
    outside.push(await query(vm, "UPDATE labels SET part1='other',revision=revision+1; " + row));
    assert.equal(outside[0], "other|north star|2");
    if (action === "changed-back-write") {
      outside.push(await query(vm, "UPDATE labels SET part1='blue',revision=revision+1; " + row));
      assert.equal(outside[1], "blue|north star|3");
    }
  }
  const terminalStillCurrent = revision.current;
  assert(terminalStillCurrent);
  assert.equal(output.raw, before);
  const status = guarded(parseKey("enter"));
  assert.equal(status.kind, "accepted");
  await flushed();
  await waitFor(
    () => ready(output),
    () => output.raw,
  );
  const reply = await submit("SELECT changes();");
  const rowsChanged = Number(reply.match(/\r\n(\d+)\r\nsqlite> $/)?.[1]);
  assert.equal(rowsChanged, conditional && outside.length > 0 ? 0 : 1);
  const after = await query(vm, row);
  const expectedRow = {
    "blind-write": "mine|north star|3",
    "conditional-write": "other|north star|2",
    "changed-back-write": "blue|north star|3",
    "uncontended-write": "mine|north star|2",
  };
  assert.equal(after, expectedRow[action]);
  return {
    conditional,
    outside,
    terminalStillCurrent,
    enter: status.kind,
    rowsChanged,
    after,
  };
}

// Only the immutable capture is shared. Each reader has its own disk
// overlay, live terminal, PTY connection and writer grant.
async function restoreBranch(action, { config, machine, snapshot, frozen, bytes, tty }) {
  const start = performance.now();
  const saved = sdk.decodeSnapshot(machine.slice());
  const vm = await sdk.createKernel({ ...config, restore: saved });
  const view = terminal();
  let host, live, output;
  try {
    view.restore(snapshot);
    assert.equal(snapshotText(view), frozen);
    const preview = performance.now();
    let writes = Promise.resolve();
    host = await TerminalSessionHost.create({
      engine,
      sessionId: action,
      initialGeometry: size,
      pty: {
        writeBytes(buffer) {
          assert(live);
          const b = buffer.slice();
          writes = writes.then(() => live.write(b));
        },
        resize() {},
        kill() {},
      },
    });
    // This fixture contains only the known, synthetic SQLite prompt transcript.
    // Rebuild the host's independent mirror and cross-check the restored parser.
    host.ingest(bytes);
    assert.equal(snapshotText(host), frozen);
    // Only this controlled SQL prompt is known to be quiet. A general
    // provider must prove the output position before allowing input.
    live = await vm.attach(saved.ttys[0], { replay: false });
    assert.equal(live.pid, tty.pid);
    assert.equal(live.pts, tty.pts);
    output = observe(live, (b) => {
      view.write(b);
      host.ingest(b);
    });
    const attached = performance.now();
    await delay(160);
    const extraOutput = Buffer.byteLength(output.raw);
    assert.equal(extraOutput, 0);
    assert.equal(await query(vm, pristine), sourceRow);
    const blocked = await query(vm, "UPDATE labels SET label='other';", true);
    const grant = host.grantControl();
    let firstPaste, firstEcho;
    const send = async (input) => {
      const guard = host.guardInput(grant);
      assert.equal(snapshotText(view), snapshotText(host));
      const sent = guard(input);
      assert.equal(sent.kind, "accepted");
      await writes;
    };
    async function stageLine(text) {
      const before = output.raw.length;
      firstPaste ??= performance.now();
      await send({ type: "paste", text });
      await waitFor(
        () => output.raw.slice(before).includes(text),
        () => output.raw,
      );
      firstEcho ??= performance.now();
    }
    async function submit(sql, expected) {
      const before = output.raw.length;
      await stageLine(sql);
      await send(parseKey("enter"));
      await waitFor(
        () => ready(output) && output.raw.length > before,
        () => output.raw,
      );
      const observed = output.raw.slice(before);
      assert(!observed.toLowerCase().includes("error"), observed);
      if (expected) assert(observed.includes(expected), observed);
      return observed;
    }
    const result = { action, extraOutput, otherWriter: blocked };
    if (action === "reset") {
      await submit("ROLLBACK; " + pristine, sourceRow);
      assert.equal(await query(vm, pristine), sourceRow);
      result.persisted = sourceRow;
    } else {
      const expected = action === "choose-last" ? last : first;
      await submit((action === "choose-last" ? alternate : "") + "COMMIT; " + row, expected);
      result.persisted = await query(vm, row);
      assert.equal(result.persisted, expected);
      if (action.endsWith("write")) {
        result.race = await verifyWrite({
          action,
          vm,
          output,
          view,
          host,
          grant,
          stageLine,
          submit,
          flushed: () => writes,
        });
      }
    }
    assert.equal(await query(vm, "PRAGMA integrity_check;"), "ok");
    await stageLine(".exit");
    await send(parseKey("enter"));
    await output.done;
    assert(output.raw.includes(".exit"));
    assert.equal((await live.ended).code, 0);

    return {
      result,
      timing: {
        action,
        previewMs: Math.round(preview - start),
        attachedMs: Math.round(attached - start),
        firstEchoMs: Math.round(firstEcho - firstPaste),
      },
    };
  } finally {
    host?.dispose();
    view.dispose();
    await vm.stop();
  }
}

const timer = setTimeout(() => {
  console.error("migration timed out");
  process.exit(1);
}, 300000);
async function run(worker) {
  const root = mkdtempSync(join(tmpdir(), "vt-migration-"));
  const file = join(root, "work.img");
  let source, screen;
  try {
    await sdk.createImageFromKwsparse(file, image);
    const base = statSync(file, { bigint: true });
    const config = {
      kernel,
      worker,
      cpus: 1,
      memoryMiB: 256,
      disks: [{ kind: "file", path: file, snapshot: true }],
    };
    source = await sdk.createKernel(config);
    const toolset = {
      sqlite3: new Uint8Array(readFileSync(sqlitePath)),
    };
    const devices = await source.mount("/tools", new sdk.MemoryFs(toolset), {
      inodes: "path",
    });
    const setup = await source.exec("/bin/sh", ["-ec", "cp /tools/sqlite3 /tmp/sqlite3 && chmod 755 /tmp/sqlite3"]);
    assert.equal(setup.exitCode, 0, setup.stderr);
    await devices.unmount();
    const sqlite = await query(source, "select sqlite_version();");
    assert.equal(sqlite, "3.55.0");
    await query(
      source,
      "CREATE TABLE labels(label TEXT,revision INTEGER); INSERT INTO labels VALUES ('blue north star',1);",
    );
    assert.equal(await query(source, pristine), sourceRow);
    const tty = await source.spawn(
      cli,
      ["-interactive", "-list", "-noheader", "-init", "/dev/null", "-cmd", '.prompt "sqlite> "', db],
      { ...size, detachable: true, cwd: "/data", env: { TERM: "dumb" } },
    );
    const prefix = [];
    screen = terminal();
    const author = observe(tty, (b) => {
      prefix.push(b.slice());
      screen.write(b);
    });
    assert(tty.sessionId);
    await waitFor(
      () => ready(author),
      () => author.raw,
    );
    await tty.write(stage + row + "\r");
    await waitFor(
      () => ready(author) && author.raw.includes(first),
      () => author.raw,
    );
    assert(!author.raw.toLowerCase().includes("error"), author.raw);
    assert.equal(await query(source, pristine), sourceRow);
    const frozen = snapshotText(screen);
    const bytes = Buffer.concat(prefix);
    const snapshot = screen.snapshot();
    // The fixture issued no COMMIT. A fresh process should still see two
    // columns while this connection can read both newly added columns.
    const state = await source.snapshot({ forkDisks: true });
    assert.equal(state.ttys.length, 1);
    assert.equal(state.ttys[0].id, tty.sessionId);
    assert(state.disks.length === 1 && state.disks[0].overlay);
    assert.equal(state.devices.network, undefined);
    const machine = sdk.encodeSnapshot(state);
    assert.deepEqual(bytes, Buffer.concat(prefix));
    const proof = {
      worker,
      sqlite,
      ptyBytes: bytes.length,
      uncommitted: first,
      original: sourceRow,
      branches: [],
    };
    const timings = [];
    for (const action of [
      "commit",
      "choose-last",
      "reset",
      "uncontended-write",
      "blind-write",
      "conditional-write",
      "changed-back-write",
    ]) {
      const { result, timing } = await restoreBranch(action, { config, machine, snapshot, frozen, bytes, tty });
      proof.branches.push(result);
      timings.push(timing);
      assert.deepEqual(Buffer.concat(prefix), bytes);
      assert.equal(await query(source, pristine), sourceRow);
    }
    await tty.write("ROLLBACK; " + pristine + "\r");
    await waitFor(
      () => author.raw.includes(sourceRow) && ready(author),
      () => author.raw,
    );
    assert.equal(await query(source, pristine), sourceRow);
    proof.sourceAfter = await query(source, pristine);
    const fresh = await sdk.createKernel(config);
    try {
      assert.equal((await fresh.exec("/bin/sh", ["-ec", "test ! -e " + db])).exitCode, 0);
      proof.freshBaseHasDatabase = false;
    } finally {
      await fresh.stop();
    }
    assert.equal(statSync(file, { bigint: true }).mtimeNs, base.mtimeNs);
    console.log(
      JSON.stringify({
        proof,
        bytes: { terminal: snapshot.length, machine: machine.length },
        timings,
      }),
    );
  } finally {
    screen?.dispose();
    if (source) await source.stop();
    rmSync(root, { recursive: true, force: true });
  }
}
try {
  await run(false);
  await run(true);
} finally {
  clearTimeout(timer);
}
