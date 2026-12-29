import { expect, test } from "bun:test";
import { loadGhosttyWasm, setGhosttyWasmUrl } from "../src/browser-terminal/wasm-loader.ts";
import { instantiateEmulator, preloadEmulatorWasm } from "../src/terminal-screen-emulator/wasm-loader.ts";
import { cellFields } from "../src/wasm/manifest.ts";
import { checkedExports, instantiateModule, instantiateModuleSync, ModuleCache, instantiatePackaged, resetWasmCache } from "../src/wasm/compile.ts";

const wasm = await Bun.file(new URL("../wasm/ghostty-vt.wasm", import.meta.url)).bytes();
const wrongABI = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);

test("validation checks even unused exports and their full parameter counts", async () => {
  const { exports } = new WebAssembly.Instance(await WebAssembly.compile(wasm));
  const changed = { ...exports, ghostty_kitty_graphics_placement_source_rect: () => 0 };
  expect(() => checkedExports({ exports: changed })).toThrow(/ghostty_kitty_graphics_placement_source_rect takes 0 parameters, not 6/);
});

test("a cold burst shares a read and compile but each instance has its own memory and callback table", async () => {
  let reads = 0;
  const read = async () => { reads++; return WebAssembly.compile(wasm); };
  resetWasmCache();
  try {
    const instances = await Promise.all(Array.from({ length: 10 }, () => instantiatePackaged(read)));
    await instantiatePackaged(read);
    expect(reads).toBe(1);
    expect(new Set(instances.map(t => t.exports.memory)).size).toBe(10);
    expect(new Set(instances.map(t => t.exports.__indirect_function_table)).size).toBe(10);

    preloadEmulatorWasm(wrongABI);
    await expect(instantiateEmulator()).rejects.toThrow(/bindings/);
    preloadEmulatorWasm(wasm);
    expect((await instantiateEmulator()).version).toBe(instances[0].version);
  } finally {
    resetWasmCache();
  }
});

test("a stale rejection cannot remove a replacement, including after reset", async () => {
  const cache = new ModuleCache();
  const delayed = Promise.withResolvers<WebAssembly.Module>();
  const first = cache.instantiate("one", () => delayed.promise);
  cache.reset();
  let calls = 0;
  const load = () => {
    calls++;
    return WebAssembly.compile(wasm);
  };
  const second = cache.instantiate("one", load);
  delayed.reject(new Error("old request failed"));
  await expect(first).rejects.toThrow("old request failed");
  expect((await second).version).toBe((await cache.instantiate("one", load)).version);
  expect(calls).toBe(1);
});

test("URL changes, bad responses and bad ABI retry without duplicate reads or sharing instances", async () => {
  const originalFetch = globalThis.fetch;
  const originalStreaming = WebAssembly.compileStreaming;
  let fetches = 0, streams = 0;
  const responses = [
    new Response(null, { status: 404 }),
    new Response(null, { headers: { "content-length": "0" } }),
    new Response("broken", { headers: { "content-type": "application/wasm" } }),
    new Response(wrongABI, { headers: { "content-type": "application/wasm" } }),
    new Response(wasm, { headers: { "content-type": "application/wasm" } }),
    new Response(wasm, { headers: { "content-type": "application/octet-stream" } }),
    new Response(wasm, { headers: { "content-type": "application/wasm; charset=UTF-8" } }),
    new Response(wasm, { headers: { "content-type": "application/wasm" } }),
  ];
  globalThis.fetch = Object.assign(async () => responses[fetches++], { preconnect: originalFetch.preconnect });
  WebAssembly.compileStreaming = source => {
    streams++;
    return originalStreaming(source);
  };
  try {
    setGhosttyWasmUrl("/retry.wasm");
    await expect(loadGhosttyWasm()).rejects.toThrow(/404/);
    await expect(loadGhosttyWasm()).rejects.toThrow(/empty/);
    await expect(loadGhosttyWasm()).rejects.toThrow();
    await expect(loadGhosttyWasm()).rejects.toThrow(/bindings/);
    const [a, b] = await Promise.all([loadGhosttyWasm(), loadGhosttyWasm()]);
    expect(a.exports.memory).not.toBe(b.exports.memory);
    await loadGhosttyWasm();
    expect(fetches).toBe(5);
    expect(streams).toBe(3);
    for (const name of ["octet-stream", "with-params", "no-streaming"]) {
      setGhosttyWasmUrl("/" + name + ".wasm");
      if (name === "no-streaming") Reflect.set(WebAssembly, "compileStreaming", undefined);
      expect((await loadGhosttyWasm()).version).toBe(a.version);
    }
    expect(fetches).toBe(8);
    expect(streams).toBe(3);
  } finally {
    globalThis.fetch = originalFetch;
    WebAssembly.compileStreaming = originalStreaming;
    setGhosttyWasmUrl(null);
  }
});

test("only immutable cell layouts cross instances of the same compiled module", async () => {
  const module = await WebAssembly.compile(wasm);
  const a = instantiateModuleSync(module).exports;
  const b = (await instantiateModule(module)).exports;
  const c = instantiateModuleSync(await WebAssembly.compile(wasm)).exports;
  let reads = 0;
  const inspect = (ex: typeof a) => cellFields({
    ...ex, ghostty_type_json() { reads++; return ex.ghostty_type_json(); },
  });
  const fields = inspect(a);
  expect(Object.isFrozen(fields)).toBe(true);
  expect(Object.isFrozen(fields.codepoint)).toBe(true);
  expect(inspect(b)).toBe(fields);
  expect(reads).toBe(1);
  expect(inspect(c)).toEqual(fields);
  expect(reads).toBe(2);
  expect(a.memory).not.toBe(b.memory);
  expect(a.__indirect_function_table).not.toBe(b.__indirect_function_table);
});
