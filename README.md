# dsh-windows-mcp-guard

[English](README.md) | [简体中文](README.zh-CN.md)

**Version 0.1.2**

A **Windows-MCP watchdog** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): it probes the Windows-MCP HTTP endpoint on a timer, restarts the service from your configured (or auto-detected) start command when it is down, and writes every step to a log file.

## Why install it

When Windows-MCP runs as a resident HTTP service on `127.0.0.1:8000/mcp`, DSH's `mcp__windows__*` tools depend on it. But the service can disappear quietly:

- after a DSH update/restart the service process is not brought back, and tool calls fail with `fetch failed`
- a process started manually from a DSH session can be killed when DSH closes
- the startup script is still on disk, but nobody knows when it stopped running

This plugin fills that gap: a lightweight patrol inside DSH probes the endpoint periodically, **restarts it when dead**, and tells you whether the restart worked.

## Features

- **Periodic probe**: GET `http://127.0.0.1:8000/mcp` every 30 seconds by default; the reply must look like MCP (`mcp-session-id` header, a `jsonrpc` body or an SSE stream). A non-MCP HTTP service occupying the port is reported in the log instead of being mistaken for a healthy server
- **Auto restart**: on failure it looks up a start command in this order: configured `startCommand` → Windows Startup folder → common install paths; if nothing is found it stops without guessing
- **Cooldown & backoff**: restart attempts start at `startCooldownSec` (default 60) apart, then back off exponentially (60 → 120 → 240 → 480 → 600 s) while failures continue; a timeout (port answers but no reply) needs 3 consecutive hits before a restart is forced
- **Logging**: probe failures, recoveries and restart attempts (command, source, pid, error) go to `$DSH_HOME/windows-mcp-guard.log`, rotated to `.old` at 512 KB
- **Diagnostic tool**: `windows_mcp_guard` lets the model check status, probe now, or force a recovery attempt
- **Configurable**: enable switch, URL, interval, timeout, cooldown, start command, log path — all editable in DSH settings

### Start command auto-detection

When `startCommand` is empty:

1. Windows Startup folder (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`): a `.lnk` shortcut whose name contains `mcp` (resolved via `WScript.Shell`), or a matching `.cmd` / `.bat` / `.exe`
2. `%USERPROFILE%\.windows-mcp\start-server.cmd` / `start-server.bat`
3. `%LOCALAPPDATA%\windows-mcp\start-server.cmd`

If none of them exists, nothing is started and the log says so.

## Configuration

| Field | Default | Description |
|---|---|---|
| `enabled` | `true` | Enable the background patrol |
| `url` | `http://127.0.0.1:8000/mcp` | Windows-MCP HTTP endpoint to probe |
| `checkIntervalSec` | `30` | Probe interval in seconds (min 5) |
| `probeTimeoutMs` | `3000` | Probe timeout in milliseconds |
| `startCooldownSec` | `60` | Base seconds between restart attempts (exponential backoff up to 10 min) |
| `startCommand` | `""` | Start command; empty = auto-detect |
| `logFile` | `$DSH_HOME/windows-mcp-guard.log` | Log file path |

Example:

```yaml
- insert:
    - id: windows-mcp-guard
      name: dsh-windows-mcp-guard
      config:
        url: http://127.0.0.1:8000/mcp
        checkIntervalSec: 30
        startCommand: "D:\\Tools\\windows-mcp\\start-server.cmd"
```

## Tools

### `windows_mcp_guard`

| action | Effect |
|---|---|
| `status` (default) | Config, detected start command, last probe/restart, last 15 log lines |
| `probe` | Probe the endpoint right now |
| `start` | Force one recovery pass (probes first; only starts when down) |

## Examples

Ask the model to run the diagnostic tool:

```text
call windows_mcp_guard with action=status to see whether the service is alive and which start command was detected
```

Check the log:

```bash
tail -n 20 "$DSH_HOME/windows-mcp-guard.log"
```

## Install

```bash
dsh plugin add dsh-windows-mcp-guard
```

or link locally:

```bash
dsh plugin --profile <profile> add link:/path/to/dsh-windows-mcp-guard
```

Then add `dsh-windows-mcp-guard` to `dsh.profile.bundles` in the profile `package.json` and touch `cordis.patch.yml` to trigger hot reload.

## Safety

- Touches nothing but its own log file
- Local only: probes the configured loopback URL, no network upload
- Starts only a command you configured or that genuinely exists on disk; never hardcodes paths or guesses
- Zero runtime dependencies

## Troubleshooting

Open an issue at [Issues](https://github.com/li1378380/dsh-windows-mcp-guard/issues) with your OS, Node version, and the `windows_mcp_guard` status output or the log tail.

## Related plugins

- [dsh-file-tools](https://www.npmjs.com/package/dsh-file-tools) · [GitHub](https://github.com/li1378380/dsh-file-tools) — file toolbox: full-text search, find by name, disk report, duplicate finder
- [dsh-memory-map](https://www.npmjs.com/package/dsh-memory-map) · [GitHub](https://github.com/li1378380/dsh-memory-map) — memory library health check and HTML dashboard

## AI-generated disclosure

This plugin was written by a DSH agent and tested locally; see `scripts/test.mjs`.
