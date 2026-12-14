import { defineTool } from "@deepseek-ai/dsh-tools";
import Schema from "@deepseek-ai/schemastery";
import {
  appendLog,
  defaultLogFile,
  detectStartCommand,
  launchDetached,
  probeHttp,
  readTail,
} from "./core.mjs";

export const name = "dsh-windows-mcp-guard";
export const inject = ["tools"];

export const Config = Schema.object({
  enabled: Schema.boolean()
    .default(true)
    .description("Enable the background patrol (probe + auto restart)."),
  url: Schema.string()
    .default("http://127.0.0.1:8000/mcp")
    .description("Windows-MCP HTTP endpoint to probe."),
  checkIntervalSec: Schema.number()
    .default(30)
    .description("Probe interval in seconds (minimum 5)."),
  probeTimeoutMs: Schema.number()
    .default(3000)
    .description("Probe timeout in milliseconds."),
  startCooldownSec: Schema.number()
    .default(60)
    .description("Minimum seconds between two restart attempts."),
  startCommand: Schema.string()
    .default("")
    .description("Command that starts Windows-MCP. Leave empty to auto-detect from the Startup folder or ~/.windows-mcp."),
  logFile: Schema.string()
    .default("")
    .description("Log file path. Default: $DSH_HOME/windows-mcp-guard.log"),
});

const RENDER = (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }];
const MIN_INTERVAL_SEC = 5;
const DETECT_TTL_MS = 5 * 60 * 1000;
const LOG_REPEAT_GUARD_MS = 5 * 60 * 1000;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function apply(ctx, config = {}) {
  const cfg = {
    enabled: config.enabled !== false,
    url: typeof config.url === "string" && config.url.trim() ? config.url.trim() : "http://127.0.0.1:8000/mcp",
    checkIntervalSec: clamp(Number(config.checkIntervalSec) || 30, MIN_INTERVAL_SEC, 86400),
    probeTimeoutMs: clamp(Number(config.probeTimeoutMs) || 3000, 500, 60000),
    startCooldownSec: clamp(Number(config.startCooldownSec ?? 60) || 0, 0, 86400),
    startCommand: typeof config.startCommand === "string" ? config.startCommand.trim() : "",
  };
  const logFile = (typeof config.logFile === "string" && config.logFile.trim()) || defaultLogFile(process.env);

  const state = {
    lastProbe: null,
    consecutiveFailures: 0,
    downSince: null,
    lastStartAt: 0,
    lastStartResult: null,
  };

  let busy = false;
  let stopped = false;
  let lastLogKey = "";
  let lastLogAt = 0;
  let detectCache = { at: 0, value: undefined };

  function log(text) {
    appendLog(logFile, text);
  }

  function logOnce(key, text) {
    const now = Date.now();
    if (key === lastLogKey && now - lastLogAt < LOG_REPEAT_GUARD_MS) return;
    lastLogKey = key;
    lastLogAt = now;
    log(text);
  }

  log(
    `patrol started: url=${cfg.url} every ${cfg.checkIntervalSec}s` +
      ` (startCommand: ${cfg.startCommand || "auto-detect"}, enabled=${cfg.enabled})`,
  );

  function getCommand(refresh = false) {
    if (cfg.startCommand) return { command: cfg.startCommand, source: "config" };
    const now = Date.now();
    if (!refresh && detectCache.at && now - detectCache.at < DETECT_TTL_MS) return detectCache.value;
    let detected = null;
    try {
      detected = detectStartCommand({ env: process.env });
    } catch {
      detected = null;
    }
    detectCache = { at: now, value: detected };
    return detected;
  }

  async function tick(force = false) {
    if (stopped || busy) return;
    busy = true;
    try {
      const probe = await probeHttp(cfg.url, cfg.probeTimeoutMs);
      const now = Date.now();
      state.lastProbe = {
        at: new Date(now).toISOString(),
        alive: probe.alive,
        status: probe.status ?? null,
        error: probe.error ?? null,
        ms: probe.ms ?? null,
      };

      if (probe.alive) {
        if (state.downSince) {
          log(`recovered: ${cfg.url} answered with HTTP ${probe.status} (down since ${state.downSince})`);
        }
        state.consecutiveFailures = 0;
        state.downSince = null;
        return;
      }

      state.consecutiveFailures += 1;
      if (!state.downSince) {
        state.downSince = new Date(now).toISOString();
        log(`down: probe ${cfg.url} failed (${probe.error || "no response"})`);
      }

      if (!force && state.lastStartAt && now - state.lastStartAt < cfg.startCooldownSec * 1000) return;

      const detected = getCommand();
      if (!detected) {
        logOnce(
          "no-command",
          "service is down but no start command is configured or detected; set startCommand in settings",
        );
        return;
      }

      state.lastStartAt = now;
      const launched = await launchDetached(detected.command, { cwd: detected.cwd });
      state.lastStartResult = {
        at: new Date(Date.now()).toISOString(),
        ok: launched.ok,
        pid: launched.pid ?? null,
        error: launched.error ?? null,
        command: detected.command,
        source: detected.source,
      };
      log(
        `start attempted via ${detected.source}: ${
          launched.ok ? `launched pid ${launched.pid}` : `failed: ${launched.error}`
        }`,
      );
    } finally {
      busy = false;
    }
  }

  ctx.effect(() => {
    if (!cfg.enabled) return () => {};
    const initial = setTimeout(() => {
      void tick(false);
    }, 3000);
    const timer = setInterval(() => {
      void tick(false);
    }, cfg.checkIntervalSec * 1000);
    initial.unref?.();
    timer.unref?.();
    return () => {
      stopped = true;
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, "windows-mcp-guard patrol");

  ctx.tools.register(
    defineTool({
      name: "windows_mcp_guard",
      description:
        "Inspect and recover the local Windows-MCP HTTP server used by DSH's windows MCP client. " +
        "Use 'status' to see config, the auto-detected start command, last probe/restart and recent log lines; " +
        "'probe' to check the endpoint right now; 'start' to force a recovery attempt (launches the start command when the endpoint is down).",
      parameters: {
        action: {
          type: "string",
          description: "status (default) | probe | start",
        },
      },
      output: { schema: { type: "json" }, render: RENDER },
      async execute(args = {}) {
        try {
          const action = String(args?.action || "status").toLowerCase();
          if (action === "probe") {
            const probe = await probeHttp(cfg.url, cfg.probeTimeoutMs);
            state.lastProbe = {
              at: new Date().toISOString(),
              alive: probe.alive,
              status: probe.status ?? null,
              error: probe.error ?? null,
              ms: probe.ms ?? null,
            };
          } else if (action === "start") {
            await tick(true);
          }
          return {
            ok: true,
            action,
            config: {
              enabled: cfg.enabled,
              url: cfg.url,
              checkIntervalSec: cfg.checkIntervalSec,
              probeTimeoutMs: cfg.probeTimeoutMs,
              startCooldownSec: cfg.startCooldownSec,
              startCommand: cfg.startCommand || null,
              logFile,
            },
            detected: getCommand(true),
            probe: state.lastProbe,
            state: {
              consecutiveFailures: state.consecutiveFailures,
              downSince: state.downSince,
              lastStartAt: state.lastStartAt ? new Date(state.lastStartAt).toISOString() : null,
              lastStartResult: state.lastStartResult,
              patrolRunning: cfg.enabled && !stopped,
            },
            recentLog: readTail(logFile, 15),
          };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
    }),
  );
}
