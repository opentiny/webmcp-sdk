# Design：page-agent-tool 工具说明分层与宿主覆盖

## 方案概述

默认说明拆成两个 Markdown 文件：`page-agent-prompt.md` 只保留工具契约，`page-agent-agent-rules.md` 存放自主 Agent 规则。新模块 `tool-description.ts` 导出两段文本，并根据注册选项计算最终说明：

1. `promptMode` 决定默认说明：`'full'`（默认）为工具契约 + 自主 Agent 规则，`'toolOnly'` 只有工具契约。
2. 仅 `description === undefined` 时回退默认说明；`description` 为字符串时整段替换默认说明；为函数时以默认说明与两段文本为参数，返回值作为说明。
3. 校验顺序：先校验 `options` 不能为 `null`/`undefined` 且须为对象（含可调用对象）或默认空对象，再执行回调（若为函数，宿主异常原样透传），随后校验结果必须为 `string`（`null` 与其他非字符串均抛出带 `[next-sdk]` 前缀的 `TypeError`），最后校验 `.trim()` 非空（为空或纯空白抛出带 `[next-sdk]` 前缀的 `TypeError`）。
4. `enableExecuteJavascript` 为 `false` 时，在结果末尾追加禁用提示。

说明只在注册时计算，且是注册的第一步：上述任一异常或校验失败时直接抛出，此时尚未改动全局配置、也未注销已注册的工具。改说明要重新调用 `registerPageAgentTool`（页面中多次正常注册成功时，后一次注册的说明生效），这会同时重置页面快照缓存与 `#N` 分配器；宿主应在会话开始前确定说明。运行期 `setPageAgentToolConfig` 类型未定义说明选项且运行时不读取它们，运行期切换 `enableExecuteJavascript` 只影响执行、不会更新已注册的说明。

## 涉及模块 / 文件

- `page-tools/page-agent-prompt.md`：只保留工具契约，修正错误条款
- `page-tools/page-agent-agent-rules.md`（新增）：自主 Agent 规则
- `page-tools/tool-description.ts`（新增）：两段文本导出与 `resolvePageAgentToolDescription`
- `page-tools/tool-config.ts`：`PageAgentToolOptions` 增加说明选项
- `page-tools/page-agent-tool.ts`：注册时调用 `resolvePageAgentToolDescription`
- `page-tools/schema.ts`：`action` 描述去掉「每次操作前必须先调用 browserState」
- `index.ts`：导出新符号
- `test/page-tools/page-agent-tool-description.test.ts`（新增）

## 核心数据结构 / 类型定义

```typescript
export type PageAgentPromptMode = 'full' | 'toolOnly'

export interface PageAgentToolDescriptionContext {
  /** 按 promptMode 得到的默认说明（不含禁用 executeJavascript 的提示） */
  defaultDescription: string
  /** 工具契约 */
  toolGuide: string
  /** 自主 Agent 规则 */
  agentRules: string
}

export type PageAgentToolDescription = string | ((context: PageAgentToolDescriptionContext) => string)

export interface PageAgentToolDescriptionOptions {
  promptMode?: PageAgentPromptMode
  description?: PageAgentToolDescription
}

/** registerPageAgentTool 的入参：运行期配置补丁 + 只在注册时生效的说明选项 */
export type PageAgentToolOptions = PageAgentToolConfigPatch & PageAgentToolDescriptionOptions

export const PAGE_AGENT_TOOL_GUIDE: string
export const PAGE_AGENT_AGENT_RULES: string
export function resolvePageAgentToolDescription(
  options: PageAgentToolDescriptionOptions,
  enableExecuteJavascript: boolean | undefined
): string
```

## 依赖变更

- 无

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
|---|---|---|
| `PageAgentToolOptions.promptMode` | 新增 | `'full'`（默认） / `'toolOnly'` |
| `PageAgentToolOptions.description` | 新增 | 字符串整段替换；函数基于默认说明改写 |
| `PAGE_AGENT_TOOL_GUIDE`、`PAGE_AGENT_AGENT_RULES` | 新增导出 | 两段默认文本 |
| `resolvePageAgentToolDescription` | 新增导出 | 计算最终说明，供宿主预览或测试 |
| 默认说明文本 | 修改 | 修正错误条款；`<browser_rules>` 中的策略条目移入自主 Agent 规则；`<intro>` 移入自主 Agent 规则；删除 `<input>` |
| `inputSchema` 中 `action` 的描述 | 修改 | 改为「当前上下文没有有效 `#N` 时先调用 browserState 或 searchTree」 |
| `setPageAgentToolConfig` | 不变 | 类型未定义说明选项且运行时不读取它们；`resolvePatch` 只读取配置字段 |

## 默认文本的归属

| 原段落 / 条目 | 新归属 |
|---|---|
| `## 角色`（改写，去掉「必须先调用 browserState」，限定需要 `#N` 的操作动作成功后返回页面状态） | 工具契约 |
| `<intro>` | 自主 Agent 规则 |
| `<input>` | 删除（工具调用中不存在这些结构） |
| `<browser_state>`（删去「可交互元素总数」）、`<responseMode>`、`<browser_state_diff>` | 工具契约 |
| `<browser_rules>`：`#N`、`REF_NOT_PRESENTED`、`SESSION_RESET`、操作后页面变化、滚动与 `numPages`、填写被打断、回车 / 搜索按钮、tooltip 与 hover、禁止插入 DOM、`value="[已脱敏]"` 的解读（见 [`REQ-20261126-sensitive-value-redaction`](../REQ-20261126-sensitive-value-redaction/)）、`[校验提示]`、无变化时先查错误 | 工具契约 |
| `<browser_rules>`：验证码、缺少元素时导航回退、重复不超过 3 次、按用户请求应用过滤器、用户请求是最终目标、登录、两类任务 | 自主 Agent 规则 |
| `<capability>`、`<task_completion_rules>` | 自主 Agent 规则 |

自主 Agent 规则中的 `<user_request>` 改为「用户请求」。

## 风险与兼容

- 默认文本内容变化会影响不传新选项的宿主：删去的是错误或矛盾的条款，策略条目只移动位置、不删除。
- 页面中多份 SDK 副本或页面自身晚于宿主调用 `registerPageAgentTool` 时，后一次正常注册成功者的说明生效（与配置的既有行为一致），宿主传入的 `promptMode` 会被覆盖。
- `promptMode: 'toolOnly'` 去掉了重复上限、失败与结束条件；宿主需要在自己的系统提示或步数预算中提供对应约束。

## 备选方案

- 导出更细的段落（role、browserState、diff、规则等）供宿主拼装：段落名会成为对外契约，限制上游调整默认文本，未采用。
- 只提供字符串整段覆盖：宿主要复制并维护整段约 6k 字符的工具契约，上游更新 Diff 语义时宿主不能自动跟进，未采用。
- 默认改为只含工具契约：直接集成、没有自己系统提示的宿主会失去自主 Agent 规则，属于破坏性变更，未采用。
