# Tasks：发给模型的地址标出省略的部分

## 任务列表

- [x] Task 1: `displayUrl` 对非 http(s) 地址只输出协议，路径参数替换为 `;…`；无法解析时输出 `[无效地址]`
  - 产物：`packages/next-sdk/page-tools/utils/url.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/a11y/iframe.test.ts`（验收 2）、`packages/next-sdk/test/page-tools/action-settle.test.ts`（验收 2）
- [x] Task 2: `displayUrl` 以 `?…`、`#…`、`…@` 标出删去的部分（同源地址带用户信息时也输出 `…@` 与主机），截断后保留标记
  - 产物：`packages/next-sdk/page-tools/utils/url.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`、`packages/next-sdk/test/page-tools/a11y/iframe.test.ts`（验收 1）
- [x] Task 3: 工具说明增加地址用途的规则；更新用户文档、Skill、Spec 索引，以及 `REQ-20261126-action-request-settle`、`REQ-20261210-same-origin-iframe`、`REQ-20261214-action-feedback` 中的地址格式描述
  - 产物：`packages/next-sdk/page-tools/page-agent-prompt.md`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`、三份既有 Spec

## 依赖顺序

1 → 2 → 3

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
