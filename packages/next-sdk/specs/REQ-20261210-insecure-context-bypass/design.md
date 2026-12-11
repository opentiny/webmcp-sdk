# Design：非安全上下文无条件注入 WebMCP polyfill（影子化 isSecureContext）

## 方案概述

`@mcp-b/webmcp-polyfill@5.1.0` 仅在 `initializeWebMCPPolyfill()` 入口检查一次 `globalThis.isSecureContext === false`（dist/index.js:971），运行期不再检查。因此复用本文件内 `withOriginAgentClusterBypass` 的「调用窗口内影子化 + finally 恢复」模式，**无条件（不加选项）**应用：

1. `globalThis.isSecureContext === false` 时，用 `Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, enumerable: true, get: () => true })` 影子化。
2. 在影子化窗口内执行原有初始化序列（`forcePolyfill` 分支逻辑不变，含 `neutralizeNative*` → `initializeWebMCPPolyfill()` → `attachPolyfillOntoDocument()` / wrap）。
3. `finally` 恢复原描述符（无原描述符则删除实例属性，露出 `Window.prototype` 原生 getter）。
4. 窗口结束后若原本是非安全上下文且 `document.modelContext` 已是 polyfill，`console.warn` 一次，提示明文风险。

影子化失败（defineProperty 抛错）时降级为直接执行初始化（此时 polyfill 会因检查自行 return，等价旧行为），不抛异常；页面无 `modelContext` 时工具注册被跳过，也不发出风险 warn。`isSecureContext !== false`（含 jsdom/SSR 下 undefined）时不做任何影子化，走原路径。

## 涉及模块 / 文件

| 路径 | 职责 |
| --- | --- |
| `packages/next-sdk/page-tools/initialize-builtin-WebMCP.ts` | 新增 `withSecureContextBypass`，包裹初始化序列 |
| `packages/next-sdk/test/page-tools/initialize-builtin-WebMCP.test.ts` | 非安全上下文场景测试 |
| `packages/next-sdk/specs/REQ-20260904-force-webmcp-polyfill/design.md` | 「风险与兼容」中非安全上下文条款回写，指向本 Spec |
| `packages/next-sdk/specs/README.md` | 索引新增本 Spec |
| `docs/webmcp-sdk/global-tools.md` | 默认行为说明与风险警告 |

## 核心数据结构 / 类型定义

**公开 API 不变**（不新增选项字段）：

```typescript
interface InitializeBuiltinWebMCPOptions {
  /** @default true */
  forcePolyfill?: boolean
}

/** 与 withOriginAgentClusterBypass 同构；内部函数，不导出 */
function withSecureContextBypass<T>(fn: () => T): T
```

## 依赖变更

- 无。不 patch / fork 上游；`@mcp-b/webmcp-polyfill` 维持 catalog `^5.1.0`。

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
| --- | --- | --- |
| `isSecureContext === false` 时的默认初始化 | 修改 | 由「polyfill 入口自行 return、不注入」改为「临时影子化后注入」，成功后 `console.warn` 风险提示 |
| `InitializeBuiltinWebMCPOptions` | 不变 | 不新增字段；`forcePolyfill` 语义不变 |
| `registerPageAgentTool` / webmcp-cli 注入 | 不变（自动受益） | 内部无参初始化即获得非安全上下文注入能力 |
| 安全上下文行为 | 不变 | 不触发影子化 |

## 数据流 / 时序

```mermaid
flowchart TD
  A[initializeBuiltinWebMCP] --> B{isSecureContext === false?}
  B -->|否| E[原有初始化序列]
  B -->|是| C[影子化 isSecureContext → true]
  C --> E
  E --> F[finally 恢复原描述符]
  F --> G{原为非安全上下文且已装上 polyfill?}
  G -->|是| H[console.warn 明文风险]
  G -->|否| I[结束]
```

## 风险与兼容

- **默认行为变更（用户明确决策）**：非安全上下文从「不注入」改为「注入」。HTTP 下工具调用流量可被中间人窃听 / 篡改；用户已明确接受该权衡（避免选项导致调用点处处传 `true`），运行时 warn 与文档双重提示。
- **同步窗口内其它脚本读到假值**：窗口仅覆盖同步初始化序列，极短；`finally` 必恢复。
- **上游新增检查点**：若未来版本在运行期复查 `isSecureContext`，本绕过静默失效；由「非安全上下文 registerTool/getTools」测试兜底。
- **幂等与既有路径**：安全上下文行为零变化；`forcePolyfill` 语义不变。

## 备选方案（未采用）

- **显式选项 `allowInsecureContext`（默认 false）**：语义最保守，但 `registerPageAgentTool` 等内部无参调用点多，处处传 `true` 成本高；**用户明确否决**。
- **`pnpm patch` 删除 971 行检查**：每次升级需重新对补丁；作为上游多处检查点堵死时的退路。
- **fork / vendor 上游源码**：维护成本最高，与 REQ-20260904「跟上游 5.x 对齐」策略冲突。
- **浏览器 flag / 企业策略把站点标为可信**：零代码但需控制每台客户端，终端不可控场景不现实；受控内网可另行采用。
- **上游 PR 放宽入口检查**：长期最干净，合入周期不可控；可后续跟进，合入后移除本地 bypass。