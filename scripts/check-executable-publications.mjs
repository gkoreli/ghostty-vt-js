// Counterexamples for ADR-056, not a public API. Run from the repository
// root with Bun. Two independent connections represent the resource owner
// and another writer. Only disposable databases receive effects.
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEngine, parseKey } from "../packages/ghostty-vt-js/src/headless/index.ts";
import { TerminalSessionHost } from "../packages/ghostty-vt-js/src/server/index.ts";

const engine = await loadEngine();
const grid = { columns: 24, rows: 3, scrollback: 10 };
const enter = parseKey("enter");
const up = parseKey("up");

function replay() {
  let clipboardCalls = 0;
  const player = engine.createTerminal(grid);
  const connected = engine.createTerminal({
    ...grid,
    // Counter only. This experiment never reads or writes a real clipboard.
    clipboardWrite() {
      clipboardCalls++;
      return "success";
    },
  });
  const replies = [];
  player.onReply((bytes) => replies.push(Array.from(bytes)));
  try {
    const history = "HIDDEN-FIXTURE\r\none\r\ntwo\r\nthree\x1b[6n\x1b]52;c;Zml4dHVyZQ==\x07";
    player.write(history);
    assert.equal(replies.length, 1);
    assert.equal(clipboardCalls, 0);
    connected.write(history);
    assert.equal(clipboardCalls, 1);
    const saved = player.snapshot();
    player.restore(saved);
    assert(!player.format().includes("HIDDEN-FIXTURE"));
    assert(player.screen({ scrollback: 10 }).lines.some((line) => line.text.includes("HIDDEN-FIXTURE")));
    // Finish a mode change across a save. Reconstruct only the visible
    // text in a second terminal, then compare the next key in each.
    player.reset();
    connected.reset();
    player.write("Choose\x1b[?1");
    const partial = player.snapshot();
    player.restore(partial);
    player.write("h");
    connected.write("Choose");
    assert.deepEqual(player.screen(), connected.screen());
    const restored = Array.from(player.encode(up));
    const textOnly = Array.from(connected.encode(up));
    assert.deepEqual(restored, [27, 79, 65]);
    assert.deepEqual(textOnly, [27, 91, 65]);
    return { hiddenHistoryRecovered: true, repliesDiscarded: replies.length, clipboardCalls, restored, textOnly };
  } finally {
    player.dispose();
    connected.dispose();
  }
}

function isolatedCopies() {
  const source = new Database(":memory:");
  try {
    source.run("CREATE TABLE config(value INTEGER)");
    source.run("INSERT INTO config VALUES(90)");
    const saved = source.serialize();
    const a = Database.deserialize(Uint8Array.from(saved));
    const b = Database.deserialize(Uint8Array.from(saved));
    const values = () => [a, b, source].map((db) => db.query("SELECT value FROM config").get().value);
    try {
      assert.deepEqual(values(), [90, 90, 90]);
      a.run("UPDATE config SET value = 80");
      assert.deepEqual(values(), [80, 90, 90]);
      b.run("UPDATE config SET value = 70");
      assert.deepEqual(values(), [80, 70, 90]);
      return values();
    } finally {
      b.close();
      a.close();
    }
  } finally {
    source.close();
  }
}

async function changeWhileDeciding(owner, other, policy) {
  owner.run("UPDATE config SET value = 90, revision = 0");
  const observed = owner.query("SELECT * FROM config").get();
  let changed;
  const host = await TerminalSessionHost.create({
    engine,
    sessionId: "lesson",
    initialGeometry: { cols: grid.columns, rows: grid.rows },
    pty: {
      // This is a simulated adapter, with a real database as the destination.
      write(input) {
        assert.equal(input, "\r");
        const result =
          policy === "unconditional"
            ? owner.run("UPDATE config SET value = 80, revision = revision + 1")
            : owner.run("UPDATE config SET value = 80, revision = revision + 1 WHERE revision = ?", [
                observed.revision,
              ]);
        changed = result.changes;
      },
      resize() {},
      kill() {},
    },
  });
  try {
    host.ingest("Save?");
    const send = host.guardInput(host.grantControl());
    const prompt = host.screen();
    assert.deepEqual(owner.query("SELECT * FROM config").get(), observed);
    // A preflight read has already succeeded when the other connection commits.
    other.run("UPDATE config SET value = 70, revision = revision + 1");
    if (policy === "changed-back") {
      other.run("UPDATE config SET value = 90, revision = revision + 1");
    }
    assert.deepEqual(host.screen(), prompt);
    const { kind } = send(enter);
    assert.equal(kind, "accepted");
    assert.equal(send(enter).kind, "stale");
    const row = other.query("SELECT * FROM config").get();
    const expected = { unconditional: [1, 80, 2], conditional: [0, 70, 1], "changed-back": [0, 90, 2] };
    assert.deepEqual([changed, row.value, row.revision], expected[policy]);
    return { policy, adapter: kind, rowsChanged: changed, final: row };
  } finally {
    host.dispose();
  }
}

function lostReply(owner, reconnect) {
  // Every INSERT in deliveries represents one observable effect. The
  // destination can commit a receipt and its effect in one transaction.
  // A remote provider may offer no such operation.
  owner.run("CREATE TABLE deliveries(id INTEGER PRIMARY KEY, item TEXT)");
  owner.run("CREATE TABLE receipts(operation TEXT PRIMARY KEY, item TEXT, delivery INTEGER)");
  const count = () => reconnect.query("SELECT count(*) AS n FROM deliveries").get().n;
  const deliver = (db, operation, item) =>
    db
      .transaction(() => {
        if (operation) {
          const saved = db.query("SELECT item, delivery FROM receipts WHERE operation = ?").get(operation);
          if (saved) {
            if (saved.item !== item) throw new Error("Operation reused with different input");
            return saved.delivery;
          }
        }
        const { lastInsertRowid } = db.run("INSERT INTO deliveries(item) VALUES (?)", [item]);
        if (operation) db.run("INSERT INTO receipts VALUES (?, ?, ?)", [operation, item, lastInsertRowid]);
        return lastInsertRowid;
      })
      .immediate();
  function dropReply(operation) {
    deliver(owner, operation, "lesson");
    throw new Error("Reply lost after commit");
  }
  assert.throws(() => dropReply(null), /Reply lost/);
  assert.equal(count(), 1);
  deliver(reconnect, null, "lesson");
  const unprotected = count();
  assert.equal(unprotected, 2);

  // The operation identity belongs to one explicit intent and survives
  // reconnect. A different reader's independently approved action needs
  // its own identity. A request with changed contents is not a retry.
  const operation = "reader-a/request-1";
  assert.throws(() => dropReply(operation), /Reply lost/);
  const saved = reconnect.query("SELECT delivery FROM receipts WHERE operation = ?").get(operation);
  assert.equal(deliver(reconnect, operation, "lesson"), saved.delivery);
  assert.throws(() => deliver(reconnect, operation, "different"), /different input/);
  const protectedCount = count() - unprotected;
  assert.equal(protectedCount, 1);
  deliver(reconnect, "reader-b/request-1", "lesson");
  assert.equal(count(), unprotected + 2);
  return { unprotected, protected: protectedCount, independent: 1 };
}

const evidence = { replay: replay(), branchesAndSource: isolatedCopies() };
const directory = mkdtempSync(join(tmpdir(), "vt-publication-"));
const file = join(directory, "resource.sqlite");
try {
  const owner = new Database(file);
  const other = new Database(file);
  try {
    owner.run("CREATE TABLE config(value INTEGER NOT NULL, revision INTEGER NOT NULL)");
    owner.run("INSERT INTO config VALUES(90,0)");
    const changes = [];
    for (const policy of ["unconditional", "conditional", "changed-back"]) {
      changes.push(await changeWhileDeciding(owner, other, policy));
    }
    console.log(JSON.stringify({ ...evidence, changes, lostReply: lostReply(owner, other) }, null, 2));
  } finally {
    other.close();
    owner.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
