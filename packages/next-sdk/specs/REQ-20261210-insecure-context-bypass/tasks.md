# Tasks：非安全上下文无条件注入 WebMCP polyfill（影子化 isSecureContext）

每个任务应可独立验收；涉及行为变更的任务 **必须** 含测试子项。

## 任务列表

- [x] Task 1: `initialize-builtin-WebMCP.ts` 新增 `withSecureContextBypass` 并无条件包裹初始化序列（不新增选项）
  - 输入（依赖）：本 Spec design.md；既有 `withOriginAgentClusterBypass` 模式
  - 产物（输出）：`packages/next-sdk/page-tools/initialize-builtin-WebMCP.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/initialize-builtin-WebMCP.test.ts` 新增用例：
    - 前置 `isSecureContext === false` + 无参调用（默认 `forcePolyfill`）→ polyfill 注入、`registerTool`/`getTools` 可用、调用后 `isSecureContext` 恢复 `false`
    - 前置 `isSecureContext === false` + `{ forcePolyfill: false }` → polyfill 注入
    - 非安全上下文注入成功后输出一次风险 `console.warn`
- [x] Task 2: 文档一致性同步
  - 产物（输出）：
    - `packages/next-sdk/specs/REQ-20260904-force-webmcp-polyfill/design.md`「风险与兼容」非安全上下文条款回写
    - `packages/next-sdk/specs/README.md` 索引
    - `docs/webmcp-sdk/global-tools.md` 默认行为说明与风险警告
    - `packages/next-sdk/skills/page-agent/SKILL.md` 同一行为描述同步
- [x] Task 3: 回归验证
  - 命令：`pnpm -F @opentiny/next-sdk test`
  - 期望：全部通过（含既有用例零回归）

## 依赖顺序

1 → 2 → 3

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```