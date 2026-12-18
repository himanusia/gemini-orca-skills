#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const crypto = require("node:crypto");
const path = require("node:path");
const readline = require("node:readline");

function resolveMetaPath() {
  if (process.env.ORCA_RUNTIME_JSON) {
    return process.env.ORCA_RUNTIME_JSON;
  }

  const user = process.env.USER || process.env.LOGNAME || os.userInfo().username;
  const candidates = [
    path.join(os.homedir(), "Library", "Application Support", "orca", "orca-runtime.json"),
    ...(user ? [path.join("/Users", user, "Library", "Application Support", "orca", "orca-runtime.json")] : [])
  ];

  const found = candidates.find((candidate) => fs.existsSync(candidate));
  return found || candidates[candidates.length - 1];
}

function loadRuntime(metaPath = resolveMetaPath()) {
  if (!fs.existsSync(metaPath)) {
    throw new Error(
      `Orca runtime metadata not found at ${metaPath}. Is Orca running and is ~/Library/Application Support/orca connected? (You can also set ORCA_RUNTIME_JSON.)`
    );
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const unixTransport = (meta.transports || []).find((t) => t.kind === "unix");
  if (!unixTransport || !unixTransport.endpoint) {
    throw new Error("No unix transport endpoint found in orca-runtime.json.");
  }
  if (!meta.authToken) {
    throw new Error("Missing authToken in orca-runtime.json.");
  }
  return {
    endpoint: unixTransport.endpoint,
    authToken: meta.authToken,
    runtimeId: meta.runtimeId
  };
}

function rpc(method, params, timeoutMs = 30000) {
  const { endpoint, authToken } = loadRuntime();
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(endpoint);
    let buffer = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        sock.destroy();
        reject(new Error(`RPC timeout after ${timeoutMs}ms for method: ${method}`));
      }
    }, timeoutMs);

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.end();
      if (err) reject(err);
      else resolve(value);
    };

    sock.setEncoding("utf8");
    sock.on("connect", () => {
      const payload = {
        id: crypto.randomUUID(),
        authToken,
        method,
        ...(params !== undefined ? { params } : {})
      };
      sock.write(`${JSON.stringify(payload)}\n`);
    });

    sock.on("data", (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          finish(new Error("Invalid JSON frame received from Orca runtime."));
          return;
        }
        if (frame._keepalive) {
          timer.refresh();
          continue;
        }
        finish(null, frame);
        return;
      }
    });

    sock.on("error", (err) => {
      if (err.code === "EPERM" || err.code === "EACCES") {
        finish(new Error(`Socket permission error (${err.code}). Ensure RequiresNetworkAccess=true and ~/Library/Application Support/orca is connected.`));
        return;
      }
      finish(err);
    });

    sock.on("close", () => {
      if (!settled) {
        finish(new Error("Orca runtime closed the socket before sending a response."));
      }
    });
  });
}

async function getStatus() {
  const res = await rpc("status.get");
  return {
    ok: res.ok,
    appVersion: res.result?.appVersion,
    hostPlatform: res.result?.hostPlatform,
    machineName: res.result?.machineName,
    liveTabCount: res.result?.liveTabCount,
    liveLeafCount: res.result?.liveLeafCount
  };
}

async function listTerminals() {
  const res = await rpc("terminal.list", { includeVisualLayouts: false });
  if (!res.ok) {
    throw new Error(JSON.stringify(res.error || res));
  }
  return (res.result?.terminals || []).map((t) => ({
    handle: t.handle,
    title: t.paneTitle || t.title || "(untitled)",
    worktreePath: t.worktreePath,
    branch: t.branch || "",
    connected: t.connected
  }));
}

async function execCommand({ command, worktree, timeoutMs = 60000, keepOpen = false }) {
  if (!command || !String(command).trim()) {
    throw new Error("Missing shell command for exec.");
  }

  const runId = crypto.randomBytes(6).toString("hex");
  const outFile = path.join("/tmp", `orca_exec_${runId}.log`);
  const doneFile = `${outFile}.done`;
  const wrapped = `(${command}) > ${outFile} 2>&1; echo $? > ${doneFile}`;

  const createParams = {
    title: "gemini-orca-exec",
    command: wrapped,
    focus: false,
    ...(worktree ? { worktree } : {})
  };

  const created = await rpc("terminal.create", createParams);
  if (!created.ok) {
    throw new Error(`terminal.create failed: ${JSON.stringify(created.error || created)}`);
  }

  const handle = created.result?.terminal?.handle;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (fs.existsSync(doneFile)) break;
    await new Promise((r) => setTimeout(r, 350));
  }

  const timedOut = !fs.existsSync(doneFile);
  let exitCode = timedOut ? 124 : 0;
  if (!timedOut) {
    exitCode = Number(fs.readFileSync(doneFile, "utf8").trim()) || 0;
    fs.rmSync(doneFile, { force: true });
  }

  let output = "";
  if (fs.existsSync(outFile)) {
    output = fs.readFileSync(outFile, "utf8");
    fs.rmSync(outFile, { force: true });
  }

  if (handle && !keepOpen) {
    await rpc("terminal.close", { terminal: handle }).catch(() => {});
  }

  return { exitCode, output, timedOut };
}

async function runExecCli(args) {
  let worktree;
  let timeoutMs = 60000;
  let keepOpen = false;
  const cmdParts = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--worktree" && args[i + 1]) {
      worktree = args[++i];
    } else if (arg === "--timeout" && args[i + 1]) {
      timeoutMs = Number(args[++i]) || 60000;
    } else if (arg === "--keep-open") {
      keepOpen = true;
    } else {
      cmdParts.push(arg);
    }
  }

  const command = cmdParts.join(" ").trim();
  if (!command) {
    console.error("Usage: orca-rpc.js exec [--worktree <selector>] [--timeout <ms>] [--keep-open] <shell command>");
    process.exit(1);
  }

  const { exitCode, output, timedOut } = await execCommand({ command, worktree, timeoutMs, keepOpen });
  if (output) process.stdout.write(output);
  if (timedOut) {
    console.error(`\nTimed out after ${timeoutMs}ms waiting for command completion.`);
  }
  process.exit(exitCode);
}

async function runRepl() {
  const status = await getStatus();
  if (!status.ok) {
    process.stdout.write(`${JSON.stringify({ ready: false, error: "Orca status check failed" })}\n`);
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify({ ready: true, ...status })}\n`);

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  const handleLine = async (rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify({ ok: false, error: "Invalid JSON input" })}\n`);
      return;
    }

    const id = req.id ?? null;
    try {
      if (req.op === "quit" || req.op === "exit") {
        process.stdout.write(`${JSON.stringify({ id, ok: true, bye: true })}\n`);
        rl.close();
        process.exit(0);
      }
      if (req.op === "status") {
        const result = await getStatus();
        process.stdout.write(`${JSON.stringify({ id, ok: result.ok, result })}\n`);
        return;
      }
      if (req.op === "terminals") {
        const result = await listTerminals();
        process.stdout.write(`${JSON.stringify({ id, ok: true, result })}\n`);
        return;
      }
      if (req.op === "exec") {
        const res = await execCommand({
          command: req.command,
          worktree: req.worktree,
          timeoutMs: req.timeoutMs || 60000,
          keepOpen: Boolean(req.keepOpen)
        });
        process.stdout.write(`${JSON.stringify({ id, ok: !res.timedOut && res.exitCode === 0, ...res })}\n`);
        return;
      }
      if (req.op === "call") {
        if (!req.method) throw new Error("Missing method for call op.");
        const res = await rpc(req.method, req.params, req.timeoutMs || 30000);
        process.stdout.write(`${JSON.stringify({ id, ok: Boolean(res.ok), result: res.result, error: res.error })}\n`);
        return;
      }
      process.stdout.write(`${JSON.stringify({ id, ok: false, error: `Unknown op: ${req.op}` })}\n`);
    } catch (err) {
      process.stdout.write(`${JSON.stringify({ id, ok: false, error: err?.message || String(err) })}\n`);
    }
  };

  rl.on("line", (line) => {
    chain = chain.then(() => handleLine(line));
  });

  rl.on("close", () => {
    chain.finally(() => process.exit(0));
  });
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);

  if (!subcommand || subcommand === "-h" || subcommand === "--help") {
    console.log([
      "Usage: orca-rpc.js <command> [args]",
      "",
      "Commands:",
      "  repl                                  Start persistent NDJSON stdin/stdout bridge (1 approval/session)",
      "  status                                Check Orca runtime connectivity",
      "  terminals                             List active Orca terminals",
      "  exec [opts] <shell command>           Run a command in an unsandboxed Orca terminal",
      "  call <method> [jsonParams]            Call any Orca RPC method directly"
    ].join("\n"));
    process.exit(0);
  }

  if (subcommand === "repl") {
    await runRepl();
    return;
  }

  if (subcommand === "status") {
    const status = await getStatus();
    console.log(JSON.stringify(status, null, 2));
    process.exit(status.ok ? 0 : 1);
  }

  if (subcommand === "terminals") {
    const items = await listTerminals();
    console.log(JSON.stringify(items, null, 2));
    process.exit(0);
  }

  if (subcommand === "exec") {
    await runExecCli(rest);
    return;
  }

  if (subcommand === "call") {
    const [method, rawParams] = rest;
    if (!method) {
      console.error("Usage: orca-rpc.js call <method> [jsonParams]");
      process.exit(1);
    }
    const params = rawParams ? JSON.parse(rawParams) : undefined;
    const res = await rpc(method, params);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  console.error(`Unknown subcommand: ${subcommand}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
