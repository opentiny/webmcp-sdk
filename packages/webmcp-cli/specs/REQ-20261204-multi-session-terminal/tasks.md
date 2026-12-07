# Tasks：交互式本机终端多会话并行

- [x] T1：在 `packages/webmcp-cli/test/terminal-session.test.ts` 编写多会话并行读写、单会话精准关闭、并发上限拦截、多会话背压与 `disposeAll` 单元测试（TDD Red）
- [x] T2：改造 `packages/webmcp-cli/src/bridge/terminal-session.ts` 为多会话 `Map` 管理并支持 `maxSessions` 上限（TDD Green）
- [x] T3：运行 `@opentiny/webmcp-cli` 单元测试与构建验证
- [x] T4：补充空 `sessionId` 关闭语义、`kill()` 异常清理与多会话合并定时器独立性测试，并修正实现
- [x] T5：响应检视——`BRIDGE_AUTH_OK` 声明多会话能力、`PROTOCOL_VERSION` 升至 `1.3.0`、会话上限专用错误码 `-32003`，并回写 Spec 风险与已知限制
- [x] T6：响应后续检视——`kill` 失败保留名额、背压状态继承与轮询恢复、补齐 close 不发 exit / 1.2.0 握手用例，并校正 Spec 表述
- [x] T7：响应后续检视——重连同步背压、`killPtySession` 上报失败、区分加载/spawn 失败与 retained 退出通知例外
