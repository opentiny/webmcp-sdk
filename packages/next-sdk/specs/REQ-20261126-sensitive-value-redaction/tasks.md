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

- [x] Task 6: 名称来源污染判定覆盖 `aria-owns`、多跳/成环引用、局部根外引用、`<slot>`、空 `aria-label` / 无效引用、敏感按钮型 `input`、多个关联 `<label>`；敏感构树根与 `title` 兜底不展开敏感控件内部节点
  - 产物：`packages/next-sdk/page-tools/a11y/sensitive.ts`、`packages/next-sdk/page-tools/a11y/vnode.ts`、`packages/next-sdk/page-tools/a11y/build.ts`、`packages/next-sdk/page-tools/a11y/utils.ts`、`packages/next-sdk/test/page-tools/a11y/sensitive-values.test.ts`
- [x] Task 7: 跨快照改为记录基线敏感控件集合，出现新敏感控件且 Diff 含删除行时回退 `full`
  - 产物：`packages/next-sdk/page-tools/page-agent-tool.ts`、`packages/next-sdk/page-tools/page-state-cache.ts`、`packages/next-sdk/test/page-tools/page-agent-tool-sensitive.test.ts`
- [x] Task 8: Prompt 与文档写明脱敏只按 `type` 与 `autocomplete` 识别
  - 产物：`packages/next-sdk/page-tools/page-agent-prompt.md`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`

- [x] Task 9: `getComposedChildren` 改为按节点特征识别 `<slot>`，修复同源 iframe 内 shadow host 的分配内容不进入无障碍树；iframe 脱敏用例补充正向断言
  - 产物：`packages/next-sdk/page-tools/a11y/utils.ts`、`packages/next-sdk/test/page-tools/a11y/build.test.ts`、`packages/next-sdk/test/page-tools/a11y/sensitive-values.test.ts`

## 依赖顺序

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
pnpm -F @opentiny/next-sdk build
pnpm pr-gate
```
