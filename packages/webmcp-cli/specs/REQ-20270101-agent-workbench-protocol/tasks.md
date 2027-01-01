# 任务清单：REQ-20270101-agent-workbench-protocol

- [x] 扩展 `src/bridge/protocol.ts` 协议方法、事件、能力声明与反向调用前缀白名单
- [x] 扩展 `src/bridge/pty-backend.ts` 支持 `command`、`args`、`env` 直接启动参数
- [x] 升级 `src/bridge/terminal-session.ts` 支持持久会话、RingBuffer 回放、`list`/`attach`/`detach`/`update_meta` 与 `notification/terminal_activity`
- [x] 实现常驻 `src/bridge/pty-daemon.ts` 与 `src/bridge/pty-daemon-client.ts`，并在 `src/bin.ts` 注册 `--mode wxt pty-daemon`
- [x] 实现原生安全 `src/bridge/git-worktree.ts`（5 个 `git/*` RPC）与 `src/bridge/agent-detector.ts`（`agent/detect`）
- [x] 集成至 `src/bridge/native-host.ts` 并同步更新 `specs/REQ-20261214-wxt-native-messaging/requirements.md`
- [x] 补齐单元测试：`test/terminal-persistent.test.ts`、`test/pty-daemon.test.ts`、`test/git-worktree.test.ts`、`test/agent-detector.test.ts` 及更新 `test/native-host.test.ts`
- [x] 运行 `pnpm -F @opentiny/webmcp-cli test` 与 `pnpm -F @opentiny/webmcp-cli build` 全量验证并核对文档与实现一致性
