# Tasks：下拉选项进入快照，select 按文字或 value 匹配

## 任务列表

- [x] Task 1: 原生 `<select>` 选项收集与序列化
  - 产物：`packages/next-sdk/page-tools/a11y/types.ts`、`a11y/utils.ts`、`a11y/sensitive.ts`、`a11y/vnode.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/a11y/dropdown-options.test.ts`（`buildA11yTree - 原生 select 列出选项`、`buildA11yTree - 敏感 select 列出打码后的选项`、`buildA11yTree - 禁用的原生 select`、`buildA11yTree - 选项的禁用标记`、`buildA11yTree - 隐藏与黑名单中的选项`）
- [x] Task 2: `option` 与带手势的 `listitem` 分配编号
  - 产物：`packages/next-sdk/page-tools/a11y/vnode.ts`
  - [x] 测试：`dropdown-options.test.ts`（`buildA11yTree - 自定义下拉展开后的选项`）
- [x] Task 3: 规则 1 折叠时输出未被名称覆盖的静态子节点
  - 产物：`packages/next-sdk/page-tools/a11y/vnode.ts`
  - [x] 测试：`dropdown-options.test.ts`（`serializeVNode - 折叠全静态子树时不丢字`）
- [x] Task 4: `select` 选项匹配与失败提示
  - 产物：`packages/next-sdk/page-tools/handlers/select.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/select.test.ts`（`handleSelect - 选项匹配与失败提示`）
- [x] Task 5: 文档、工具说明、Skill 与 Spec 索引
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`docs/webmcp-cli/webmcp-cli.md`、`packages/next-sdk/page-tools/page-agent-prompt.md`、`schema.ts`、`skills/page-agent/SKILL.md`、`specs/README.md`

## 依赖顺序

1 → 2 → 3 → 4 → 5

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
