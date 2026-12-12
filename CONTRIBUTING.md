# Contributing

Contributions are welcome through GitHub issues and pull requests.

## Setup

```bash
git clone --recurse-submodules https://github.com/gkoreli/ghostty-vt-js.git
cd ghostty-vt-js
mise trust
mise install
mise run install
mise run check
```

## Requirements

- Keep `@gkoreli/ghostty-vt-js` independent of application policy and MCP dependencies.
- [Keep the native API uncompromised](docs/architecture.md#keep-the-native-api-uncompromised). For a migration request, explain which behavior serves native users and which belongs in the adapter.
- Keep `@gkoreli/ghostty-mcp` macOS-specific and thin; reusable terminal behavior belongs in the VT package.
- Add tests for behavioral changes.
- Preserve third-party source headers and update `THIRD_PARTY_NOTICES.md` when adding derived or redistributed code.
- Change the engine only with `mise run wasm:update`, which takes a libghostty-vt release's signed module, moves `vendor/ghostty` to its tag and regenerates `src/wasm/abi.ts`. Review the header diff and release notes, and commit the module, `wasm/release.json`, the submodule pin and the generated ABI together. Never edit `src/wasm/abi.ts` by hand.
- Run `mise run check` before opening a pull request.

## Commits

Use focused commits with direct messages. Do not include generated dependency directories or Ghostty build output.
