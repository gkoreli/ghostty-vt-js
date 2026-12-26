// Playwright installs this only in the comparison page. Identify the bytes of
// the instantiated terminal module, including loaders that compile a Response.
// Only a separate diagnostic run wraps the ABI. Keep the timed runs unwrapped.
export function observeModules(trace) {
  const modules = new WeakMap();
  const digests = [];
  for (const key of ["compile", "compileStreaming"]) {
    const compile = WebAssembly[key];
    WebAssembly[key] = async (...args) => {
      const bytes = key === "compile" ? args[0] : (await args[0]).clone().arrayBuffer();
      const [module, source] = await Promise.all([compile(...args), bytes]);
      const hash = new Uint8Array(await window.crypto.subtle.digest("SHA-256", source));
      modules.set(module, Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join(""));
      return module;
    };
  }

  const instantiate = WebAssembly.instantiate;
  let current, selected;
  WebAssembly.instantiate = async (...args) => {
    const instance = await instantiate(...args);
    const raw = instance.exports;
    if (!raw?.ghostty_terminal_vt_write) return instance;
    const digest = modules.get(args[0]);
    if (!digest) throw Error("Unidentified terminal module");
    const index = digests.push(digest) - 1;
    if (!trace) return instance;
    const wrapped = { ...raw };
    for (const [name, key] of Object.entries({
      ghostty_terminal_vt_write: "writes",
      ghostty_wasm_alloc: "allocations",
      ghostty_terminal_get: "queries",
      ghostty_render_state_update: "captures",
      ghostty_render_state_row_cells_select: "selections",
      ghostty_render_state_row_cells_get: "cellReads",
      ghostty_render_state_row_cells_get_multi: "cellReads",
    })) {
      const fn = raw[name];
      const call = (...inputs) => {
        const stats = current;
        if (!stats || selected !== index) return fn(...inputs);
        stats[key] = (stats[key] ?? 0) + 1;
        if (key === "allocations") stats.bytes += inputs[0];
        if (key !== "writes") return fn(...inputs);
        stats.input += inputs[2];
        const start = performance.now();
        stats.first ??= start;
        const result = fn(...inputs);
        stats.native += performance.now() - start;
        stats.capacity = raw.memory.buffer.byteLength;
        return result;
      };
      Object.defineProperty(call, "length", { value: fn.length });
      wrapped[name] = call;
    }
    Object.defineProperty(instance, "exports", { value: wrapped });
    return instance;
  };
  window.modules = {
    digests,
    start(index) {
      selected = index;
      if (trace) current = { writes: 0, allocations: 0, queries: 0, captures: 0, bytes: 0, input: 0, native: 0 };
    },
    stop() {
      const counters = current;
      current = undefined;
      return counters;
    },
  };
}
