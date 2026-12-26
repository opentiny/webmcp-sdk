# Tasks：工具结果只陈述已确认的事实

## 任务列表

- [x] Task 1: `page-agent-tool` 的错误、`actionNote`、搜索结果与选项匹配文案
  - 产物：`packages/next-sdk/page-tools/{context.ts,utils/network.ts,a11y/search.ts,handlers/select.ts}`
  - [x] 测试：`packages/next-sdk/test/page-tools/page-agent-tool-diff-session.test.ts`、`action-feedback.test.ts`、`select.test.ts`、`a11y/search.test.ts`（验收 1）
- [x] Task 2: 工具说明与 ReAct 截图说明
  - 产物：`packages/next-sdk/page-tools/page-agent-prompt.md`、`packages/next-sdk/agent/AgentModelProvider.ts`
- [x] Task 3: `webmcp-cli` 执行期间页面跳转与工具没有返回值的文案
  - 产物：`packages/webmcp-cli/src/commands/run.ts`、`packages/webmcp-cli/src/adapters/cdp-adapter.ts`
  - [x] 测试：`packages/webmcp-cli/test/browser.e2e.test.ts`（验收 2）
- [x] Task 4: 更新用户文档、Skill、Spec 索引与相关 Spec
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/`

## 依赖顺序

1 → 2 → 3 → 4

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
pnpm -F @opentiny/webmcp-cli build && pnpm test:browser
```
