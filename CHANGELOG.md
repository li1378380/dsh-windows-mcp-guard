# Changelog

## 0.1.2 - 2026-12-15

- 探活升级：除了「有 HTTP 响应」，还要看 MCP 特征（mcp-session-id 头 / 响应体含 jsonrpc / SSE 流）；端口被别的 HTTP 服务占用时记录日志并跳过拉起，不再误判为健康。
- 超时（能连上但 3 秒没回音）连续 3 次才触发重启，避免服务忙/流式响应时误杀。
- 连续失败时指数退避：60 → 120 → 240 → 480 → 600 秒（上限 10 分钟），锁屏/UAC（服务起不来）期间不会高频重试。
- windows_mcp_guard 的 status 增加 mcpLike、	imedOut、startAttempts、	imeoutFailures 字段；status 不再每次重跑快捷方式探测（用 5 分钟缓存）。
## 0.1.1 - 2026-12-15

- 修复 Windows 上自动拉起时弹出黑色 cmd 窗口的问题：原实现同时传 detached: true 与 windowsHide: true，DETACHED_PROCESS 让内层 cmd 新建了一个可见控制台；Windows 下不再传 detached，由 windowsHide（CREATE_NO_WINDOW）提供隐藏控制台并被后续子进程继承。
- 注：该修复需重启 DSH 重新加载插件后生效。
## 0.1.0 - 2026-12-14

- 初始版本。
- 定时探测 Windows-MCP HTTP 端点（默认 30 秒，超时 3 秒，任意 HTTP 响应视为存活）。
- 探测失败时按「配置的启动命令 → 启动文件夹快捷键/脚本 → 常见安装路径」找启动方式并拉起；找不到就只记日志不猜。
- `startCooldownSec` 冷却，防止反复重启；日志写入 `$DSH_HOME/windows-mcp-guard.log`，超 512 KB 轮转。
- 注册 `windows_mcp_guard` 工具（`status` / `probe` / `start`）。
- 导出 Schemastery `Config`，支持在 DSH 设置页调整。
- 单元测试 `scripts/test.mjs`（10 组断言：探测、探测失败、探测顺序、日志与轮转、分离进程启动）。
