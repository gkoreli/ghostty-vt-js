// Keep the visible renderer, its matching engine and the embedded WASM
// identity together. The earlier study must still replay when npm moves.
import assert from "node:assert/strict";

export const stableStudyWterm = "0.6.1";
export const paneStudyWterm = "0.6.2";
const releases = {
  "0.6.1": {
    dom: "sha512-NjBEilwXt+UxdFmSRpbxTvtDZu7nhMiUWS03pOlB0c/TutPVzsos/eDEYpizmsgJ7pqR9DLDkduvLjPZL1lijA==",
    core: "sha512-eMA3w6mmkl1s37CdQ66Hw8Q86wbBtsOsnh+gfSD5nPkUZxegXL/5ewRZIjyyyE3BPnBsxCbPZfTVZSxEd7HxDw==",
    wasm: "471458b178f3dae014ce4e87278b4bdc4f33220be2bd6ca36ad7de8b2f6de57f",
  },
  "0.6.2": {
    dom: "sha512-GzPWTnhhnSs8ACih3AWpGZCWYTyUj6Uhx2mneMZjlqfvCJHHxPOWduW2eSnLNePkr8zL9L8PrSjKDv/tatl/FQ==",
    core: "sha512-+HqfHJNTs48nrFx2DSz9SS/tYpH9ck8srMUWRseVYUJxJHtsXZObBaDSQ7/sqeDNA4mxXd7LlHCQdvc7mxG/OA==",
    wasm: "a91394878256c3a2f7d96530ab3c9886cf82a4077b56c5bb7bae956ce6adba0c",
  },
};

export function wtermRelease(version = stableStudyWterm) {
  assert(typeof version === "string" && Object.hasOwn(releases, version), "Unpinned wterm release");
  const { dom, core, wasm } = releases[version];
  return {
    wterm: { name: "@wterm/dom", version, integrity: dom },
    wcore: { name: "@wterm/core", version, integrity: core },
    wasmSha256: wasm,
  };
}
