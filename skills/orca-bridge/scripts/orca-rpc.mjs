#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";
import crypto from "node:crypto";
import path from "node:path";

const DEFAULT_META_PATH = "/Users/mac/Library/Application Support/orca/orca-runtime.json";

function loadRuntime(metaPath = process.env.ORCA_RUNTIME_JSON || DEFAULT_META_PATH) {
  if (!fs.existsSync(metaPath)) {
    throw new Error(`Orca runtime metadata not found at ${metaPath}. Is Orca running and is the folder connected?`);
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const unixTransport = (meta.transports || []).find((t) => t.kind === "unix");
  if (!unixTransport?.endpoint) {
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

export function rpc(method, params, timeoutMs = 30000) {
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
        finish(new Error(`Socket permission error (${err.code}). Ensure RequiresNetworkAccess=true and the Orca Application Support folder is connected.`));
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

async function runExec(args) {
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
    console.error("Usage: orca-rpc.mjs exec [--worktree <selector>] [--timeout <ms>] [--keep-open] <shell command>");
    process.exit(1);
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
    console.error("terminal.create failed:", JSON.stringify(created.error || created));
    process.exit(1);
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

  if (fs.existsSync(outFile)) {
    const output = fs.readFileSync(outFile, "utf8");
    fs.rmSync(outFile, { force: true });
    process.stdout.write(output);
  }

  if (handle && !keepOpen) {
    await rpc("terminal.close", { terminal: handle }).catch(() => {});
  }

  if (timedOut) {
    console.error(`\nTimed out after ${timeoutMs}ms waiting for command completion.`);
  }
  process.exit(exitCode);
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);

  if (!subcommand || subcommand === "-h" || subcommand === "--help") {
    console.log([
      "Usage: orca-rpc.mjs <command> [args]",
      "",
      "Commands:",
      "  status                                Check Orca runtime connectivity",
      "  terminals                             List active Orca terminals",
      "  exec [opts] <shell command>           Run a command in an unsandboxed Orca terminal",
      "  call <method> [jsonParams]            Call any Orca RPC method directly"
    ].join("\n"));
    process.exit(0);
  }

  if (subcommand === "status") {
    const res = await rpc("status.get");
    console.log(JSON.stringify({
      ok: res.ok,
      appVersion: res.result?.appVersion,
      hostPlatform: res.result?.hostPlatform,
      machineName: res.result?.machineName,
      liveTabCount: res.result?.liveTabCount,
      liveLeafCount: res.result?.liveLeafCount
    }, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  if (subcommand === "terminals") {
    const res = await rpc("terminal.list", { includeVisualLayouts: false });
    if (!res.ok) {
      console.error(JSON.stringify(res.error || res, null, 2));
      process.exit(1);
    }
    const items = (res.result?.terminals || []).map((t) => ({
      handle: t.handle,
      title: t.paneTitle || t.title || "(untitled)",
      worktreePath: t.worktreePath,
      branch: t.branch || "",
      connected: t.connected
    }));
    console.log(JSON.stringify(items, null, 2));
    process.exit(0);
  }

  if (subcommand === "exec") {
    await runExec(rest);
    return;
  }

  if (subcommand === "call") {
    const [method, rawParams] = rest;
    if (!method) {
      console.error("Usage: orca-rpc.mjs call <method> [jsonParams]");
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
