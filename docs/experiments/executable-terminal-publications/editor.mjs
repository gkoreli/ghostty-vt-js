// Optional editor probe for ADR-056. Read the adjacent README before running.
// The synthetic file lives only in the disposable guest's memory-backed mount.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { TextDecoder, TextEncoder } from "node:util";
import { createKernel, MemoryFs, encodeSnapshot, decodeSnapshot } from "unkernel/web";
import { TerminalSessionHost } from "@gkoreli/ghostty-vt-js/server";
import { loadEngine, parseKey } from "@gkoreli/ghostty-vt-js/headless";
const kernel = readFileSync(new URL(import.meta.resolve("unkernel/unkernel.wasm")));
const config = { kernel, cpus: 1, memoryMiB: 192, worker: false };
const columns = 52,
  rows = 15;
const terminalOptions = { columns, rows, scrollback: 80 };
const options = {
  cols: columns,
  rows,
  cwd: "/work",
  env: { TERM: "xterm-256color" },
  detachable: true,
};
const inline =
  'printf "AT SHELL %s\\n" "$$"; vi report.txt || true; printf "BACK %s\\n" "$$"; cat report.txt; echo DONE';
const clock = () => Math.round(performance.now());
const getText = (t) => t.format().trimEnd();
const until = async (condition, details) => {
  const end = clock() + 6000;
  while (!condition()) {
    if (clock() > end) throw Error("No expected output: " + details());
    await delay(10);
  }
};
function observe(tty, term, host) {
  const reader = tty.output.getReader();
  let total = 0,
    problem;
  const stream = (async () => {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      term.write(part.value);
      host?.ingest(part.value);
      total += part.value.length;
    }
  })().catch((e) => {
    problem = e;
  });
  if (!host)
    term.onReply((b) => {
      Promise.resolve(tty.write(b)).catch((e) => {
        problem = e;
      });
    });
  return {
    stream,
    get bytes() {
      if (problem) throw problem;
      return total;
    },
    async write(s) {
      if (problem) throw problem;
      await tty.write(s);
    },
  };
}
async function save(engine, helper, pendingCommand = true) {
  const fs = new MemoryFs({ "report.txt": new TextEncoder().encode("limit=90\n") });
  const vm = await createKernel(config);
  const term = engine.createTerminal(terminalOptions);
  let watch;
  try {
    await vm.mount("/work", fs, { inodes: "path" });
    if (helper !== "package") {
      fs.writeFile("/helper", new Uint8Array(readFileSync("build/" + helper)), { mode: 0o755 });
      // An alternate local service inside this disposable Linux guest only.
      // The original kwtty still handles reconnects. The session owner
      // created here decides how to apply the requested geometry.
      const setup = await vm.exec("/bin/sh", [
        "-ec",
        "cp /work/helper /tmp/kwtty; chmod 755 /tmp/kwtty; setsid /tmp/kwtty serve 1301 </dev/null >/tmp/console 2>&1 &",
      ]);
      assert.equal(setup.exitCode, 0);
    }
    const tty = await vm.spawn("/bin/sh", ["-ec", inline], {
      ...options,
      ...(helper === "package" ? {} : { port: 1301, timeout: 5000 }),
    });
    watch = observe(tty, term);
    await until(
      () => term.screen().buffer === "alternate" && getText(term).includes("report.txt 1/1"),
      () => getText(term),
    );
    await watch.write("$hr8");
    await until(
      () => getText(term).includes("limit=80") && getText(term).includes("[Modified]"),
      () => getText(term),
    );
    if (pendingCommand) {
      await watch.write(":wq");
      await until(
        () => getText(term).endsWith(":wq"),
        () => getText(term),
      );
    }
    const cut = watch.bytes;
    let saved;
    await vm.snapshot({
      commit(state) {
        assert.equal(cut, watch.bytes);
        assert.equal(state.ttys.length, 1);
        assert.equal(state.disks.length, 0);
        assert.equal(state.devices.network, undefined);
        saved = {
          machine: encodeSnapshot(state),
          screen: term.snapshot(),
          file: fs.readFile("/report.txt").slice(),
          pid: tty.pid,
          original: getText(term),
        };
      },
    });
    assert(saved.original.includes("limit=80"));
    assert.equal(saved.original.endsWith(":wq"), pendingCommand);
    assert.equal(new TextDecoder().decode(saved.file), "limit=90\n");
    return saved;
  } finally {
    await vm.stop();
    term.dispose();
  }
}

// Here the controlled program was captured in normal mode, before the
// colon command. Exercise its undo stack while a sibling editor stays live.
async function twoReaders(engine) {
  const saved = await save(engine, "package", false);
  const dispose = [];
  async function open() {
    const fs = new MemoryFs({ "report.txt": saved.file.slice() });
    const restore = decodeSnapshot(saved.machine.slice());
    const vm = await createKernel({ ...config, restore, mounts: { "/work": { fs, inodes: "path" } } });
    const term = engine.createTerminal(terminalOptions);
    dispose.push(async () => {
      await vm.stop();
      term.dispose();
    });
    term.restore(saved.screen);
    assert.equal(getText(term), saved.original);
    const tty = await vm.attach(restore.ttys[0], { replay: false });
    assert.equal(tty.pid, saved.pid);
    const watch = observe(tty, term);
    return {
      text: () => getText(term),
      disk: () => fs.readText("/report.txt").trim(),
      async undo() {
        await watch.write("u");
        await until(
          () => getText(term).includes("limit=90"),
          () => getText(term),
        );
      },
      async saveAndQuit() {
        await watch.write(":wq\r");
        await until(
          () => getText(term).endsWith("DONE"),
          () => getText(term),
        );
        await watch.stream;
        assert.equal((await tty.ended).code, 0);
      },
    };
  }
  try {
    const a = await open();
    const b = await open();
    await delay(550);
    for (const reader of [a, b]) {
      assert(reader.text().includes("limit=80"));
      assert.equal(reader.disk(), "limit=90");
    }
    await a.undo();
    assert(b.text().includes("limit=80"));
    await b.saveAndQuit();
    assert.equal(b.disk(), "limit=80");
    assert.equal(a.disk(), "limit=90");
    assert(a.text().includes("limit=90"));
    await a.saveAndQuit();
    const source = new TextDecoder().decode(saved.file).trim();
    assert.deepEqual([a.disk(), b.disk(), source], ["limit=90", "limit=80", "limit=90"]);
    console.log(JSON.stringify({ undo: a.disk(), save: b.disk(), source }));
  } finally {
    for (const close of dispose.reverse()) await close();
  }
}

// The restored headless terminal and a session host consume the same bytes.
// The host owns replies after attachment. Only the synthetic controller can
// exercise the separately labeled unguarded cases.
const enter = parseKey("enter");
async function attempt(engine, saved, helper, mode) {
  const restore = decodeSnapshot(saved.machine);
  const fs = new MemoryFs({ "report.txt": saved.file.slice() });
  const vm = await createKernel({ ...config, restore, mounts: { "/work": { fs, inodes: "path" } } });
  const term = engine.createTerminal(terminalOptions);
  let host,
    tty,
    pending = Promise.resolve();
  const sends = [];
  try {
    term.restore(saved.screen);
    assert.equal(getText(term), saved.original);
    const revision = term.captureRevision();
    host = await TerminalSessionHost.create({
      engine,
      sessionId: "single-restore",
      initialGeometry: { cols: columns, rows },
      pty: {
        writeBytes(b) {
          assert(tty, "unexpected reply during projection");
          const data = b.slice();
          sends.push([...data]);
          pending = pending.then(() => tty.write(data));
        },
        resize() {},
        kill() {},
      },
    });
    // Seed the new session's display from the restored VT before any live bytes.
    // The sender is created here, never serialized in a checkpoint.
    host.ingest(term.replayBytes());
    assert.equal(host.format().trimEnd(), saved.original);
    const turn = host.grantControl();
    const send = host.guardInput(turn);
    tty = await vm.attach(restore.ttys[0], { replay: false, ...(mode === "resize" ? { cols: columns + 4 } : {}) });
    assert.equal(tty.pid, saved.pid);
    if (mode === "resize") {
      term.resize(columns + 4, rows);
      host.attach({ send() {} }, { cols: columns + 4, rows }, false, undefined, { canDeferQueries: true });
    }
    const watch = observe(tty, term, host);
    await delay(550);
    const bytes = watch.bytes;
    const pendingVisible = getText(term).endsWith(":wq");
    assert.equal(host.format().trimEnd(), getText(term));
    assert.equal(fs.readText("/report.txt"), "limit=90\n");
    const external = mode === "external" || mode === "precondition";
    if (external) fs.writeFile("/report.txt", new TextEncoder().encode("limit=70\n"));
    const before = fs.readText("/report.txt");
    const currentBefore = revision.current;
    const observed = sends.length;
    let result;
    if (mode === "precondition" && before !== new TextDecoder().decode(saved.file)) {
      result = "resource-changed";
    } else if (mode === "direct") {
      result = turn.sendInput(enter).kind;
    } else if (mode === "late") {
      // Negative control: a new guard after the redraw cannot recover lost evidence.
      result = host.guardInput(turn)(enter).kind;
    } else {
      result = send(enter).kind;
    }
    await pending;
    if (result === "accepted") {
      await until(
        () => getText(term).endsWith("DONE"),
        () => getText(term),
      );
      await watch.stream;
      assert(watch.bytes > bytes);
      assert.equal((await tty.ended).code, 0);
      assert(getText(term).includes("BACK " + saved.pid));
    } else {
      await delay(100);
      assert.equal(sends.length, observed);
      assert.equal(term.screen().buffer, "alternate");
      assert.equal(fs.readText("/report.txt"), before);
    }
    const row = {
      helper,
      mode,
      redrawBytes: bytes,
      pendingVisible,
      currentBefore,
      writes: sends.slice(observed),
      result,
      fileBefore: before.trim(),
      fileAfter: fs.readText("/report.txt").trim(),
      editorExited: term.screen().buffer === "primary",
    };
    console.log(JSON.stringify(row));
    assert.equal(before.trim(), external ? "limit=70" : "limit=90");
    assert.equal(currentBefore, helper === "kwtty-preserve" && mode !== "resize");
    assert.equal(pendingVisible, currentBefore);
    assert.equal(
      result,
      mode === "precondition"
        ? "resource-changed"
        : mode === "direct" || mode === "late" || currentBefore
          ? "accepted"
          : "stale",
    );
    if (result === "accepted") {
      assert.deepEqual(row.writes, [[13]]);
      assert.equal(row.fileAfter, "limit=80");
      assert.equal(row.editorExited, true);
    }
  } finally {
    host?.dispose();
    term.dispose();
    await vm.stop();
  }
}
const engine = await loadEngine();
assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--controls"));
const includeControls = process.argv[2] === "--controls";
const timer = setTimeout(() => {
  console.error("Guest probe timed out");
  process.exit(1);
}, 90000);
try {
  await twoReaders(engine);
  for (const helper of includeControls ? ["package", "kwtty", "kwtty-preserve"] : ["package"]) {
    const saved = await save(engine, helper);
    const modes =
      helper === "package"
        ? ["direct", "guard", "late"]
        : helper === "kwtty"
          ? ["direct", "guard"]
          : ["guard", "resize", "external", "precondition"];
    for (const mode of modes) await attempt(engine, saved, helper, mode);
  }
} finally {
  clearTimeout(timer);
}
