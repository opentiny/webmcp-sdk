# Tasks：快照为可滚动区域分配编号并标出剩余距离

## 任务列表

- [x] Task 1: `scrollContainerToken`，`canScroll` 先比较尺寸
  - 产物：`packages/next-sdk/page-tools/utils/scroll.ts`
- [x] Task 2: `buildVNode` 输出 token 并分配编号
  - 产物：`packages/next-sdk/page-tools/a11y/vnode.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/a11y/scroll-container.test.ts`
- [x] Task 3: prompt / schema / 用户文档 / Skill / Spec 索引
  - 产物：`packages/next-sdk/page-tools/page-agent-prompt.md`、`packages/next-sdk/page-tools/schema.ts`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`
- [x] Task 4: 唯一子节点合并跳过可滚动的父节点或子节点
  - 产物：`packages/next-sdk/page-tools/a11y/vnode.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/a11y/scroll-container.test.ts`（嵌套、只含一个可点击行、tooltip 外层三种场景）
- [x] Task 5: `fill` / `select` 写入前拒绝禁用目标
  - 产物：`packages/next-sdk/page-tools/utils/dom.ts`、`packages/next-sdk/page-tools/handlers/fill.ts`、`packages/next-sdk/page-tools/handlers/select.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/fill.test.ts`、`packages/next-sdk/test/page-tools/select.test.ts`
- [x] Task 8: `isDisabledControl` 沿渲染层级检查祖先的 `aria-disabled`；`composedParent` 移入 `utils/dom.ts`
  - 产物：`packages/next-sdk/page-tools/utils/dom.ts`、`packages/next-sdk/page-tools/utils/scroll.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/fill.test.ts`（面板内控件位于 `aria-disabled` 容器里；shadow root 内控件的宿主位于 `aria-disabled` 容器里）
- [x] Task 6: `getScrollInfo` 按 RTL 换算左右距离
  - 产物：`packages/next-sdk/page-tools/utils/scroll.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/a11y/scroll-container.test.ts`（token，`scrollLeft` 为 -200 与 0）、`packages/next-sdk/test/page-tools/scroll.test.ts`（右边界）
- [x] Task 7: 用户文档、Skill 同步
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`

## 依赖顺序

1 → 2 → 3 → 4 / 5 / 6 → 7 → 8

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
