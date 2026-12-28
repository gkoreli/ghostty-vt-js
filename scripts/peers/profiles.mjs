// Stable products are the comparison. Renderer options and the identical-build
// control run in the same blocks but are reported separately.
export const profiles = {
  vt: { name: "VT.js", pkg: "vt118", backend: "webgl2" },
  xterm: { name: "xterm.js", pkg: "xterm", backend: "dom" },
  coder: { name: "ghostty-web", pkg: "coder", backend: "canvas" },
  wterm: { name: "wterm", pkg: "wterm", backend: "dom" },
  canvas: { name: "VT.js Canvas", pkg: "vt118", backend: "canvas", option: true },
  addon: { name: "xterm.js WebGL", pkg: "xterm", backend: "webgl2", option: true },
  wgpu: { name: "wterm WebGL", pkg: "wterm", backend: "webgl2", option: true },
  offscreen: { name: "VT.js OffscreenCanvas", pkg: "vt118", backend: "webgl2", option: true },
};
export const visible = Object.keys(profiles).filter((id) => id !== "offscreen");
export const controls = [...visible, "duplicate"];
export const studyProfiles = (includeOffscreen) => (includeOffscreen ? [...visible, "offscreen"] : visible);
export const studyArms = (includeOffscreen) =>
  includeOffscreen ? [...controls, "offscreen", "offscreenRepeat"] : controls;
export const profileFor = (id) => (id === "duplicate" ? "vt" : id === "offscreenRepeat" ? "offscreen" : id);
export const grid = { cols: 80, rows: 20 };
export const workloadNames = ["plain", "styled", "unicode", "redraw"];
export const workloadLabels = ["Plain log", "Styled log", "CJK text", "Synchronized updates"];

// A randomized Williams square for an even number of treatments. Every arm
// appears once in each slot and follows every other arm once within a square.
export function schedule(seed, treatments = controls) {
  let state = seed;
  function permute(array) {
    const result = [...array];
    for (let n = result.length; n > 1; n--) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      const i = Math.floor((n * state) / 2 ** 32);
      [result[i], result[n - 1]] = [result[n - 1], result[i]];
    }
    return result;
  }
  const labels = permute(treatments);
  const n = labels.length;
  return permute(
    labels.map((_, base) =>
      labels.map((_, i) => {
        const offset = i % 2 === 0 ? -i / 2 : (i + 1) / 2;
        return labels[(base + offset + n) % n];
      }),
    ),
  );
}
export const seeds = [0x6d41524b, 0x5343524e];
