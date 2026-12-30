// Optional standalone guest experiment for ADR-056. See the adjacent README.
// No network device, real directory, credentials or guest image from a reader.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { TextDecoder } from "node:util";
import { createKernel, MemoryFs, encodeSnapshot, decodeSnapshot } from "unkernel/web";

const kernel = readFileSync(new URL(import.meta.resolve("unkernel/unkernel.wasm")));
const config = { kernel, cpus: 1, memoryMiB: 192, worker: false };
const blank = () => new MemoryFs({ "events.txt": new Uint8Array() });
const contents = (fs) => fs.readText("/events.txt");
const line = "delivered\n";

async function capture(fs) {
  const vm = await createKernel(config);
  try {
    await vm.mount("/work", fs, { inodes: "path" });
    // Schedule an action before announcing the checkpoint. No subsequent
    // shell input is needed. Keep the shell alive until the owner stops it.
    const code = String.raw`(sleep 1; printf 'delivered\n' >> events.txt) &
job=$!
printf 'READY\n'
wait "$job"
sleep 20`;
    const tty = await vm.spawn("/bin/sh", ["-ec", code], {
      cwd: "/work",
      detachable: true,
      cols: 80,
      rows: 24,
      env: { TERM: "xterm-256color" },
    });
    const reader = tty.output.getReader();
    let text = "";
    while (!text.includes("READY")) {
      const { value, done } = await reader.read();
      assert(!done, "Program stopped before arming the write");
      text += new TextDecoder().decode(value);
    }
    let image;
    await vm.snapshot({
      commit(state) {
        assert.equal(state.ttys.length, 1);
        assert.equal(state.disks.length, 0);
        assert.equal(state.devices.network, undefined);
        assert.equal(contents(fs), "", "Write already occurred. Discard this capture.");
        image = encodeSnapshot(state);
      },
    });
    assert(image);
    return image;
  } finally {
    await vm.stop();
  }
}

async function resume(image, fs) {
  const before = contents(fs);
  const restore = decodeSnapshot(image);
  const vm = await createKernel({ ...config, restore, mounts: { "/work": { fs, inodes: "path" } } });
  try {
    // Never call attach, write or exec on a restored machine. The only
    // observation is a poll of the host's own in-memory file.
    const end = performance.now() + 6000;
    while (contents(fs) === before && performance.now() < end) await delay(10);
    assert.equal(contents(fs), before + line);
  } finally {
    await vm.stop();
  }
}

const timer = setTimeout(() => {
  console.error("Guest probe timed out");
  process.exit(1);
}, 45000);
try {
  const source = blank();
  const image = await capture(source);
  const a = blank();
  const b = blank();
  const shared = blank();
  await resume(image, a);
  await resume(image, b);
  await resume(image, shared);
  await resume(image, shared);
  assert.equal(contents(source), "");
  assert.equal(contents(a), line);
  assert.equal(contents(b), line);
  assert.equal(contents(shared), line + line);
  console.log(
    JSON.stringify({ source: contents(source), isolated: [contents(a), contents(b)], shared: contents(shared) }),
  );
} finally {
  clearTimeout(timer);
}
