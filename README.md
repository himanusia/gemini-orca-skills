# gemini-orca-skills

A Gemini Skill repository for bridging sandboxed macOS Gemini sessions to a running local **Orca** (`Orca.app`) desktop runtime over its Unix domain socket RPC.

Because Orca runs natively outside the agent sandbox, this bridge lets Gemini run unsandboxed macOS commands (such as Playwright Chromium, Bun, GitHub CLI, and local builds), manage Orca terminals, and drive Orca's built-in browser and tools.

## Repository Layout

```text
gemini-orca-skills/
├── LICENSE
├── README.md
└── skills/
    └── orca-bridge/
        ├── SKILL.md
        ├── scripts/
        │   └── orca-rpc.js
        └── references/
            └── rpc-methods.md
```

## Quick Setup in a New Gemini Session

1. Make sure **Orca** is running on your Mac.
2. Give Gemini access to this folder (`gemini-orca-skills`) and to `~/Library/Application Support/orca` (`/Users/<your-username>/Library/Application Support/orca`).
3. Tell Gemini:
   > Import and set up the `orca-bridge` skill from `gemini-orca-skills/skills/orca-bridge`.

Once imported into your Gemini Skills, you can simply ask Gemini to use Orca in future sessions without pasting setup prompts or re-connecting this repository.

## Persistent REPL Mode (Recommended: 1 Approval per Session)

macOS Seatbelt requires network access approval whenever a new sandboxed command connects to a Unix socket. To avoid approving every command individually, start `orca-rpc.js repl` once in the background and send newline-delimited JSON requests over `stdin` (use `/opt/homebrew/bin/node` on Apple Silicon if `node` is not on the sandbox `PATH`):

```bash
node skills/orca-bridge/scripts/orca-rpc.js repl
```

On startup it verifies Orca connectivity and prints a readiness JSON line. Keep the process running across turns and send one JSON request per line on `stdin`:

```json
{"id":"1","op":"status"}
{"id":"2","op":"terminals"}
{"id":"3","op":"exec","command":"gh auth status"}
{"id":"4","op":"call","method":"terminal.list","params":{"includeVisualLayouts":false}}
{"id":"5","op":"quit"}
```

Each request produces a single JSON response line on `stdout`.

## One-Shot CLI Usage

For single commands, `skills/orca-bridge/scripts/orca-rpc.js` also supports direct subcommands:

```bash
# Check Orca runtime connectivity
node skills/orca-bridge/scripts/orca-rpc.js status

# List active Orca terminals
node skills/orca-bridge/scripts/orca-rpc.js terminals

# Run a shell command in an unsandboxed Orca terminal and capture output + exit code
node skills/orca-bridge/scripts/orca-rpc.js exec "gh auth status"

# Call any Orca RPC method directly
node skills/orca-bridge/scripts/orca-rpc.js call terminal.list '{"includeVisualLayouts":false}'
```

By default, `orca-rpc.js` auto-detects `~/Library/Application Support/orca/orca-runtime.json`. Set `ORCA_RUNTIME_JSON` to override the path if needed.

## Security Notes

- The script reads `authToken` from `orca-runtime.json` in memory only and never prints or logs it.
- Temporary output files used by `exec` are written to `/tmp` and deleted immediately after reading.
