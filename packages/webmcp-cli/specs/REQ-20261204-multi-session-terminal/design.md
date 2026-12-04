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
2. **并发上限 `DEFAULT_MAX_TERMINAL_SESSIONS = 12`**：可通过 `TerminalSessionManagerOptions.maxSessions` 注入以便单测覆盖小上限场景。超限时在拉起 `spawnPty` 前直接抛出 `BashInvalidParamsError`，不破坏现有会话。
3. **背压与生命周期广播**：所有会话共享同一条扩展 WebSocket 连接，因此 `pauseOutput()`、`resumeOutput()` 与 `disposeAll()` 遍历 `sessions.values()` 统一执行。
4. **关闭语义**：`close({ sessionId })` 仅终止目标会话；未携带 `sessionId` 时视为关闭全部活跃会话，兼容旧的单会话调用方式。
