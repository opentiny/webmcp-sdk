# Tasks：scroll 按百分比定位并报告当前位置

## 任务列表

- [x] Task 1: schema 新增 `percent`
  - 产物：`packages/next-sdk/page-tools/schema.ts`
- [x] Task 2: `handleScroll` 按百分比跳转、位置百分比、无滚动范围时的提示
  - 产物：`packages/next-sdk/page-tools/handlers/scroll.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/scroll.test.ts`（`handleScroll - percent 跳到指定位置`）
- [x] Task 4: `getScrollInfo` 按视觉上下方向换算距离（向上溢出的容器、`window` 视口不含滚动条），`percent` 目标位置由它换算
  - 产物：`packages/next-sdk/page-tools/utils/scroll.ts`、`packages/next-sdk/page-tools/handlers/scroll.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/scroll.test.ts`（`handleScroll - percent 跳到指定位置` 中的 column-reverse 与横向滚动条用例）
- [x] Task 3: 用户文档 / Skill / Spec 索引
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`

## 依赖顺序

1 → 2 → 4 → 3

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
