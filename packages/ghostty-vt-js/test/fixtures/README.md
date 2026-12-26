# Test fixtures

## shell-commands.json

Interactive PTY output from zsh and Bash in a 120 × 24 terminal, starting at the first marked prompt.
The zsh hooks are in the [guide](../../../../docs/getting-started.md#wait-for-a-program). Bash used
`PS1` for A and B, `PS0` for C and `PROMPT_COMMAND` for D and the exit code. Both shells ran
`echo fail && false`, `true`, `printf "0%%\\r100%%\\n"` and `printf "\\033[2J\\033[H"`.
Keep the cursor movement and padding. They exercise the shell's actual prompt redraws.

## rex-terminal-stream.bin

The stream bytes of one Rex `rex.data.terminal.v1` data connection, recorded after the WELCOME
(1,501 bytes). Rex `0.0.1793741575-g1b6654`, recorded 2026-11-05 on a throwaway Rex server with a
60 × 12 bash pane that ran `printf "\033[1;32mwisp-ok\033[0m %s\n" $((6*7)); echo line-two`
before the stream opened and `echo after-stream-start` after it.

Layout, as documented by the Rex server at `/llms.txt` ("The Terminal Stream"):

1. bytes 0–1268: a Ghostty snapshot (`GHOSTSNP`, format version 1) of the pane;
2. a Rex message `ESC _ rex1;<nonce>;{"type":"resize",...} ESC \`;
3. the program's live output.

The snapshot ends at its FINISH record. Bytes after it are not part of the snapshot.
