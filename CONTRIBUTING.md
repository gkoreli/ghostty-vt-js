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
- Change the engine only by following [the upgrade steps](docs/development.md#upgrade-libghostty-vt).
- Run `mise run check` before opening a pull request. Use `bun run format` for tooling, MCP source and staged additions. Review and stage any updates. See [the toolchain guide](docs/development.md#formatting-and-linting).

## Commits

Use focused commits with direct messages. Do not include generated dependency directories or Ghostty build output.
