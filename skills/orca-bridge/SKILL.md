---
name: orca-bridge
description: Connect to and control the user's running local Orca desktop app on macOS via its Unix domain socket RPC. Use whenever the user mentions Orca, asks to run commands or browsers outside the macOS sandbox (such as Playwright Chromium, gh CLI, or native builds), or wants to manage Orca terminals, workspaces, or built-in browser tabs.
allowed-tools: client
---

# Orca Bridge

Bridge sandboxed macOS agent sessions to the user's running local Orca (`Orca.app`) runtime using its newline-delimited JSON-RPC Unix domain socket.

## When to Use

- The user asks to use Orca, open or read an Orca terminal, or inspect Orca workspaces.
- A local command fails inside the macOS sandbox (for example, Chromium or Playwright `SIGSEGV`, missing keychain access for `gh`, or blocked Mach ports) and needs to run in Orca's native macOS environment.
- The user wants to drive Orca's built-in browser, emulator, or computer-use RPC methods.

## Prerequisites

- Orca must be running on the user's Mac.
- The folder `~/Library/Application Support/orca` (`/Users/<username>/Library/Application Support/orca`) must be connected so Node can read `orca-runtime.json` and connect to the active `o-*.sock` Unix domain socket.
- Local commands that connect to the Unix socket must run with `RequiresNetworkAccess: true`, because macOS Seatbelt blocks `connect()` on Unix sockets (`EPERM`) when network access is disabled.

## Steps

1. Verify folder access. Check connected folders and connect `~/Library/Application Support/orca` if it is not already connected. Connect `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli` only if you need to inspect undocumented RPC schemas.

2. Start a persistent REPL session (preferred for multi-step work so the user approves network access only once per session). Launch `scripts/orca-rpc.mjs repl` with `RequiresNetworkAccess: true` and a short `WaitMsBeforeAsync` (such as `500`) so it stays running in the background (use `/opt/homebrew/bin/node` on Apple Silicon or `/usr/local/bin/node` on Intel if `node` is not on `PATH`):

```bash
node <skill-dir>/scripts/orca-rpc.mjs repl
```

If `$HOME` in the sandbox differs from the user's macOS home directory and auto-detection cannot find `orca-runtime.json`, set `ORCA_RUNTIME_JSON="/Users/<username>/Library/Application Support/orca/orca-runtime.json"`.

Wait for the startup readiness JSON line (`{"ready":true,"appVersion":"..."}`) via `command_status`.

3. Send newline-delimited JSON requests over `stdin` (`send_command_input`) to the running REPL process without triggering new approval prompts:

- Check status: `{"id":"1","op":"status"}\n`
- List terminals: `{"id":"2","op":"terminals"}\n`
- Run an unsandboxed shell command: `{"id":"3","op":"exec","command":"gh auth status"}\n`
- Call any Orca RPC method: `{"id":"4","op":"call","method":"terminal.list","params":{"includeVisualLayouts":false}}\n`
- Shut down cleanly when finished: `{"id":"5","op":"quit"}\n`

Each request returns one JSON line on `stdout`. For `exec`, the script creates a background Orca terminal (`focus: false`), redirects stdout and stderr to a temp file in `/tmp`, waits for completion, returns `exitCode` and `output`, deletes the temp files, and closes the temporary terminal automatically.

4. For a single one-off command where a background REPL is unnecessary, run `status`, `terminals`, `exec`, or `call` directly with `RequiresNetworkAccess: true`:

```bash
node <skill-dir>/scripts/orca-rpc.mjs status
node <skill-dir>/scripts/orca-rpc.mjs exec "<shell command>"
```

See `references/rpc-methods.md` for verified method names and parameter shapes.

## Gotchas

- Do not run `/usr/local/bin/orca` directly inside the sandbox. The CLI wrapper attempts to exec `/Applications/Orca.app/Contents/MacOS/Orca` (Electron), which fails with `Operation not permitted`.
- Never print, echo, or log `authToken` or the raw contents of `orca-runtime.json`.
- Always reuse the running `repl` background process across turns when performing multiple Orca operations so the user is not prompted repeatedly for network approval.
- Passing `worktree: "path:..."` to `terminal.create` can return `selector_ambiguous` if multiple Orca workspaces share that directory. Omit `worktree` by default so Orca uses the active workspace, and `cd` inside your shell command instead.
- Prefer passing `command` directly to `terminal.create` (as `orca-rpc.mjs exec` does) rather than calling `terminal.create` followed immediately by `terminal.send`, which can race with `terminal_handle_stale`.
