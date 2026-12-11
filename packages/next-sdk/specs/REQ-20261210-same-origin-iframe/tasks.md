# Tasks：快照进入同源 iframe

## 任务列表

- [x] Task 1: 遍历与序列化进入同源 iframe
  - 产物：`packages/next-sdk/page-tools/a11y/frame.ts`、`a11y/utils.ts`、`a11y/vnode.ts`、`utils/url.ts`、`utils/network.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/a11y/iframe.test.ts`（表单进入快照与编号；静态文字不被折叠；`body` 只有文字；`body` 隐藏；跨源占位与来源脱敏）
- [x] Task 2: 敏感控件扫描进入 iframe
  - 产物：`packages/next-sdk/page-tools/a11y/sensitive.ts`
  - [x] 测试：`iframe.test.ts`（iframe 内的敏感输入框按同样规则脱敏）
- [x] Task 3: 跨 realm 的类型判断
  - 产物：`packages/next-sdk/page-tools/a11y/config.ts`、`handlers/fill.ts`、`handlers/select.ts`、`utils/dom.ts`
  - [x] 测试：`iframe.test.ts`（编辑宿主与 `label for`）、`test/page-tools/fill.test.ts`（`handleFill - 同源 iframe 内的输入框`、`handleFill - 降级写值`）、`test/page-tools/select.test.ts`（`handleSelect - 同源 iframe 内的下拉框`，含 shadow DOM 中的下拉框）
- [x] Task 4: 遮罩边框、光标与高亮的 iframe 偏移
  - 产物：`frame.ts` 的 `frameOffset`、`page-agent-mask/SimulatorMask.ts`、`page-agent-highlight/index.ts`、`page-agent-tool.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/a11y/frame-offset.test.ts`（`frameOffset`：嵌套两层 iframe 逐层累加位置、边框与内边距；当前文档元素偏移为 0）
  - 验证：高亮框与元素的实际重合在真实浏览器中核对（jsdom 没有布局）
- [x] Task 5: iframe 旧文档的编号失效
  - 产物：`packages/next-sdk/page-tools/page-agent-tool.ts`
  - [x] 测试：`test/page-tools/page-agent-tool-diff-session.test.ts`（`pageAgentTool - 同源 iframe 的旧编号`）
- [x] Task 6: 文档、Skill 与 Spec 索引
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/page-tools/page-agent-prompt.md`、`skills/page-agent/SKILL.md`、`specs/README.md`
- [x] Task 7: iframe 内 `click` 派发给命中的后代元素
  - 产物：`patches/@page-agent__page-controller@1.12.4.patch`、根 `package.json`、`pnpm-workspace.yaml`
  - [x] 测试：`packages/next-sdk/test/page-tools/click-iframe.test.ts`（`handleClick - 同源 iframe 内的元素`）

## 依赖顺序

1 → 2 → 3 → 4 → 5 → 6 → 7

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
