# Spec：交互式本机终端多会话并行

## 元信息

- 状态：已完成
- 主责包：`packages/webmcp-cli`
- 部分取代：扩展连接改为 Native Messaging 后，背压按本机组件 stdout 的 `writableLength` 计算，不再有「重连后按新 socket 同步」；握手改用协议 `2.0.0` 的 `hello` / `hello_ok`，下文的 `BRIDGE_AUTH_OK`、协议 `1.3.0` 与 `terminal.multiSession` 已不再使用，扩展从 `hello_ok.capabilities.terminal.maxSessions` 得知并发上限。见 `REQ-20261214-wxt-native-messaging` §3、§4。
- 关联前序 Spec：`REQ-20261110-host-terminal`（扩展取代其中单终端会话自动替换旧会话的限制）

## 背景

扩展端「本机终端」升级为多页签并行模式，用户需要在多个页签中同时运行独立的宿主机交互式 Shell（例如一个页签启动常驻开发服务，另一个页签运行构建或 Git 命令）。原 `TerminalSessionManager.open()` 在每次创建新会话时都会调用 `closeActive()` 杀死上一个 PTY，需要改为按 `sessionId` 独立维护多个并发 PTY 会话。

## 范围

### In Scope

- `TerminalSessionManager` 支持多个并发 PTY 会话同时存在，按 `sessionId` 路由 `input`、`resize`、`close` 与 `notification/terminal_output`、`notification/terminal_exit`。
- `terminal/close` 携带 `sessionId` 时仅关闭目标会话；仅在未携带 `sessionId`（`undefined`）时关闭全部活跃会话，兼容旧的单会话调用方式。空字符串按未知会话处理，不得误关全部会话。主动 `close` / `disposeAll` 不发送 `notification/terminal_exit`。进程自行退出（活跃会话）或 `pty.spawn` 启动失败时发送；`node-pty` 加载失败在登记会话前以 JSON-RPC 错误返回，不发 exit。若主动 `close` 的 `kill()` 已失败并转入保留表，之后进程自行退出只释放名额、不再发 exit。
- 每个会话独立维护输出合并缓冲区与定时器，互不串流。
- 并发会话数上限保护（默认最多 12 个），超限时拒绝新建并保留现有运行中的会话；错误码为 `BRIDGE_ERROR_CODE.TERMINAL_SESSION_LIMIT`（`-32003`）。`kill()` 失败的会话仍计入上限，直至重试关闭成功或进程自行退出。
- WebSocket 积压背压（`pauseOutput` / `resumeOutput`）与连接断开清理（`disposeAll`）作用于当前全部活跃会话；暂停期间新建会话继承暂停状态；缓冲降到恢复水位后即使没有新的终端帧也会恢复；扩展重连后按新 socket 重新同步背压。
- 协议 minor 升至 `1.3.0`；`BRIDGE_AUTH_OK` 返回 `protocolVersion` 与 `terminal: { multiSession, maxSessions }`，供扩展探测多会话能力。

### Out of Scope

- 修改 JSON-RPC 方法名或协议主版本号（major 仍为 `1`）。
- 跨扩展连接重连恢复已退出的 PTY 会话。
- 在本仓库同步修改 tiny-robot-wxt 多页签 UI（扩展侧按 `BRIDGE_AUTH_OK.terminal` 接入另开变更）。

## 用户故事与验收标准

1. 作为扩展多页签终端用户，我希望连续调用多次 `terminal/open` 时旧会话继续存活，以便多个页签并行执行命令。
   - 验收：连续打开两个会话后，两个 PTY 均未 `killed`，各自的 `input`、`resize` 和输出通知按 `sessionId` 严格隔离。
2. 作为扩展多页签终端用户，我希望关闭单个页签只结束对应的 PTY，不影响其他正在运行的页签。
   - 验收：`close({ sessionId })` 仅终止目标会话且不发出 `notification/terminal_exit`；关闭未知 `sessionId`（含空字符串）仍幂等返回 `{ ok: true }` 且不影响其他活跃会话；`close({})` 关闭全部活跃会话且同样不发 exit 通知；活跃会话进程自行退出或 `pty.spawn` 启动失败时收到对应 `sessionId` 的 `notification/terminal_exit`；`node-pty` 加载失败不发 exit；`kill()` 失败后保留的会话自行退出也不发 exit。
3. 作为本地守护进程，我希望限制单个连接可同时创建的 PTY 数量，防止异常脚本耗尽系统伪终端句柄。
   - 验收：活跃会话达到上限（默认 12 个）时再次 `open` 抛出 `TerminalSessionLimitError`，经桥接映射为错误码 `-32003`，已有会话保持运行；关闭任意会话释放名额后可再次 `open`；`kill()` 抛错或返回 `false`（含生产 `killPtySession` 路径）时该会话仍占名额，可再次 `close({ sessionId })` 重试。
4. 作为本地守护进程，我希望 WebSocket 发送缓冲积压或连接断开时统一管控所有活跃 PTY。
   - 验收：`applyTerminalBackpressure` 超高水位时暂停所有活跃 PTY（含暂停期间新 `open` 的会话），回落到 512KB 及以下后全部恢复，即使没有后续终端帧；`disposeAll()` 复位暂停标记并尽力终止会话；扩展重连鉴权成功后按新 socket 缓冲重新同步（空闲则恢复，拥堵则保持暂停并轮询）；自定义或生产 `kill()` 失败不阻断其余会话清理，但失败侧不保证进程已结束且仍占名额。
5. 作为扩展，我希望握手成功后能知道对端是否支持多会话，以便决定是否开放多页签。
   - 验收：`BRIDGE_AUTH_OK` 含 `protocolVersion: "1.3.0"` 与 `terminal: { multiSession: true, maxSessions: 12 }`；显式声明 `protocolVersion: "1.2.0"` 的旧客户端只要 major 为 `1` 仍可握手。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] `packages/webmcp-cli/test/terminal-session.test.ts`、`bridge-client.test.ts` 与 `pty-backend.test.ts` 覆盖多会话、错误码、握手、close 不发 exit、重连背压同步与生产 kill 失败路径验收用例并通过
