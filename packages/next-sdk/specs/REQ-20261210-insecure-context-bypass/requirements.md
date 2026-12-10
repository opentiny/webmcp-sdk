# Spec：非安全上下文无条件注入 WebMCP polyfill（影子化 isSecureContext）

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：（无；用户会话内提出）

## 背景

WebMCP 规范将 `modelContext` 标为 `[SecureContext]`。上游 `@mcp-b/webmcp-polyfill@5.1.0` 在 `initializeWebMCPPolyfill()` 入口检查 `globalThis.isSecureContext === false` 即直接 return（`dist/index.js` 第 971 行），导致纯 HTTP（非 localhost）站点无法注入 JS polyfill。

用户的应用场景需要在 `isSecureContext === false` 的站点（如内网 HTTP 控制台）使用 next-sdk 的 page-agent / remoter 链路，且**明确要求不加显式选项**——`registerPageAgentTool` 等内部无参调用点很多，加选项意味着处处传 `true`，故默认行为直接改为允许注入。

经确认，5.1.0 的整个 dist 中**只有初始化这一处** `isSecureContext` 检查，`registerTool` / `getTools` / `executeTool` 运行期不再检查，也不依赖 secure-context-only API——只要在初始化调用窗口内绕过该检查，polyfill 即可完整工作。

本包已有同构先例：`withOriginAgentClusterBypass()` 在调用窗口内临时影子化 `globalThis.originAgentCluster`，绕过 polyfill 的另一处安全检查后恢复原描述符。本 Spec 复用该模式处理 `isSecureContext`。

## 领域术语表

- **安全上下文（secure context）**：`window.isSecureContext === true` 的环境（HTTPS、localhost 等）。
- **影子化（shadowing）**：用 `Object.defineProperty` 在 `globalThis` 实例上临时覆盖原型 getter，调用结束后恢复原描述符。
- **bypass**：仅在初始化同步调用窗口内绕过 polyfill 的入口检查，不改变页面真实安全语义。

## 目标用户 / 场景

- 在纯 HTTP 内网站点部署 next-sdk（page-agent / remoter）且无法改造为 HTTPS 的集成方。
- 所有既有调用方（无参 `initializeBuiltinWebMCP()` / `registerPageAgentTool()` / webmcp-cli 注入）零改动自动生效。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/initialize-builtin-WebMCP.ts`（`withOriginAgentClusterBypass` 先例）
- `node_modules/@mcp-b/webmcp-polyfill/dist/index.js` 第 971 行（5.1.0 唯一 `isSecureContext` 检查点）
- 既有 Spec [`REQ-20260904-force-webmcp-polyfill`](../REQ-20260904-force-webmcp-polyfill/)（其 design.md 中「非安全上下文直接 return」的描述需随本次改动同步）
- `docs/webmcp-sdk/global-tools.md`

## 范围

### In Scope

- `initializeBuiltinWebMCP` **默认行为变更**：`globalThis.isSecureContext === false` 时，在初始化调用窗口内临时影子化 `isSecureContext` 为 `true`，`finally` 恢复原描述符，使 polyfill 完成安装。
- **不新增任何选项 / API 字段**；`forcePolyfill: true / false` 两条路径均生效。
- 非安全上下文下成功注入后 `console.warn` 一次，提示 HTTP 明文风险。
- 测试（`test/page-tools/`）与文档同步（本 Spec、`REQ-20260904` design、`specs/README.md`、`docs/webmcp-sdk/global-tools.md`）。

### Out of Scope

- 修改 / patch / fork 上游 `@mcp-b/webmcp-polyfill`。
- 新增 `allowInsecureContext` 等选项（用户明确否决：避免调用点处处传 `true`）。
- 让 `crypto.subtle` 等其它 secure-context-only API 在 HTTP 下可用。
- 上游 PR（入口检查放宽）：可后续跟进，不阻塞本 Spec。

## 用户故事与验收标准

1. 作为 HTTP 内网站点的开发者，我希望零配置即可注入 polyfill，以便 page-agent / remoter 在非安全上下文可用。
   - 验收：前置 `isSecureContext === false`；无参 `initializeBuiltinWebMCP()` 后 `document.modelContext` 带 `__isWebMCPPolyfill === true`，`registerTool` / `getTools` 可用（含 `forcePolyfill: false` 路径）。
2. 作为页面其它脚本，我希望 `isSecureContext` 只在初始化窗口内被临时覆盖，以便不改变页面真实安全语义。
   - 验收：初始化返回后 `isSecureContext` 恢复为 `false`，原属性描述符还原。
3. 作为安全上下文（HTTPS / localhost）的既有调用方，我希望行为零变化。
   - 验收：`isSecureContext !== false` 时不做影子化，既有测试全部通过。

## 非功能要求

- 影子化失败（属性不可配置等）时 catch 降级为直接调用（等价旧行为，polyfill 自行 return），不抛异常。
- 恢复必须在 `finally` 中执行，初始化抛错也不遗留假值。
- 非安全上下文成功注入后输出一次 `console.warn`，明示 HTTP 明文传输风险（工具流量可被窃听 / 篡改）。
- 幂等：已是 polyfill 时再次调用不拆掉现有 JS context（沿用既有行为）。
- 若上游未来在运行期新增 `isSecureContext` 检查导致本绕过失效，由「非安全上下文注册工具」测试兜底报警。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/global-tools.md` 已更新默认行为说明
- [x] `REQ-20260904-force-webmcp-polyfill/design.md` 与 `specs/README.md` 已同步（另同步 `skills/page-agent/SKILL.md`）
- [x] `pnpm -F @opentiny/next-sdk test` 通过