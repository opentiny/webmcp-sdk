# 设计：WXT 本机组件持久保活终端、原生 Git Worktree 与 Agent 探测协议

## 模块划分

| 模块 | 职责 |
| --- | --- |
| `src/bridge/protocol.ts` | 扩展 `BRIDGE_METHODS`、`TERMINAL_EVENTS`、`REVERSE_CALL_PREFIXES`、`HostCapabilities` 与会话/Git/Agent 数据类型 |
| `src/bridge/pty-backend.ts` | 扩展 `SpawnHostPtyOptions` 支持 `command`、`args`、`env`，优先使用 `resolveSpawnFile` 安全启动目标命令并保持登录环境 |
| `src/bridge/terminal-session.ts` | 扩展 `TerminalSessionManager`：并发上限 24、会话元数据、256KB RingBuffer 回放、`attach`/`detach`/`list`/`updateMeta`、BEL/活跃度低频节流事件 `notification/terminal_activity` |
| `src/bridge/pty-daemon.ts` | 独立常驻进程服务端（`--mode wxt pty-daemon`），监听 `<runDir>/pty/daemon.sock`（与 `runDir/*.json` 浏览器 host 元数据目录隔离，不干扰 `discoverHosts`）并托管 `TerminalSessionManager`；客户端断开时自动 `detach` 持久会话并终止非持久会话，全部会话清空且闲置超时后自动退出 |
| `src/bridge/pty-daemon-client.ts` | `native-host` 侧连接 `pty-daemon` 的客户端；按需懒拉起 detached `pty-daemon` 进程，代理全部 `terminal/*` 请求与通知 |
| `src/bridge/git-worktree.ts` | 原生安全 Git Worktree 服务：使用 `execa('git', args)` 参数数组，零 shell 拼接，完整实现 5 个 `git/*` RPC 及安全错误码 |
| `src/bridge/agent-detector.ts` | 本机 Agent CLI 探测服务：按 PATH 解析可执行文件并短超时执行 `--version` 抽取版本号 |
| `src/bridge/native-host.ts` | 扩展 `HOST_CAPABILITIES` 与 `handleReverseCall` 路由；生产默认使用 `PtyDaemonClient` 实现跨 `native-host` 生命周期保活，单测注入 `spawnPty` 时直接走进程内 `TerminalSessionManager` |
| `src/bin.ts` | 注册隐藏子命令 `--mode wxt pty-daemon` |

## 关键设计决策

1. **为什么把 PTY 迁入独立 `pty-daemon`？**
   Chrome Native Messaging 会在扩展 Service Worker 休眠、扩展重载或关闭浏览器窗口时关闭 `native-host` 的 stdio 并发送 `SIGTERM`。只有将 PTY 托管在与 `native-host` 解耦的 `detached` 进程中，持久会话才能在浏览器重载/切页后存活。
2. **为什么保留进程内 `TerminalSessionManager` 路径？**
   既作为 `pty-daemon` 内部的唯一核心状态机（零重复逻辑），又让注入 `spawnPty` 的单元测试无需拉起子进程，保持秒级稳定执行。
3. **Git Worktree 错误码约定**
   通过自定义错误类 `GitWorktreeError(code, message)` 返回标准 JSON-RPC 错误，并在 `error.data.code` 与 `error.message` 中携带 `WORKTREE_DIRTY` / `WORKTREE_BRANCH_IN_USE` / `WORKTREE_HAS_ACTIVE_SESSIONS` / `WORKTREE_IS_MAIN`，与扩展侧 `worktree-manager.ts` 精确契合。
4. **RingBuffer 上限与安全截断**
   单会话缓冲上限 256 KiB 字符，超限时截断头部并跳过残留高代理码元，避免 `terminal/attach` 超过浏览器单帧上限（1 MiB）。
