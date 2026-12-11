# Tasks：子元素全部隐藏时保留行文字

## 任务列表

- [x] Task 1: 末级文本兜底只统计会生成 VNode 的子元素
  - 产物：`packages/next-sdk/page-tools/a11y/vnode.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/a11y/build.test.ts`（`display: none` 按钮组；`hidden` / `aria-hidden` / `visibility: hidden` 子元素；可见与隐藏子元素并存时不重复、不泄露隐藏文字；行内唯一子元素命中黑名单时不收入其文字；shadow root 只有隐藏元素且无 slot、有 slot、只有文本、嵌套 slot 内层隐藏）
- [x] Task 2: Skill 与 Spec 索引
  - 产物：`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`

## 依赖顺序

1 → 2

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
