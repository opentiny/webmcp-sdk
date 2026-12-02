# Tasks：动作后等待动作期间发起的请求

## 任务列表

- [x] Task 1: 请求计数与 `beginAction()` / `settle()`
  - 产物：`packages/next-sdk/page-tools/utils/network.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`
- [x] Task 2: `click` / `fill` / `select` / `scroll` 改用 `settle()`
  - 产物：`packages/next-sdk/page-tools/handlers/{click,fill,select,scroll}.ts`
- [x] Task 3: 用户文档 / Skill / Spec 索引
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`
- [x] Task 4: `scroll` 位移与等待后位置分开取快照，合成 `wheel` 移到等待之前；`clone()` 失败与 XHR `send` 同步抛错时移除编号
  - 产物：`packages/next-sdk/page-tools/handlers/scroll.ts`、`packages/next-sdk/page-tools/utils/network.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`（`handleScroll` 用例、XHR 用例、响应体已读取与 `send` 抛错的复现用例）

## 依赖顺序

1 → 2 → 3 → 4

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
