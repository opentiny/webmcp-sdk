# Tasks：黑名单元素的文字不进入其他节点的名称

## 任务列表

- [x] Task 1: 依赖库名称计算跳过黑名单元素
  - 产物：`packages/next-sdk/page-tools/a11y/vnode.ts`（`computeName` 及其调用点）
  - [x] 测试：`packages/next-sdk/test/page-tools/a11y/build.test.ts`（按钮内黑名单子元素；关联 label 与 `aria-labelledby` 引用元素内的黑名单子元素；不配置黑名单时名称不变）
- [x] Task 2: 项目文字收集跳过黑名单元素
  - 产物：`packages/next-sdk/page-tools/a11y/utils.ts`（`collectTitleLabel`）、`packages/next-sdk/page-tools/a11y/vnode.ts`（构建期兜底调用点，`collectDescendantText` 传入 `{ excluded }`）
  - [x] 测试：同上文件（label 内含密码框时的文字收集；可点击容器文字兜底；按钮与 tab 内容全部命中黑名单时不取其文字或 `title`）
- [x] Task 3: 序列化跳过黑名单元素
  - 产物：`packages/next-sdk/page-tools/a11y/vnode.ts`（`serializeVNode` 及其辅助函数）、`packages/next-sdk/page-tools/a11y/build.ts`
  - [x] 测试：同上文件（Static-Lift 上提文字；`pruneUnnamed: false` 下规则 1 折叠行）
- [x] Task 4: 文档、Skill 与 Spec 索引
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`

- [x] Task 5: 跳转进入的名称来源与敏感引用分支的直接引用例外
  - 产物：`packages/next-sdk/page-tools/a11y/vnode.ts`（`isExcludedFromName`、`getSafeAssociatedLabelName` 过滤 label）、`packages/next-sdk/page-tools/a11y/utils.ts`（`isInExcludedSubtree`；`collectDescendantText` 根节点不按 `excluded` 检查）、`packages/next-sdk/page-tools/a11y/sensitive.ts`（导出 `getComposedParent`），以及 Task 4 的文档
  - [x] 测试：同上文件（`aria-labelledby` 同时引用黑名单元素与密码框；关联 label 位于黑名单元素内，含或不含密码框；label 分配到 shadow root 中黑名单元素内的 slot；`aria-owns` 引用黑名单元素内的元素；子元素的 `aria-labelledby` 引用黑名单元素内的元素时，被引用元素的子元素文字照常计入）

- [x] Task 6: 跳过中间祖先访问到的元素、shadow slot 分配内容与引用目标扫描
  - 产物：`packages/next-sdk/page-tools/a11y/vnode.ts`（`isExcludedFromName` 增加引用边界规则，`createIdRefTargetsLookup` 替换逐次扫描的 `isAriaOwnsTarget`）、`packages/next-sdk/page-tools/a11y/utils.ts`（`collectTitleLabel` 按组合树祖先判断；`collectDescendantText` 跳过分配到黑名单内 slot 的子元素），以及 Task 4 的文档
  - [x] 测试：同上文件（子元素分配到黑名单内 slot 时的 `title` 与文字；直接引用该子元素时照常计入；下拉框选中项位于黑名单 `<optgroup>`、`listbox` 内的黑名单容器、`aria-owns` 引用的黑名单弹层内；直接引用黑名单内的下拉框或分组时选中项照常计入；直接引用含带 `id` 子元素的黑名单容器；id 含 U+00A0 的直接引用；被无关元素引用的黑名单内 label 与 `aria-owns` 目标仍不计入）

## 依赖顺序

1 → 2 → 3 → 4 → 5 → 6

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
