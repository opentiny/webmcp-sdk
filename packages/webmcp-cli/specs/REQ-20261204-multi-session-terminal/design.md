# 设计：交互式本机终端多会话并行

## 架构变更

`TerminalSessionManager`（`packages/webmcp-cli/src/bridge/terminal-session.ts`）内部状态从单一 `this.session` 改为 `Map<string, ManagedTerminalSession>`：

```ts
interface ManagedTerminalSession {
  id: string
  pty: HostPty
  cwd: string
  buffer: string
  timer: ReturnType<typeof setTimeout> | null
}
```

## 关键决策

1. **会话级独立输出合并**：原先全局共享单一 `buffer` 与 `timer`，多会话并行输出时会混入同一缓冲区导致数据串台。改为挂载在每个 `ManagedTerminalSession` 条目上，按各自的 `sessionId` 合并 16ms 窗口并按 32KB 切帧发送。
2. **并发上限 `DEFAULT_MAX_TERMINAL_SESSIONS = 12`**：可通过 `TerminalSessionManagerOptions.maxSessions` 注入以便单测覆盖小上限场景。超限时在拉起 `spawnPty` 前直接抛出 `TerminalSessionLimitError`，经 `formatSystemRpcError` 映射为 `BRIDGE_ERROR_CODE.TERMINAL_SESSION_LIMIT`（`-32003`），不破坏现有会话。
3. **背压与生命周期广播**：所有会话共享同一条扩展 WebSocket 连接，因此 `pauseOutput()`、`resumeOutput()` 与 `disposeAll()` 遍历 `sessions.values()` 统一执行。
4. **关闭语义**：`close({ sessionId })` 仅终止目标会话；仅当 `sessionId` 为 `undefined` 时视为关闭全部活跃会话，兼容旧的单会话调用方式。空字符串按未知会话幂等处理，避免未初始化的页签变量误关全部会话。主动 `close` / `disposeAll` 会先从 `sessions` 删除再 `kill`，因此不会发出 `notification/terminal_exit`；只有进程自行退出时才发该通知。
5. **清理容错**：`terminateSession()` 与 `disposeAll()` 对 `pty.kill()` 做异常隔离，用于防御测试注入或自定义 `spawnPty` 实现向外抛错；内置 `HostPty.kill()` 自身已吞掉底层 `process.kill` / `taskkill` / `term.kill` 异常。单个 `kill()` 抛错时继续清理其余会话，避免批量清理中断后残留缓冲区。
6. **握手能力声明**：`PROTOCOL_VERSION` 升至 `1.3.0`（主版本仍为 `1`，旧扩展只要 major 一致仍可握手）。`BRIDGE_AUTH_OK` 额外返回 `protocolVersion` 与 `terminal: { multiSession: true, maxSessions: 12 }`，扩展据此决定是否开放多页签。

## 风险与兼容

- **旧扩展 + 新 CLI**：`open()` 不再自动替换旧会话。当前 tiny-robot-wxt 单页签 `TerminalPortSession.open()` 在已有 `sessionId` 时会先 `close` 再 `open`，同页签重开不会泄漏；若扩展在未 `close` 的情况下连续 `open`（例如多页签未正确清理），会话会堆积，第 13 次被 `-32003` 拒绝，直到扩展重连触发 `disposeAll`。扩展应读取 `BRIDGE_AUTH_OK.terminal.multiSession` 后再开放多页签。
- **新扩展 + 旧 CLI**：旧 CLI 仍会在每次 `open` 时关掉上一个会话，且 `BRIDGE_AUTH_OK` 不含 `terminal.multiSession`。新扩展应把缺失能力视为单会话模式，避免并行 `open`。
- **统一背压的可观察影响**：
  1. 某一会话持续大量输出时，其他会话的输出与键盘回显也会一起暂停，直到 `bufferedAmount` 降到 512KB 及以下。
  2. 已处于暂停状态时新 `open` 的会话不会立刻被暂停，要等到下一帧发送触发 `applyTerminalBackpressure` 后才会暂停。
