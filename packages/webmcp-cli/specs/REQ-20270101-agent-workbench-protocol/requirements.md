# Spec：WXT 本机组件持久保活终端、原生 Git Worktree 与 Agent 探测协议

## 元信息

- 状态：已实现
- 主责包：`packages/webmcp-cli`
- 关联前序 Spec：[REQ-20261214-wxt-native-messaging](../REQ-20261214-wxt-native-messaging/requirements.md)、[REQ-20261204-multi-session-terminal](../REQ-20261204-multi-session-terminal/requirements.md)
- 对齐扩展契约：`packages/robot-wxt/specs/REQ-20261231-cli-persistent-terminal-protocol/requirements.md`

## 背景

`0.2.0-rc.2` 的 `native-host` 在 Native Messaging `2.0.0` 协议上仅提供进程内瞬态 PTY（`terminal/open|input|resize|close`，并发上限 12）与通用 `system/bash`：

1. 浏览器扩展 Service Worker 休眠、扩展重载或工作台切换时，`native-host` 随 stdio 断开而退出并终止所有 PTY，正在运行的 `claude` / `codex` 会话无法持久保活。
2. `terminal/open` 尚不支持 `command` / `args` / `env` 与会话元数据（`title`、`agentType`、`repoRoot`、`worktreePath`、`persist`）。
3. 缺少原生安全的 `git/*` Worktree RPC 与本机 Agent CLI 探测（`agent/detect`），扩展侧只能依赖 `system/bash` 降级拼接命令，跨平台能力受限。

本 Spec 在不破坏 Native Messaging `2.0.0` 兼容性的前提下，补齐工作台所需的持久会话、Git Worktree 与 Agent 探测协议。

## 范围

### In Scope

1. **握手能力协商（`hello_ok.capabilities`）**：
   - `terminal: { maxSessions: 24, persist: true, launchArgs: true }`
   - `git: { worktree: true }`
   - `agent: { detect: true }`
   - `features: ['terminal.persist', 'terminal.launch_args', 'git.worktree', 'agent.detect']`
2. **持久保活终端协议与独立 `pty-daemon`**：
   - 扩展 `terminal/open` 参数：`persist`, `title`, `agentType`, `repoRoot`, `worktreePath`, `command`, `args`, `env`。
   - 新增 `terminal/list`、`terminal/attach`（含 RingBuffer 历史回放 `replay`）、`terminal/detach`（解绑流但不杀 PTY）、`terminal/update_meta`。
   - 新增低频节流事件 `notification/terminal_activity`（`{ sessionId, lastOutputAt, foregroundProcess?, bell? }`）。
   - 新增常驻守护进程命令 `--mode wxt pty-daemon` 与客户端 `PtyDaemonClient`：`native-host` 退出时仅断开 daemon 连接并 `detach` 持久会话，不终止后台 PTY；重启后的 `native-host` 重连同一 `pty-daemon` 即可无损恢复全部运行中会话。
3. **原生 Git Worktree RPC（仅限扩展反向调用，严禁 shell 拼接）**：
   - `git/repo_info`、`git/worktree_list`、`git/worktree_create`、`git/worktree_remove`、`git/status_summary`。
   - 全部通过参数数组调用 `git`，保护主工作区（`WORKTREE_IS_MAIN`）、保护含活跃会话目录（`WORKTREE_HAS_ACTIVE_SESSIONS`）、非强制遇脏改动返回 `WORKTREE_DIRTY`、分支占用返回 `WORKTREE_BRANCH_IN_USE`。
4. **本机 Agent CLI 探测（仅限扩展反向调用）**：
   - `agent/detect`：检测内置或指定 Agent CLI（`claude`, `codex`, `opencode`, `gemini`, `qwen-code`, `aider`）是否安装、解析路径及版本号。
5. **安全边界**：
   - `agent/` 与 `git/` 前缀归入 `isReverseCallMethod`，拒绝外部 CLI/MCP 客户端通过 socket 调用。

### Out of Scope

- 修改 Native Messaging 主版本号（维持 `2.0.0`）。
- 远程 SSH / 跨主机代理。

## 验收标准（AC）

1. **AC1（能力协商）**：`native-host` 握手返回的 `hello_ok.capabilities` 包含 `terminal.maxSessions = 24`、`terminal.persist = true`、`terminal.launchArgs = true`、`git.worktree = true`、`agent.detect = true` 与对应 `features`；同时 `agent/*`、`git/*`、`terminal/*` 禁止被外部 socket 客户端调用。
2. **AC2（持久会话与回放）**：`TerminalSessionManager` 支持 `persist`、`command`/`args`/`env`、元数据管理、`detach` 后不杀 PTY 且持续写入上限受控的 RingBuffer、`attach` 返回最新元数据与 `replay` 并恢复流式推送、`list` 返回运行中与（可选）已退出持久会话、`update_meta` 更新元数据、`close` 显式终止并清理，并在有输出或 BEL 时节流发送 `notification/terminal_activity`。
3. **AC3（跨 host 进程保活 `pty-daemon`）**：通过 `PtyDaemonServer` + `PtyDaemonClient` 在真实本地 Socket 上验证：客户端 1 创建 `persist: true` 会话后主动断开，PTY 继续存活并产生后台输出；客户端 2 重新连接后通过 `terminal/list` 与 `terminal/attach` 无损拿到历史回放并继续交互；非持久会话在客户端断开时自动终止。
4. **AC4（原生 Git Worktree RPC）**：在真实临时 Git 仓库上验证 `git/repo_info`、`git/worktree_list`、`git/worktree_create`（含分支已占用 `WORKTREE_BRANCH_IN_USE`）、`git/status_summary`、`git/worktree_remove`（拦截主工作区 `WORKTREE_IS_MAIN`、拦截活跃会话目录 `WORKTREE_HAS_ACTIVE_SESSIONS`、拦截未提交改动 `WORKTREE_DIRTY`、传 `force: true` 成功移除）。
5. **AC5（Agent 探测）**：`agent/detect` 可基于 PATH 与自定义执行器准确返回已安装/未安装状态、可执行路径与版本，单个 CLI 探测超时或失败不影响整体响应。
6. **AC6（兼容既有契约）**：既有 `webmcp-cli` 单元测试与构建全部通过；不破坏旧版 `terminal/open|input|resize|close` 行为。
