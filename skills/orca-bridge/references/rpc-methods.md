# Orca Local RPC Methods Reference

All requests use newline-delimited JSON over the Unix domain socket listed in `/Users/mac/Library/Application Support/orca/orca-runtime.json`:

```json
{"id":"<uuid>","authToken":"<token>","method":"<method>","params":{}}
```

## Core

- `status.get` - Returns runtime status, `appVersion`, `hostPlatform`, `capabilities`, and live tab/leaf counts.

## Terminals

- `terminal.list` - Params: `{ "includeVisualLayouts": false, "limit"?: number, "worktree"?: string }`.
- `terminal.create` - Params: `{ "title"?: string, "command"?: string, "worktree"?: string, "focus"?: boolean, "keepOpen"?: boolean }`.
- `terminal.read` - Params: `{ "terminal": "<handle>", "limit"?: number, "cursor"?: number, "screen"?: boolean }`.
- `terminal.send` - Params: `{ "terminal": "<handle>", "text": "<string>", "enter"?: boolean, "interrupt"?: boolean, "client": { "id": "orca-cli", "type": "desktop" } }`.
- `terminal.wait` - Params: `{ "terminal": "<handle>", "for": "<pattern>", "timeoutMs"?: number }`.
- `terminal.close` - Params: `{ "terminal": "<handle>" }`.

## Other Available Method Families

To inspect exact parameter schemas for additional Orca features, connect `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli` and read the corresponding handler modules:

- `browser/` - Built-in Chromium navigation, snapshots, clicks, screenshots, and mobile device emulation.
- `computer/` - macOS desktop app listing, window inspection, and UI interaction.
- `emulator/` - Mobile emulator device control, taps, screenshots, and logcat.
- `workspaces/` and `projects/` - Worktree, repo, and project management.
- `agents/` and `orchestration/` - Agent session inspection and dispatch.
