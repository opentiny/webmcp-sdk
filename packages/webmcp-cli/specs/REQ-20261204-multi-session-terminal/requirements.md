# Spec：交互式本机终端多会话并行

## 元信息

- 状态：已完成
- 主责包：`packages/webmcp-cli`
- 关联前序 Spec：`REQ-20261110-host-terminal`（扩展取代其中单终端会话自动替换旧会话的限制）

## 背景

扩展端「本机终端」升级为多页签并行模式，用户需要在多个页签中同时运行独立的宿主机交互式 Shell（例如一个页签启动常驻开发服务，另一个页签运行构建或 Git 命令）。原 `TerminalSessionManager.open()` 在每次创建新会话时都会调用 `closeActive()` 杀死上一个 PTY，需要改为按 `sessionId` 独立维护多个并发 PTY 会话。

## 范围

### In Scope

- `TerminalSessionManager` 支持多个并发 PTY 会话同时存在，按 `sessionId` 路由 `input`、`resize`、`close` 与 `notification/terminal_output`、`notification/terminal_exit`。
- `terminal/close` 携带 `sessionId` 时仅关闭目标会话；仅在未携带 `sessionId`（`undefined`）时关闭全部活跃会话，兼容旧的单会话调用方式。空字符串按未知会话处理，不得误关全部会话。
- 每个会话独立维护输出合并缓冲区与定时器，互不串流。
- 并发会话数上限保护（默认最多 12 个），超限时拒绝新建并保留现有运行中的会话。
- WebSocket 积压背压（`pauseOutput` / `resumeOutput`）与连接断开清理（`disposeAll`）作用于当前全部活跃会话。

### Out of Scope

- 修改 JSON-RPC 方法名或协议主版本号（`PROTOCOL_VERSION` 保持兼容）。
- 跨扩展连接重连恢复已退出的 PTY 会话。

## 用户故事与验收标准

1. 作为扩展多页签终端用户，我希望连续调用多次 `terminal/open` 时旧会话继续存活，以便多个页签并行执行命令。
   - 验收：连续打开两个会话后，两个 PTY 均未 `killed`，各自的 `input`、`resize` 和输出通知按 `sessionId` 严格隔离。
2. 作为扩展多页签终端用户，我希望关闭单个页签只结束对应的 PTY，不影响其他正在运行的页签。
   - 验收：`close({ sessionId })` 仅终止目标会话；关闭未知 `sessionId`（含空字符串）仍幂等返回 `{ ok: true }` 且不影响其他活跃会话；`close({})` 关闭全部活跃会话。
3. 作为本地守护进程，我希望限制单个连接可同时创建的 PTY 数量，防止异常脚本耗尽系统伪终端句柄。
   - 验收：活跃会话达到上限（默认 12 个）时再次 `open` 抛出 `BashInvalidParamsError`，已有会话保持运行；关闭任意会话释放名额后可再次 `open`。
4. 作为本地守护进程，我希望 WebSocket 发送缓冲积压或连接断开时统一管控所有活跃 PTY。
   - 验收：`applyTerminalBackpressure` 超高水位时暂停所有活跃 PTY，回落后全部恢复；`disposeAll()` 终止所有活跃 PTY 并清空缓冲区，单个 PTY 的 `kill()` 异常不阻断其余会话清理。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] `packages/webmcp-cli/test/terminal-session.test.ts` 覆盖全部多会话与边界验收用例并通过
