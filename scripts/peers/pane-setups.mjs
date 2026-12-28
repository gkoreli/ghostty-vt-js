// Both presentations use the same package and WebGL2 renderer. Keep each
// paired with its own repeat in the tables, plots and static page.
export const presentations = [
  { id: "vt", repeat: "duplicate", label: "Default", plot: "paired.svg" },
  { id: "offscreen", repeat: "offscreenRepeat", label: "Offscreen", plot: "offscreen.svg" },
];
export const peers = ["addon", "wgpu", "coder"];
export const featured = [...presentations.map((p) => p.id), ...peers];
export const setups = [...featured, "canvas", "xterm", "wterm"];
export const names = {
  vt: "VT.js default WebGL2",
  offscreen: "VT.js OffscreenCanvas",
  addon: "xterm.js WebGL2",
  wgpu: "wterm WebGL2",
  coder: "ghostty-web Canvas",
  canvas: "VT.js Canvas",
  xterm: "xterm.js DOM",
  wterm: "wterm DOM",
  duplicate: "Repeat of VT.js default",
  offscreenRepeat: "Repeat of VT.js OffscreenCanvas",
};

// Use decimal rounding across the tables, charts and plots. For example,
// toFixed(2) prints 0.045 ms as 0.04 while Intl.NumberFormat prints 0.05.
const fixed = new Intl.NumberFormat("en-US", {
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
export const hundredths = (v) => (v === null ? "—" : fixed.format(Math.abs(v) < 0.005 ? 0 : v));
