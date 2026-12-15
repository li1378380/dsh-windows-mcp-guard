# dsh-windows-mcp-guard

[English](README.md) | [简体中文](README.zh-CN.md)

**版本 0.1.2**

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的 **Windows-MCP 守护**：定时探测 Windows-MCP 服务的 HTTP 端口，掉了就按配置或自动探测到的启动命令把它拉起来，并把每一步写进日志。

## 为什么装它

Windows-MCP 以常驻 HTTP 服务的方式跑在 `127.0.0.1:8000/mcp` 时，DSH 的 `mcp__windows__*` 工具全靠它活着。可它偶尔会「悄悄没了」：

- DSH 更新或重启之后，服务进程没被重新拉起，工具调用直接 `fetch failed`
- 手动从 DSH 会话里拉起来的进程，DSH 一关又被带走
- 桌面上那个启动脚本还在，但没人知道它什么时候停过

`dsh-windows-mcp-guard` 就是补这个缺口的：插件在 DSH 里常驻一个轻量巡检，每隔一段时间探一次端口，**死了就拉起来**，并且告诉你拉没拉成。

## 功能

- **定时探测**：默认每 30 秒 GET 一次 `http://127.0.0.1:8000/mcp`；响应得带 MCP 特征（`mcp-session-id` 头、含 `jsonrpc` 的响应体或 SSE 流）才算服务活着。端口被非 MCP 的 HTTP 服务占着时只写日志提示，不会误判
- **自动拉起**：探测失败时按「配置的启动命令 → 启动文件夹 → 常见安装路径」的顺序找启动方式，找到就启动，**找不到就停手**（不会乱猜路径、不会乱起别的程序）
- **冷却与退避**：两次重启尝试从 `startCooldownSec`（默认 60 秒）起，连续失败指数退避（60 → 120 → 240 → 480 → 600 秒），锁屏/UAC 期间不会高频重试；单次超时（端口能连但没回音）要连续 3 次才触发重启
- **日志留痕**：每次探测失败、恢复、拉起尝试（命令、来源、pid、错误）都写进 `$DSH_HOME/windows-mcp-guard.log`，超过 512 KB 自动轮转成 `.old`
- **诊断工具**：给模型一个 `windows_mcp_guard` 工具，可查状态、立即探测、强制拉起
- **可调配置**：开关、地址、间隔、超时、冷却、启动命令、日志路径都能在 DSH 设置页里改

### 启动方式的自动探测

当 `startCommand` 留空时，按以下顺序找，找到第一个就当结果：

1. Windows 启动文件夹（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`）里名字带 `mcp` 的 `.lnk` 快捷方式——用 `WScript.Shell` 解析出它指向的命令；或同目录里的 `.cmd` / `.bat` / `.exe`
2. `%USERPROFILE%\.windows-mcp\start-server.cmd` / `start-server.bat`
3. `%LOCALAPPDATA%\windows-mcp\start-server.cmd`

都没有？那就什么都不启动，日志里写一句「未配置也未探测到启动命令」。

## 配置

在 DSH 的 **设置** 界面里可改，也可以直接写在 profile 的 `cordis.patch.yml`：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 是否开启后台巡检 |
| `url` | `http://127.0.0.1:8000/mcp` | 要探测的 Windows-MCP HTTP 地址 |
| `checkIntervalSec` | `30` | 探测间隔（秒），最小 5 |
| `probeTimeoutMs` | `3000` | 单次探测超时（毫秒） |
| `startCooldownSec` | `60` | 两次重启尝试的基础间隔（秒）；连续失败指数退避，最长 10 分钟 |
| `startCommand` | `""` | 启动命令；留空则自动探测。可以写脚本路径，也可以写完整命令行 |
| `logFile` | `$DSH_HOME/windows-mcp-guard.log` | 日志文件路径 |

示例（手写启动命令）：

```yaml
- insert:
    - id: windows-mcp-guard
      name: dsh-windows-mcp-guard
      config:
        url: http://127.0.0.1:8000/mcp
        checkIntervalSec: 30
        startCommand: "D:\\Tools\\windows-mcp\\start-server.cmd"
```

## 工具

### `windows_mcp_guard`

| action | 作用 |
|---|---|
| `status`（默认） | 返回配置、自动探测结果、上次探测/拉起结果、最近 15 行日志 |
| `probe` | 立刻探一次端口并更新状态 |
| `start` | 强制走一次恢复流程（端口活着时只是探测，不会乱启动） |

返回字段包括：`config`、`detected`（探测到的启动命令及来源）、`probe`（最近一次探测）、`state`（连续失败数、down 起始时间、最近拉起结果）、`recentLog`。

## 示例

模型判断 `mcp__windows__*` 工具缺失/报错时说一句：

```text
调用 windows_mcp_guard，action 设为 status，看服务现在活没活、启动命令是什么
```

直接查日志：

```bash
tail -n 20 "$DSH_HOME/windows-mcp-guard.log"
```

## 安装

```bash
dsh plugin add dsh-windows-mcp-guard
```

或本地 link：

```bash
dsh plugin --profile <profile> add link:/path/to/dsh-windows-mcp-guard
```

装好后把 `dsh-windows-mcp-guard` 加进 profile `package.json` 的 `dsh.profile.bundles`，改一下 `cordis.patch.yml` 触发热加载。

## 安全说明

- **不碰你的文件**：除了自己的日志文件，不写、不改、不删任何东西
- **纯本地**：只探测本机地址，不联网、不上报
- **只启动你配置或系统里真实存在的命令**：找不到就提示，不猜、不硬编码任何路径
- **零依赖**：不额外拉任何运行时包

## 遇到问题怎么办

- 装不上 / 报错 / 拉不起来：去 [Issues](https://github.com/li1378380/dsh-windows-mcp-guard/issues) 提一条，附上系统、Node 版本，以及 `windows_mcp_guard` 的 `status` 输出或日志尾部。
- 想支持别的 MCP 服务（不限于 Windows-MCP）：同样在 Issues 里说。

## 相关插件

- [dsh-file-tools](https://www.npmjs.com/package/dsh-file-tools) · [GitHub](https://github.com/li1378380/dsh-file-tools) — 文件工具箱：全文搜索、按名找文件、目录空间报告、重复文件查找
- [dsh-memory-map](https://www.npmjs.com/package/dsh-memory-map) · [GitHub](https://github.com/li1378380/dsh-memory-map) — 记忆库体检：扫一遍 `~/.memory` 出统计与网页看板

## AI 生成声明

本插件由 DSH agent 编写，经本地测试后使用；测试见 `scripts/test.mjs`。
