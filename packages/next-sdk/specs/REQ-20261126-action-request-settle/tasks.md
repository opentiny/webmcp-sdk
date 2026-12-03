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

- [x] Task 6: `fetch` 改用 Resource Timing 条目判断结束，不再读取响应副本；原 `fetch` 同步抛错时移除登记；XHR 在 `open` 时结束上一个登记，进行中重复 `send` 时不改动登记；合成 `wheel` 的结果附带等待期间的位置变化；同步更新用户文档与 Skill
  - 产物：`packages/next-sdk/page-tools/utils/network.ts`、`packages/next-sdk/page-tools/handlers/scroll.ts`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`（同地址轮询先完成、封装改写地址、封装同步抛错、XHR 重复 `send`、XHR 再次 `open`、滚轮后位置变化的复现用例）

- [x] Task 7: Resource Timing 条目改为结束开始时间不晚于条目的登记中开始最晚的一个，并去掉 1ms 误差；XHR 包装的 `open` 在调用原 `open` 前移除上一个登记，使 `open` 同步派发的 `readystatechange` 中的 `send` 被登记；修正不透明响应只计到响应头的理由，写明封装改写地址后又重定向时的限制
  - 产物：`packages/next-sdk/page-tools/utils/network.ts`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`（同地址请求乱序完成、`open` 同步派发的 `readystatechange` 中 `send` 的复现用例）

- [x] Task 8: `fetch` 包装函数对 `fetch(null)` 不再同步抛错，解析不了请求地址时原样转发；动作开始前同一精度区间内发出的同地址请求的条目，不再结束动作期间的登记
  - 产物：`packages/next-sdk/page-tools/utils/network.ts`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`（时钟精度较粗时同地址轮询先完成、`fetch(null)` 的复现用例）

## 依赖顺序

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
