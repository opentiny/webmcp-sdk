# Tasks：browserState 不输出敏感输入框的值

## 任务列表

- [x] Task 1: 抽离内部模块 `a11y/sensitive.ts`，实现完整 ASCII token / 大小写不敏感判定与安全文本采集辅助
  - 产物：`packages/next-sdk/page-tools/a11y/sensitive.ts`、`packages/next-sdk/page-tools/a11y/visibility.ts`
- [x] Task 2: 加固状态 token、名称计算、兜底文本、Static-Lift、`<select>` 选项与编辑宿主吸收路径
  - 产物：`packages/next-sdk/page-tools/a11y/config.ts`、`packages/next-sdk/page-tools/a11y/vnode.ts`、`packages/next-sdk/page-tools/a11y/utils.ts`、`packages/next-sdk/page-tools/a11y/build.ts`
- [x] Task 3: 加固工具层独立字段（`dialogs` / `validationErrors` / `tooltips`）与跨快照敏感态切换全量回退
  - 产物：`packages/next-sdk/page-tools/utils/dom.ts`、`packages/next-sdk/page-tools/page-agent-tool.ts`
- [x] Task 4: 补全单测与端到端集成测试（覆盖 Review 意见、旁路漏洞、真实 `fill`/`searchTree`/Diff 及回归）
  - 产物：`packages/next-sdk/test/page-tools/a11y/sensitive-values.test.ts`、`packages/next-sdk/test/page-tools/page-agent-tool-sensitive.test.ts`
- [x] Task 5: 更新文档、Prompt、Skill 与 Spec 索引格式
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/page-tools/page-agent-prompt.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`

## 依赖顺序

1 → 2 → 3 → 4 → 5

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
pnpm -F @opentiny/next-sdk build
pnpm pr-gate
```
