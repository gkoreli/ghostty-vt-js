// Whose size a session has: by default the viewer in use, as tmux's `window-size latest`, or whatever a policy says.
import { expect, test } from "bun:test";

import type { TerminalGrid } from "../src/protocol/index.ts";
import type { SizePolicy, TerminalClient, TerminalSessionHost } from "../src/server/index.ts";
import { CELL, GRID, Page, program } from "./session-network.ts";

const DESK = { cols: 200, rows: 50 };
const PHONE = { cols: 45, rows: 60 };

function open(host: TerminalSessionHost, viewport: TerminalGrid): Page {
  const page = new Page(host);
  page.connect(viewport);
  page.settle();
  return page;
}

async function deskAndPhone(policy?: SizePolicy) {
  const did: string[] = [];
  const { host } = await program(false, {
    ...(policy ? { policy } : {}),
    pty: { write: (data) => { did.push(data); }, resize: ({ cols, rows }) => { did.push(`${cols}x${rows}`); }, kill() {} },
  });
  const desk = open(host, DESK);
  const phone = open(host, PHONE);
  return { host, desk, phone, did };
}

test("the session fits the viewer that was opened, typed in or resized last", async () => {
  const { host, desk, phone, did } = await deskAndPhone();
  expect(host.geometry).toEqual(PHONE);
  did.length = 0;
  desk.type("ls\r");
  desk.settle();
  phone.settle();
  // Before the program sees the key.
  expect(did).toEqual(["200x50", "ls\r"]);
  expect([phone.screen.columns, phone.screen.rows]).toEqual([200, 50]);
  phone.viewer.propose({ cols: 45, rows: 30 }, CELL);
  phone.settle();
  expect(host.geometry).toEqual({ cols: 45, rows: 30 });
});

test("the mouse, focus and answers are not use, and an older client's are told by how they begin", async () => {
  const { host, desk } = await deskAndPhone();
  for (const source of ["mouse", "focus", "reply"] as const) desk.viewer.input("\x1b[I", source);
  desk.settle();
  expect(host.geometry).toEqual(PHONE);
  const old: TerminalClient = { send() {} };
  host.handle(old, { kind: "attach", sessionId: "s", viewport: { cols: 90, rows: 30 } });
  desk.type("a");
  desk.settle();
  host.handle(old, { kind: "input", data: "\x1b[1;1R" });
  expect(host.geometry).toEqual(DESK);
  host.handle(old, { kind: "input", data: "b" });
  expect(host.geometry).toEqual({ cols: 90, rows: 30 });
});

test("when the viewer in use leaves, the one used before it follows, and a page that reconnects by itself is not in use", async () => {
  const { host, desk, phone } = await deskAndPhone();
  const tablet = open(host, { cols: 100, rows: 40 });
  desk.type("a");
  desk.settle();
  phone.cut();
  phone.connect(PHONE);
  phone.settle();
  expect(host.geometry).toEqual(DESK);
  host.detach(desk.connection!.client);
  expect(host.geometry).toEqual({ cols: 100, rows: 40 });
  host.detach(tablet.connection!.client);
  expect(host.geometry).toEqual(PHONE);
});

test("a policy of your own sees the proposals in the order of use, and null leaves the size alone", async () => {
  const seen: number[][] = [];
  const { host, desk } = await deskAndPhone((proposals) => {
    seen.push(proposals.map(({ viewport }) => viewport.cols));
    return proposals.findLast(({ viewport }) => viewport.cols >= 80)?.viewport ?? null;
  });
  expect(host.geometry).toEqual(DESK);
  desk.type("a");
  desk.settle();
  expect(seen).toEqual([[200], [200, 45], [45, 200]]);
  host.detach(desk.connection!.client);
  expect(host.geometry).toEqual(DESK);
});

test("the policy can change, and be a size of the application's choice", async () => {
  const { host, desk } = await deskAndPhone("smallest");
  expect(host.geometry).toEqual({ cols: 45, rows: 50 });
  host.setSizePolicy("largest");
  expect(host.geometry).toEqual({ cols: 200, rows: 60 });
  host.setSizePolicy(() => GRID);
  desk.type("a");
  desk.settle();
  expect(host.geometry).toEqual(GRID);
  expect([desk.screen.columns, desk.screen.rows]).toEqual([GRID.cols, GRID.rows]);
});
