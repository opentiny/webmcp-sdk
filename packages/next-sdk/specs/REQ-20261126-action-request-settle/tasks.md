# Tasks：动作后等待动作期间发起的请求

## 任务列表

- [x] Task 1: 实现请求计数与 `beginAction()` / `settle()`
  - 产物：`packages/next-sdk/page-tools/utils/network.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`
- [x] Task 2: 在 `click` / `fill` / `select` / `scroll` 中接入 `settle()`
  - 产物：`packages/next-sdk/page-tools/handlers/{click,fill,select,scroll}.ts`
- [x] Task 3: 更新用户文档、Skill 与 Spec 索引
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`
- [x] Task 4: 在 `scroll` 中分离等待前位移与等待后位置快照，并在等待前派发合成 `wheel`；处理 `clone()` 失败与 XHR `send` 同步抛错时的编号清理
  - 产物：`packages/next-sdk/page-tools/handlers/scroll.ts`、`packages/next-sdk/page-tools/utils/network.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`（`handleScroll` 用例、XHR 用例、响应体已读取与 `send` 抛错的复现用例）
- [x] Task 5: 在 `settle()` DOM 稳定后复查请求；仅在动作期间登记请求并在动作结束时取消副本读取；复用 XHR 时按 `readyState` 区分 `loadend`；`waitResult` 地址去掉查询串、hash 与用户信息；合成 `wheel` 变化检测持续到等待结束
  - 产物：`packages/next-sdk/page-tools/utils/network.ts`、`packages/next-sdk/page-tools/utils/scroll.ts`、`packages/next-sdk/page-tools/handlers/scroll.ts`、`REQ-20261126-scroll-wheel-fallback` 的 `requirements.md` / `design.md`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`（加载态后发请求、URL 带凭据、XHR 复用、动作期间与动作之外取消不结束的流、滚轮拦截后等请求才渲染的复现用例）

## 依赖顺序

1 → 2 → 3 → 4 → 5

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
