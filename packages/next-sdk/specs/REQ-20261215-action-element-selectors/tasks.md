# REQ-20261215-action-element-selectors — tasks

## 任务列表

- [x] Task 1: 新增依赖 `@medv/finder`（catalog + next-sdk dependencies）并安装
  - 产物：`pnpm-workspace.yaml`、`packages/next-sdk/package.json`（`pnpm-lock.yaml` 在本仓库被 .gitignore 忽略，不入库）
- [x] Task 2: 实现 `page-tools/utils/selector.ts`（finder 主选择器 + 结构候补选择器 + shadow/iframe/异常降级）
  - 输入：Task 1
  - 产物：`page-tools/utils/selector.ts`、`context.ts` 类型与 ctx 字段
  - [x] 测试：`packages/next-sdk/test/page-tools/action-element-selectors.test.ts`（选择器唯一命中、最短偏好、nth 结构、shadow 降级、异常不抛）
- [x] Task 3: handler 覆盖实际目标元素 + `executePageAgentTool` 统一合并 `actionElement`
  - 输入：Task 2
  - 产物：`handlers/{click,fill,select,hover}.ts`、`page-agent-tool.ts`
  - [x] 测试：同上文件（click/fill/select/hover 成功、scroll 带/不带 index、错误路径含 actionElement、不依赖 index 的动作不含）
- [x] Task 4: 文档同步：`page-agent-prompt.md`、`docs/webmcp-sdk/page-agent-tool.md`、`skills/page-agent/SKILL.md`、`specs/README.md`
- [x] Task 5: 包级测试回归 `pnpm -F @opentiny/next-sdk test`（38 文件 590 用例通过）
- [x] Task 6: PR #611 检视意见修复（敏感值按值封堵 + href 移除 + ARIA 收窄为 aria-label、SVG localName、iframe 活跃文档复查、早退回落文档化）
  - 产物：`page-tools/utils/selector.ts`、`docs/webmcp-sdk/page-agent-tool.md`、`page-agent-prompt.md`、`skills/page-agent/SKILL.md`、本 Spec requirements/design 回写
  - [x] 测试：`action-element-selectors.test.ts` 新增 6 用例（27/27 通过）；包级回归 38 文件 596 用例通过
- [x] Task 7: 用户反馈修订——采集时机改为动作前立即快照（setActionElement 即采集，getActionElement 返回选择器快照）、主选择器排除 is-active/is-hover 等临时状态类、候补选择器改为最近稳定锚点 + 局部 DOM 层级（不再强制 body 全路径）
  - 产物：`page-tools/utils/selector.ts`、`context.ts`、`page-agent-tool.ts`、`handlers/{click,fill,select,hover}.ts`（hover 采集移到派发事件前）、本 Spec requirements/design 回写、用户文档 / prompt / SKILL 同步
  - [x] 测试：`action-element-selectors.test.ts` 更新至 33 用例（动作后 DOM 变化快照不漂移、临时类排除、候补锚点局部层级等）；包级回归 38 文件 602 用例通过

## 依赖顺序

1 → 2 → 3 → 4 → 5

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
# 聚焦：
# pnpm -F @opentiny/next-sdk test -- test/page-tools/action-element-selectors.test.ts
```