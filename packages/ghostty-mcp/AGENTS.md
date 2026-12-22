# @gkoreli/ghostty-mcp maintainer guidance

## Trust boundary

Every MCP client with access to this server can read terminal content and execute commands as the current user. Do not add network transport or implicit remote exposure here. Keep tool descriptions explicit about side effects.

## AppleScript rules

- Send text with `input text`, then send the `enter` key separately. Newlines embedded in bracketed paste do not execute reliably.
- `perform action` always targets a terminal, including global-looking actions such as `reload_config`.
- Use Ghostty key names such as `enter`, `control`, and `option`.
- Escape every string before inserting it into an AppleScript source fragment.
- Ghostty's scripting dictionary is cached at application launch; fully quit and reopen Ghostty after upgrading it.
- Complex spawn commands should explicitly invoke a shell, for example `bash -c 'command one && command two'`.

## Tests and packaging

- The package's `test` script does not contact Ghostty. Setting `GHOSTTY_LIVE_TEST=1` adds a test that opens and closes its own windows and tabs in the running app.
- Keep `@gkoreli/ghostty-vt-js` external in `tsup.config.ts`: its WASM loader resolves the module relative to its own package.
