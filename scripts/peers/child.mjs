// Deterministic foreground program. The PTY is in raw mode, so each input
// byte must arrive from the terminal. No shell interprets the received data.
import { readSync, writeSync } from "node:fs";
import { program, expectedReply } from "./fixtures.mjs";

const ask = process.argv[2] === "query";
const echo = process.argv[2] === "echo";
const respond = echo ? null : program(ask);
const input = Buffer.alloc(1);
let id = 0;
let answered = 0;
writeSync(1, "R");
while (readSync(0, input, 0, 1, null) === 1) {
  if (input[0] === 4) break;
  if (echo) {
    writeSync(1, input);
    continue;
  }
  if (ask && input[0] === 27) {
    if (answered >= id) throw Error("No outstanding query");
    const report = expectedReply(answered++);
    for (let i = 1; i < report.length; i++) {
      if (readSync(0, input, 0, 1, null) !== 1 || input[0] !== report.charCodeAt(i))
        throw Error("Incorrect cursor report");
    }
    // The controller consumes this ACK without forwarding it to the browser.
    writeSync(1, "\x06");
    continue;
  }
  const out = respond(String.fromCharCode(input[0]), id++);
  for (let offset = 0; offset < out.length;) offset += writeSync(1, out, offset, out.length - offset);
}
