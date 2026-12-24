# Tasks：动作触发整页跳转时等待新页面

## 任务列表

- [x] Task 1: 动作后等待整页跳转，到达上限时写入 `waitResult`
  - 产物：`packages/next-sdk/page-tools/utils/navigation.ts`、`packages/next-sdk/page-tools/utils/network.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-navigation.test.ts`（验收 1–2）
- [x] Task 2: 页面离开时 `page-agent-tool` 立即返回
  - 产物：`packages/next-sdk/page-tools/page-agent-tool.ts`、`packages/next-sdk/page-tools/utils/page-left.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/page-left.test.ts`（说明的内容）
  - [x] 测试：`packages/webmcp-cli/test/page-navigation.e2e.test.ts`（验收 1–2，bfcache 开启和关闭各一遍）
- [x] Task 3: `next-wxt` 执行页面工具期间页面离开时返回说明
  - 产物：`packages/next-wxt/entrypoints/sidepanel/mcpServer.ts`
  - [x] 测试：`packages/next-wxt/test/page-tool-navigation.test.ts`（验收 3）
- [x] Task 4: 更新工具说明、用户文档、Skill、Spec 索引与相关 Spec
  - 产物：`packages/next-sdk/page-tools/page-agent-prompt.md`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/`

## 依赖顺序

1 → 2 → 3 → 4

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
pnpm -F @opentiny/next-wxt exec vitest run test/page-tool-navigation.test.ts
pnpm -F @opentiny/webmcp-cli build && pnpm test:browser
```
