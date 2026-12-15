import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_URL = "http://127.0.0.1:8000/mcp";
export const MAX_LOG_BYTES = 512 * 1024;

/** Log file path default: $DSH_HOME/windows-mcp-guard.log (or ~/.dsh/...). */
export function defaultLogFile(env = process.env) {
  const home = env.DSH_HOME || join(env.USERPROFILE || env.HOME || homedir(), ".dsh");
  return join(home, "windows-mcp-guard.log");
}

/** Quote a path for cmd.exe if it contains whitespace. */
export function quoteIfNeeded(value) {
  const s = String(value);
  if (/^\s*".*"\s*$/.test(s)) return s;
  return /\s/.test(s) ? `"${s}"` : s;
}

/**
 * Probe an MCP HTTP endpoint (streamable HTTP).
 * Any HTTP response means the port is answering; `mcpLike` tells whether the reply
 * looks like an MCP server (session header / JSON-RPC payload / SSE stream).
 * `timedOut` is true when the request hit the timeout instead of being refused.
 */
export async function probeHttp(url, timeoutMs = 3000) {
  const started = Date.now();
  try {
    const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
    let body = "";
    try {
      const reader = res.body?.getReader?.();
      if (reader) {
        const decoder = new TextDecoder();
        let total = 0;
        while (total < 2048) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          body += decoder.decode(value, { stream: true });
        }
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
      } else {
        body = String(await res.text()).slice(0, 2048);
      }
    } catch {
      /* body unreadable / stream cut by timeout: fall back to headers */
    }
    const contentType = res.headers.get("content-type") || "";
    const sessionId = res.headers.get("mcp-session-id") || "";
    const mcpLike =
      Boolean(sessionId) ||
      /"jsonrpc"/.test(body) ||
      /^\s*(event|data):/m.test(body) ||
      contentType.includes("text/event-stream");
    return {
      alive: true,
      status: res.status,
      ms: Date.now() - started,
      mcpLike,
      contentType,
    };
  } catch (error) {
    const code = error?.cause?.code || error?.name || "error";
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    return { alive: false, status: null, error: String(code), timedOut, ms: Date.now() - started };
  }
}

/** Resolve a Windows .lnk shortcut via WScript.Shell COM. Returns { target, args, cwd } or null. */
export function resolveShortcut(lnkPath, run = execFileSync) {
  if (process.platform !== "win32") return null;
  try {
    const psPath = `'${String(lnkPath).replace(/'/g, "''")}'`;
    const script =
      `$s=(New-Object -ComObject WScript.Shell).CreateShortcut(${psPath});` +
      `Write-Output $s.TargetPath; Write-Output $s.Arguments; Write-Output $s.WorkingDirectory`;
    const out = run("powershell.exe", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
    });
    const lines = String(out).split(/\r?\n/);
    const target = (lines[0] || "").trim();
    const args = (lines[1] || "").trim();
    const cwd = (lines[2] || "").trim();
    if (!target) return null;
    return { target, args, cwd: cwd || undefined };
  } catch {
    return null;
  }
}

/**
 * Auto-detect a start command for Windows-MCP.
 * Order: startup-folder shortcut/file matching "mcp" -> standard install paths.
 * Never guesses a path that does not exist.
 */
export function detectStartCommand({ env = process.env, resolveLnk = resolveShortcut } = {}) {
  const home = env.USERPROFILE || env.HOME || homedir();

  // 1) Windows startup folder: a shortcut or script whose name mentions MCP.
  if (env.APPDATA) {
    const startup = join(env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
    if (existsSync(startup)) {
      let names = [];
      try {
        names = readdirSync(startup);
      } catch {
        names = [];
      }
      const mcpNames = names.filter((n) => /mcp/i.test(n)).sort();
      for (const entry of mcpNames) {
        const full = join(startup, entry);
        const lower = entry.toLowerCase();
        if (lower.endsWith(".lnk")) {
          let info = null;
          try {
            info = resolveLnk(full);
          } catch {
            info = null;
          }
          if (info && info.target) {
            const parts = [quoteIfNeeded(info.target)];
            if (info.args) parts.push(info.args);
            return { command: parts.join(" "), source: "startup-shortcut", cwd: info.cwd };
          }
        } else if (/\.(cmd|bat|exe)$/.test(lower)) {
          return { command: quoteIfNeeded(full), source: "startup-file", cwd: startup };
        }
      }
    }
  }

  // 2) Standard install locations.
  const standard = [
    join(home, ".windows-mcp", "start-server.cmd"),
    join(home, ".windows-mcp", "start-server.bat"),
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "windows-mcp", "start-server.cmd") : null,
  ].filter(Boolean);
  for (const candidate of standard) {
    if (existsSync(candidate)) {
      return { command: quoteIfNeeded(candidate), source: "standard-path", cwd: dirname(candidate) };
    }
  }
  return null;
}

/**
 * Launch a command detached so it does not block the plugin loop.
 * Resolves to { ok: true, pid } once the process spawned, or { ok: false, error }.
 */
export function launchDetached(command, { cwd, env = process.env } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const child = spawn(command, {
        shell: true,
        // Windows: do NOT pass detached. DETACHED_PROCESS drops the console, so a
        // nested cmd.exe/python would open a fresh visible console window. With
        // windowsHide + detached:false libuv uses CREATE_NO_WINDOW and the hidden
        // console is inherited by children (no popup).
        detached: process.platform !== "win32",
        stdio: "ignore",
        windowsHide: true,
        cwd: cwd && existsSync(cwd) ? cwd : undefined,
        env,
      });
      child.once("error", (error) => finish({ ok: false, error: String(error?.message || error) }));
      child.once("spawn", () => {
        try {
          child.unref();
        } catch {
          /* ignore */
        }
        finish({ ok: true, pid: child.pid ?? null });
      });
      // Fallback: on some shells "spawn" is not emitted reliably; don't hang.
      setTimeout(() => {
        try {
          child.unref();
        } catch {
          /* ignore */
        }
        finish({ ok: true, pid: child.pid ?? null });
      }, 1500).unref?.();
    } catch (error) {
      finish({ ok: false, error: String(error?.message || error) });
    }
  });
}

/** Append one timestamped line to the log file, rotating when it gets too big. */
export function appendLog(logFile, text) {
  try {
    mkdirSync(dirname(logFile), { recursive: true });
    try {
      if (existsSync(logFile) && statSync(logFile).size > MAX_LOG_BYTES) {
        renameSync(logFile, `${logFile}.old`);
      }
    } catch {
      /* ignore rotation errors */
    }
    appendFileSync(logFile, `${new Date().toISOString()} ${text}\n`, "utf8");
  } catch {
    /* logging must never break the guard */
  }
}

/** Read the last N lines of the log file. */
export function readTail(logFile, lines = 20) {
  try {
    const text = readFileSync(logFile, "utf8");
    const all = text.split(/\r?\n/).filter(Boolean);
    return all.slice(-Math.max(1, lines));
  } catch {
    return [];
  }
}
