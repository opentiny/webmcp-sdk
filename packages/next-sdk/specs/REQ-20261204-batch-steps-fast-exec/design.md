# Design：PageAgentTool 顺序批处理（batch）与高速执行通道（fast mode）

> 状态说明：本设计文档对应 [`requirements.md`](./requirements.md)（已交付，四轮独立严格审查与运行复验通过）。文中涉及的既有模块符号均已按当前仓库最新源码核对，接口与文件的新增 / 修改类别见下表。

## 方案概述

本方案在 `packages/next-sdk/page-tools/` 内以**分层解耦**的方式落地 P1（顺序批处理）与 P2（高速执行通道）：

1. **执行层解耦（P2）**：
   - 将基础交互 handler（`click` / `fill` / `select` / `hover` / `scroll`）拆分为**纯动作原语（`performClick` / `performFill` / `performSelect` / `performHover` / `performScroll`）**与**工具外层封装（`settle` + `buildBrowserStateResponse`）**。
   - 新增 `utils/fast-actions.ts`，在 `executionMode === 'fast'`（显式开启）下直接派发标准无延时 DOM 与框架兼容事件序列（完整保留指针进入事件、中心点子节点命中、Shadow DOM 穿透与原生 setter 写值），同时通过非阻塞方式更新 `SimulatorMask` 指针位置与元素边框；`executionMode === 'simulated'` 时仍委托 `@page-agent/page-controller` 保持向后兼容。
2. **批处理编排层（P1）**：
   - 新增 `handlers/batch.ts`，编排白名单子动作（`click` / `fill` / `select` / `scroll` / `hover`）的顺序执行、公共入口统一零副作用校验、逐步骤实时目标解析与无副作用单节点 `expect` 语义校验、分级 `settlePolicy`（消费剩余 `deadline` 预算）、基于 **DOM 节点身份 + 可见态** 的中断检测、**批末 `settle` 后复核**，以及批末单次 `buildBrowserStateResponse()` 发布（绝不在批内调用 `stateCache.update()`）。
   - 定义清晰的状态到 MCP 外壳（`isError` / `error` / `errorCode`）与事件桥 `success` 映射协议，确保部分成功/超时/取消均同时给出正确错误信号与完整现场回执。
3. **页面共享并发协调与请求追踪底座加固**：
   - 引入挂在 `window.__pageAgentExecutionCoordinator` 上的**页面共享执行协调器**：同一页面所有注册实例（含重注册与多份 SDK 副本）共用同一串行互斥队列（覆盖写动作、`batch`、`browserState`、`searchTree` 与独立 `executeJavascript`）、全局递增注册代次与防撞 `sessionId` 生成器；重注册立即使旧实例在途/排队调用失效。
   - 重构 `utils/network.ts` 的 `beginAction()` 为按动作实例独立管理的追踪句柄，支持传入剩余 `deadline`、自定义静默窗、保活与显式 `dispose()`，解除 10 秒 `ABANDONED_ACTION_MS` 误伤长批次的风险，并增加对页面可见加载指示（`[aria-busy="true"]` / `[role="progressbar"]`）的等待感知。
4. **跨包边界适配**：
   - `page-agent-tool-event.ts` 依据明确的外壳映射完整透传 `batch` 部分结果、快照与新增错误码；
   - `packages/webmcp-cli/src/adapters/cdp-adapter.ts` 识别 `batch` 中途导航销毁上下文并明确标注后续步骤未确认；
   - `packages/next-wxt` 的 `public/vendor/runtime.js` 纳入构建同步任务，保证扩展注入产物与 SDK 源码一致。

## 涉及模块 / 文件

| 路径 | 变更类型 | 职责 |
|---|---|---|
| `packages/next-sdk/page-tools/schema.ts` | 修改 | 新增可序列化判别联合 `batchStepSchema`、`action: 'batch'`、批量参数及统一运行时校验 `validateBatchInputStructure` |
| `packages/next-sdk/page-tools/tool-config.ts` | 修改 | `PageAgentToolConfig` / `Patch` / `DEFAULT_PAGE_AGENT_TOOL_CONFIG` / `getPageAgentToolConfig` / `resolvePatch` / `resolveFunctionPatch` 新增并校验 `executionMode`（默认 `'simulated'`）与 `maxStepsPerBatch`（默认 `20`，硬上限 `50`） |
| `packages/next-sdk/page-tools/context.ts` | 修改 | 新增错误码（`INVALID_BATCH_INPUT`、`STALE_BATCH_CONTEXT`、`STEP_EXPECTATION_MISMATCH`、`BATCH_INTERRUPTED`、`BATCH_TIMEOUT`）、`sessionId`、`BatchExecutionSummary` 与 `createBatchOutcomeResult` 外壳映射辅助 |
| `packages/next-sdk/page-tools/utils/fast-actions.ts` | 新增 | `fastClickElement`、`fastFillElement`、`fastSelectOptionElement` 无延时高兼容 DOM 执行原语 |
| `packages/next-sdk/page-tools/utils/execution-coordinator.ts` | 新增 | 挂在 `window.__pageAgentExecutionCoordinator` 的页面共享互斥队列、全局注册代次与防撞 `sessionId` 分配器 |
| `packages/next-sdk/page-tools/utils/network.ts` | 修改 | 重构 `beginAction()` 为独立作用域句柄，支持 `maxWaitMs`/`settleTime`/`domTimeout`/`abandonMs`/取消信号与可见加载指示感知 |
| `packages/next-sdk/page-tools/utils/dom.ts` | 修改 | 新增 `detectPageDialogElements()` / `detectValidationErrorElements()`（返回节点身份 + 可见对象，供现有文本函数与 `batch` 节点差集共用），及支持取消信号的 `waitForDomSettled` |
| `packages/next-sdk/page-tools/a11y/vnode.ts` | 修改 | 抽取无 ref 分配副作用的单节点语义解析辅助 `inspectElementA11ySemantics()`，与 `buildVNode` 共用角色、规则名与脱敏安全名称计算 |
| `packages/next-sdk/page-tools/handlers/{click,fill,select,scroll,hover}.ts` | 修改 | 抽离纯动作原语 `perform*`（按 `executionMode` 分发），单步 handler 复用原语 + `settle` + `buildBrowserStateResponse` |
| `packages/next-sdk/page-tools/handlers/batch.ts` | 新增 | `handleBatch` 顺序批处理编排、逐检查点复核、节点级中断检测、剩余预算透传、脱敏回执与批末单次快照发布 |
| `packages/next-sdk/page-tools/page-agent-tool.ts` | 修改 | 接入页面共享协调器（含 `executeJavascript` 纳入互斥、重注册使旧实例失效）、公共入口统一运行时校验、`case 'batch'` 分发、`sessionId` 附加 |
| `packages/next-sdk/page-tools/page-agent-tool-event.ts` | 修改 | 复用公共入口校验与外壳协议，完整透传 `batch` 部分结果、快照与新增错误码 |
| `packages/next-sdk/index.ts` | 修改 | 导出 `PageAgentExecutionMode`、新增错误码常量及 `Batch*` 公开类型（`runtime.ts` 与 `page-tools/constants.ts` 无需新增顶层符号，沿用既有导出） |
| `packages/next-sdk/page-tools/page-agent-prompt.md` | 修改 | 补充 `batch` 使用契约、按依赖分段原则、禁止盲猜 `#N` 与高危提交按钮独立调用约束 |
| `packages/webmcp-cli/src/adapters/cdp-adapter.ts` | 修改 | 识别 `action === 'batch'` 中途导航导致的上下文销毁，返回导航中断态而非笼统“执行完成” |
| `docs/webmcp-sdk/page-agent-tool.md` & `packages/next-sdk/skills/page-agent/SKILL.md` | 修改 | 同步公开配置、`batch` 协议、`executionMode` 与等待契约文档 |

## 核心数据结构 / 类型定义

### 1. 运行期配置扩展（`tool-config.ts`）

```typescript
/** DOM 动作执行模式：fast（无光标飞行硬等待） / simulated（默认，沿用 page-controller 拟人延时） */
export type PageAgentExecutionMode = 'fast' | 'simulated'

export const DEFAULT_MAX_STEPS_PER_BATCH = 20
export const HARD_MAX_STEPS_PER_BATCH = 50

export interface PageAgentToolConfig {
  enableHighlight: boolean
  removeMaskAfterToolCall?: boolean
  enableExecuteJavascript?: boolean
  cursorMode: PageAgentCursorMode
  /** DOM 交互执行通道，默认 'simulated' */
  executionMode: PageAgentExecutionMode
  /** 单次 batch 允许的最大步骤数，默认 20，硬上限 50 */
  maxStepsPerBatch: number
  a11yConfig: ResolvedA11yConfig
}
```

配置读写规范化要求（必须全部显式覆盖）：
- `DEFAULT_PAGE_AGENT_TOOL_CONFIG`：显式包含 `executionMode: 'simulated'`、`maxStepsPerBatch: 20`；
- `getPageAgentToolConfig()`：未初始化分支显式返回上述默认值；
- `resolvePatch()` 与 `resolveFunctionPatch()`：显式按 `patch.executionMode ?? base.executionMode`、`patch.maxStepsPerBatch ?? base.maxStepsPerBatch` 合并（保证函数式 patch 只改其他字段时不丢失 `executionMode` / `maxStepsPerBatch`）；
- 非法值防御：`executionMode` 非 `'fast' | 'simulated'` 时抛出带 `[next-sdk]` 前缀的 `TypeError`；`maxStepsPerBatch` 非 `[1, 50]` 区间正整数时抛出带 `[next-sdk]` 前缀的 `RangeError`。

包入口导出边界：
- `packages/next-sdk/index.ts`：新增导出 `PageAgentExecutionMode`、新增 5 个错误码常量及 `BatchExecutionSummary` / `BatchStepReport` / `BatchStep` / `BatchStepAction` / `BatchSettlePolicy` / `BatchStatus` / `BatchStepExpectation` 类型；
- `packages/next-sdk/runtime.ts`：保持现有 IIFE 挂载集合不变（通过既有 `registerPageAgentTool` / `getPageAgentToolConfig` / `setPageAgentToolConfig` 配置 `executionMode` 与 `maxStepsPerBatch`）；
- `packages/next-sdk/page-tools/constants.ts`：沿用 `export type { PageAgentToolOptions } from './tool-config'`，无需新增符号。

### 2. Batch 入参协议与双入口统一校验（`schema.ts`）

步骤 Schema 固定采用可由 `zodToJsonSchema` 完整序列化的 `z.discriminatedUnion('action', [...])`（不依赖不可序列化的 `superRefine`）：

```typescript
const stepExpectSchema = z.object({
  role: z.string().regex(/\S/).optional(),
  name: z.string().regex(/\S/).optional()
}).strict()

const stepCommonFields = {
  id: z.string().min(1).optional(),
  expect: stepExpectSchema.optional(),
  settle: z.enum(['after', 'none', 'ready'] as const).optional()
}

export const batchStepSchema = z.discriminatedUnion('action', [
  z.object({ ...stepCommonFields, action: z.literal('click'), index: z.number().int().min(0) }),
  z.object({ ...stepCommonFields, action: z.literal('fill'), index: z.number().int().min(0), text: z.string() }),
  z.object({ ...stepCommonFields, action: z.literal('select'), index: z.number().int().min(0), text: z.string() }),
  z.object({ ...stepCommonFields, action: z.literal('hover'), index: z.number().int().min(0) }),
  z.object({
    ...stepCommonFields,
    action: z.literal('scroll'),
    index: z.number().int().min(0).optional(),
    down: z.boolean().optional(),
    right: z.boolean().optional(),
    numPages: z.number().optional(),
    pixels: z.number().int().min(0).optional(),
    percent: z.number().min(0).max(100).optional()
  })
])
```

顶层 `inputSchema` 保持扁平对象，新增 `action: 'batch'` 及以下可选字段：
- `batchId?: string`
- `sessionId?: string`
- `expectedRev?: number`（非负整数）
- `settlePolicy?: 'smart' | 'endOnly' | 'each'`（默认 `'smart'`）
- `timeoutMs?: number`（整数，`[500, 25_000]`，默认 `20_000`）
- `stopOnValidationError?: boolean`（默认 `true`）
- `steps?: BatchStep[]`（元素为 `batchStepSchema`）

**双入口统一运行时校验（消除 `registerTool.execute` 与 `PAGE_AGENT_TOOL_CALL_EVENT` 偏差）**：
- 校验拆分为两个阶段，均在公共执行入口 `executePageAgentTool()` 中统一触发（无论来自 `document.modelContext.executeTool` 还是 `PAGE_AGENT_TOOL_CALL_EVENT` 均走同一路径）：
  1. **入队前（锁外）无状态结构校验 `validateBatchInputStructure(raw)`**：
     - 用 `inputSchema.safeParse(raw)` 校验结构与字段类型。提供 `expect` 时只能包含 `role`、`name`，至少提供一项，每项必须含非空白字符。带 `expect` 的 `scroll` 必须指定 `index`。
     - 当 `action === 'batch'` 时，校验 `Array.isArray(steps) && steps.length > 0`、`steps.length <= HARD_MAX_STEPS_PER_BATCH`、`timeoutMs` 合法范围，以及 `scroll` 子步必须提供 `down` / `right` / `percent` 之一；
     - 不通过则直接零副作用返回 `INVALID_BATCH_INPUT`（不入队、不碰 DOM、不推进 `rev`）。
  2. **获锁后（锁内、任何 DOM 副作用前）有状态上下文与动态限额核验**：
     - 核验 `isStale()`（代次与注册代次是否已失效 → 返回 `SESSION_RESET`）；
     - 核验 `steps.length <= Math.min(getPageAgentToolConfig().maxStepsPerBatch, HARD_MAX_STEPS_PER_BATCH)`（防止排队期间配置变更 → 返回 `INVALID_BATCH_INPUT`）；
     - 核验 `sessionId` 与 `expectedRev`（与锁内当前最新 `sessionId` 和 `stateCache.getCurrentRev()` 比对，防止两个携带相同 `expectedRev` 的并发批次后者越过校验执行过期操作 → 不匹配则零副作用返回 `STALE_BATCH_CONTEXT`）；
     - 核验剩余 `deadline`（前述校验通过后若排队阶段已超时 → 零副作用返回 `BATCH_TIMEOUT`）。

### 3. 返回结构、错误码与 MCP 外壳 / 事件桥映射协议（`context.ts`）

```typescript
export const INVALID_BATCH_INPUT_ERROR_CODE = 'INVALID_BATCH_INPUT' as const
export const STALE_BATCH_CONTEXT_ERROR_CODE = 'STALE_BATCH_CONTEXT' as const
export const STEP_EXPECTATION_MISMATCH_ERROR_CODE = 'STEP_EXPECTATION_MISMATCH' as const
export const BATCH_INTERRUPTED_ERROR_CODE = 'BATCH_INTERRUPTED' as const
export const BATCH_TIMEOUT_ERROR_CODE = 'BATCH_TIMEOUT' as const

export type PageAgentToolErrorCode =
  | typeof REF_NOT_PRESENTED_ERROR_CODE
  | typeof SESSION_RESET_ERROR_CODE
  | typeof INVALID_BATCH_INPUT_ERROR_CODE
  | typeof STALE_BATCH_CONTEXT_ERROR_CODE
  | typeof STEP_EXPECTATION_MISMATCH_ERROR_CODE
  | typeof BATCH_INTERRUPTED_ERROR_CODE
  | typeof BATCH_TIMEOUT_ERROR_CODE

export type BatchStatus = 'completed' | 'partial' | 'cancelled' | 'timeout'
export type BatchStepStatus = 'succeeded' | 'failed' | 'interrupted' | 'skipped'

export interface BatchStepReport {
  id: string
  action: BatchStepAction
  index?: number
  status: BatchStepStatus
  elapsedMs: number
  errorCode?: string
  /** 仅记录结构化原因，严禁包含任何用户输入 text 原文或敏感控件原值 */
  message?: string
  waitResult?: string
  scrollResult?: string
}

export interface BatchExecutionSummary {
  batchId: string
  status: BatchStatus
  totalSteps: number
  completedCount: number
  elapsedMs: number
  interruptedReason?: 'dialog_opened' | 'validation_error' | 'url_changed' | 'navigation_pending' | 'session_reset' | 'timeout' | 'step_failed'
  failedStep?: BatchStepReport
  steps: BatchStepReport[]
  remainingStepIds: string[]
}

export interface BrowserStateSnapshot {
  kind: SnapshotKind
  url: string
  title: string
  rev: number
  baseRev?: number
  /** 当前页面会话全局唯一不可复用标识 */
  sessionId?: string
  waitResult?: string
  content: string
  dialogs?: DetectedDialog[]
  validationErrors?: string[]
  tooltips?: string[]
  /** 仅 action === 'batch' 时存在 */
  batch?: BatchExecutionSummary
}
```

#### 状态 → MCP 外壳 & 事件桥映射表（强制契约）

现有 `page-agent-tool-event.ts` 通过 `isPageAgentToolErrorResult(result)`（要求同时具有 `isError: true` 且 `typeof error === 'string'`）判断 `detail.data.success`。为防止部分成功/超时被误判为 `success: true`，同时防止失败时丢失现场快照与 `batch` 摘要，强制按下表构造返回对象：

| 场景 | 外层 `isError` | 外层 `errorCode` | 外层 `error` | 事件桥 `detail.data.success` | `content[0].text` 内容 |
|---|---|---|---|---|---|
| 全部步骤成功（`completed`） | 无（不设置） | 无 | 无 | `true` | 完整 `BrowserStateSnapshot` JSON（含 `batch`，`kind` 按 `responseMode` 默认 `'diff'`） |
| 中途步骤失败或页面阻塞（`partial`） | `true` | `REF_NOT_PRESENTED` / `STEP_EXPECTATION_MISMATCH` / `BATCH_INTERRUPTED`（或具体动作失败无码） | 结构化摘要（如 `"批量操作部分完成（1/3）：步骤 s2 目标失效"`） | `false`（`result` 完整附带返回对象） | 完整最新 `BrowserStateSnapshot` JSON（`kind: 'full'`）+ `batch` 摘要 + `error` |
| 开始执行后批次超时（`timeout`） | `true` | `BATCH_TIMEOUT` | 结构化超时摘要（含已完成步数与剩余步数） | `false`（`result` 完整附带返回对象） | 完整最新 `BrowserStateSnapshot` JSON（`kind: 'full'`）+ `batch` 摘要 + `error` |
| 会话重置/轮次结束/重注册取消（`cancelled`） | `true` | `SESSION_RESET` | 会话已重置/轮次已结束摘要 | `false`（`result` 完整附带返回对象） | 轻量 JSON：`{ errorCode, error, url, batch }`（**不**读取/写入新会话 `stateCache`） |
| 前置零副作用校验失败 | `true` | `INVALID_BATCH_INPUT` / `STALE_BATCH_CONTEXT` | 明确校验失败原因 | `false` | 轻量 JSON：`{ errorCode, error, url, rev, sessionId? }`（零 DOM 副作用、不推进 `rev`） |

> 跨宿主透传要求：
> - `page-agent-tool-event.ts` 在 `isPageAgentToolErrorResult` 为 `true` 时已通过 `result` 字段完整透传整个返回对象；
> - `agent/utils/getBuiltinMcpTools.ts` 仅当 `Object.keys(parsed).length === 1` 时解包 `{ content }`；当外层含 `isError`/`error`/`errorCode` 时保留完整序列化文本或按约定解包 `content[0].text` 时不丢弃 `batch` 与 `error`（因为 `content[0].text` 内已完整包含 `error`、`batch` 与快照）；
> - `next-wxt/entrypoints/sidepanel/mcpServer.ts` 原样透传 `ctx.executeTool()` 字符串返回值。

## 关键模块详细设计

### 1. 高速执行原语（`utils/fast-actions.ts`）

- **`fastClickElement(el: HTMLElement)`**：
  1. 若元素不在当前视口内，执行 `el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })`（零平滑滚动等待）。
  2. 计算 `el.getBoundingClientRect()` 中心坐标 `(cx, cy)`，并明确区分**点击落点 `hitTarget`、进入事件路径 `enterPath` 与聚焦目标 `focusTarget`**：
     - **`hitTarget`**：通过穿透 Shadow DOM 的 `deepElementFromPoint(cx, cy)`（跳过 `#page-agent-runtime_simulator-mask` 与 `#webmcpcli-highlight-container`）解析最内层命中节点；仅当其为 `HTMLElement` 且位于 `el` 内部（含 `el` 自身或其 shadow 子树内）时作为 `hitTarget`，否则回退 `el`；派发前对 `hitTarget` 与 `el` 均校验 `isConnected` 与 `!isDisabledControl(...)`（若被禁用则抛错交由上层包装为 `actionError`）。
     - **`enterPath`**：沿 `composedParent()` 收集从组合树最外层祖先（含每层开放 ShadowRoot 的宿主）到 `hitTarget`（内层）的完整节点序列（如 `[html, body, host, button, span]`），确保不冒泡的进入事件能够依次触达父控件与落点子节点。
     - **`focusTarget`**：从 `hitTarget` 沿 `composedParent()` 向上查找至 `el`（含 `el` 自身）第一个可聚焦的 `HTMLElement`（原生可聚焦控件如 `button`/`a[href]`/`input`/`select`/`textarea`、`tabIndex >= 0` 或满足 `isTabbable` 的元素），避免命中不可聚焦的内部 `<span>` 时跳过父 `<button>` 聚焦。
  3. 非阻塞派发 `PageAgent::MovePointerTo` 与 `PageAgent::ClickPointer`（仅更新视觉光标目标/触发波纹，**不等待**光标缓动到达）。
  4. 按完整指针+鼠标交互顺序同步派发事件（`view: window`、`clientX: cx`、`clientY: cy`，除不冒泡 enter 外 `composed: true`）：
     - 向 `hitTarget` 派发冒泡的 `PointerEvent('pointerover', { bubbles: true, cancelable: true, composed: true })`；
     - 沿 `enterPath` 从外到内逐个派发不冒泡的 `PointerEvent('pointerenter', { bubbles: false, cancelable: false, composed: false })`；
     - 向 `hitTarget` 派发冒泡的 `MouseEvent('mouseover', { bubbles: true, cancelable: true, composed: true })`；
     - 沿 `enterPath` 从外到内逐个派发不冒泡的 `MouseEvent('mouseenter', { bubbles: false, cancelable: false, composed: false })`；
     - 向 `hitTarget` 派发 `PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1 })` 与 `MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1 })`；
     - 若存在 `focusTarget`（且未在 `mousedown` 中被移除或禁用），调用 `focusTarget.focus({ preventScroll: true })`；
     - 向 `hitTarget` 派发 `PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 0 })` 与 `MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 0 })`；
     - 调用原生 `hitTarget.click()`（保留 `<label>` 转发、复选框切换、`<a href>` 等浏览器默认行为，并由浏览器沿 DOM/shadow 树向上冒泡至 `el`，同时避免重复派发两次 `click`）。
- **`fastFillElement(targetEl: HTMLElement, text: string)`**：
  1. 若目标为 `HTMLInputElement` 且 `readOnly`，沿用现有赋值 + `dispatchComposedEvents(targetEl, 'input', 'change', 'blur')`。
  2. 若目标为可编辑 `HTMLInputElement` / `HTMLTextAreaElement`：
     - `scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })` + 非阻塞光标坐标更新；
     - `targetEl.focus({ preventScroll: true })`；
     - 通过 `Object.getOwnPropertyDescriptor(proto, 'value')?.set` 写入新值（兼容 React `_valueTracker` / Angular `ngModel` / Vue `v-model`）；
     - 派发 `InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text })`（环境不支持 `InputEvent` 构造时降级 `new Event('input', { bubbles: true, composed: true })`）；
     - 派发 `new Event('change', { bubbles: true, composed: true })`；
     - 调用 `targetEl.blur()`（确保 `input → change → blur` 各触发一次且 `document.activeElement !== targetEl`）。
  3. 若目标为 `contenteditable` 编辑宿主：
     - `focus({ preventScroll: true })` → 选中全部内容并用 `document.execCommand('insertText', false, text)`（不可用时回退替换 `textContent`），随后确保触发 `composed: true` 的 `input` / `change` 并 `blur()`。
- **`fastSelectOptionElement(selectEl: HTMLSelectElement, option: HTMLOptionElement)`**：
  1. 单步和批处理由 `performSelect` 统一按折叠空白的文字、value、不区分大小写的文字依次匹配，处理歧义、禁用和敏感信息后再分发。
  2. 设置 `option.selected = true`，保留多选框其余选项，派发 `composed: true` 的 `input`、`change` 并 `blur()`。


### 2. 无副作用单节点语义校验（`a11y/vnode.ts`）

为解决 `buildVNode` 带递归建树与 ref 分配副作用的问题，从 `a11y/vnode.ts` 抽取无副作用辅助函数：

```typescript
export interface ElementA11ySemantics {
  role: string
  /** 经规则声明、脱敏安全名称与兜底逻辑计算出的可访问名称；敏感控件不含原始 value */
  name: string
  isSensitive: boolean
}

export function inspectElementA11ySemantics(
  el: Element,
  ctx: {
    config: ResolvedA11yConfig
    sensitiveCtx: SensitiveTreeContext
    whitelistSet: Set<Element>
    hoverPointerSet?: Set<Element>
  }
): ElementA11ySemantics
```

- **实现约定**：
  - 严格只读：不接收 `refAllocator` 与 `refMap`，绝不修改分配计数器，不递归遍历无关兄弟节点；
  - 与 `buildVNode` 共用同一套内部核心函数：`resolveA11yInfo`、`getOwnDeclaredName`、`computeSafeAccessibleName`、以及 `buildVNode` 中的兜底名称计算逻辑（`collectDescendantText` / `collectTitleLabel` / icon 名 / tooltip 名 / `collectVisiblePlainText`）；
  - 上下文来源：批次启动时按当前 `getPageAgentToolConfig().a11yConfig` 解析 `config` 与 `whitelistSet`，每次需校验 `expect` 前刷新针对当前文档的 `sensitiveCtx`（`buildSensitiveTreeContext(document.documentElement)`），确保动态插入/转敏感的控件与引用链实时生效；
  - **`expect` 匹配规则**：
    - `expect.role`：忽略大小写精确匹配 `semantics.role`；
    - `expect.name`：对应节点计算出的安全可访问名称（即快照中该 `#N` 节点的 `"accessible name"`；去首尾空白后不区分大小写包含匹配）；
    - **脱敏约束**：校验失败时返回的 `STEP_EXPECTATION_MISMATCH` 错误消息仅输出步骤 `id` / `index` 及“角色或名称与预期不符”，**绝不回显实测名称或任何敏感原值**（即使控件或其 `aria-labelledby` 引用链含敏感内容也不会泄漏）。

### 3. 节点身份级页面中断检测（`utils/dom.ts`）

为解决纯文本 Set 无法区分“不同字段同报错文案”与“旧弹窗改文案”的问题：
- 在 `utils/dom.ts` 新增内部结构化检测函数：
  - `detectPageDialogElements(): Array<{ el: Element; dialog: DetectedDialog }>`
  - `detectValidationErrorElements(): Array<{ el: Element; text: string }>`
- 既有 `detectPageDialog()` 与 `detectValidationErrors()` 直接映射上述结果，对外签名与行为完全不变。
- `batch` 维护 `knownDialogEls: Set<Element>`、`knownValidationErrorEls: Set<Element>` 及批次存续期覆盖 **`document.body` 与全部开放 `ShadowRoot`** 的可见态转换监听器（复用单一 `MutationObserver` 实例 + `roots: Set<Document | ShadowRoot>`，与 `utils/scroll.ts` `dispatchWheel` 的穿透观察模式一致）：
  - **初始挂载范围**：批次启动时记录初始可见弹窗/校验错误节点集合；对 `document.body` 以及通过每个根一次 `TreeWalker` 递归收集并在本轮检测中共享的全部开放 `ShadowRoot` 统一调用 `observer.observe(root, { childList: true, subtree: true, attributes: true })`（**不设 `attributeFilter`**，监听全部属性变更以兼容 `[data-state="closed"]` 等自定义 CSS 显隐机制以及 `a11y/constants.ts` 默认校验错误选择器中的 `[aria-invalid="true"]`、`[role="alert"]` 等属性转换，与 `utils/scroll.ts` `dispatchWheel` 保持一致），并登记进 `roots`（`mode: 'closed'` 的 ShadowRoot 既无法被 `detectPageDialog()`/`detectValidationErrors()` 遍历也无法被观察，属浏览器平台边界）。
  - **动态新增开放 `ShadowRoot` 的发现与挂载**：
    1. 每次 `MutationObserver` 回调收到 `addedNodes` 时，遍历新增 `Element` 及其子树（穿透嵌套开放 `ShadowRoot`），将尚未登记的新开放 `ShadowRoot` 立即挂入同一 `observer`；
    2. 每个检查点扫描时同样补挂期间对既有宿主动态 `attachShadow({ mode: 'open' })` 产生的新开放 `ShadowRoot`（其内部出现的弹窗/校验错误节点不在初始 `knownSet` 中，检查点可直接作为新增节点检出）。
  - **等待期间的瞬态消失/重现捕获**：在 `MutationObserver` 回调（每次投递同步复核已知节点的消失，新增候选按 16ms 窗口合并检测，步骤边界同步刷新）及检查点前置 `observer.takeRecords()` 中：
    1. 先检查并挂载新开放 `ShadowRoot`；
    2. 核查当前 `knownDialogEls` / `knownValidationErrorEls` 中是否有节点已脱离文档或不再出现在当前可见集合中，一旦消失立即将其从对应 `knownSet` 移除；
    3. 若当前可见集合中存在 `!knownSet.has(el)` 的节点（包含 light DOM 或开放 `ShadowRoot` 内此前隐藏被移除、随后在同一 `settle` 内又重新变为可见的同一节点），立即置位中断标记 `reappearedInterrupt` 供下一检查点消费。
  - **检查点复核与清理**：检查点（单步后、批末 `settle()` 后）先调用 `observer.takeRecords()` 处理尾包，若 `reappearedInterrupt` 已置位或当前可见集合存在 `!knownSet.has(el)` 节点即触发中断；未中断时用当前可见集合刷新 `knownSet`（始终可见的旧节点仅修改文案不误停）。批次结束在 `finally` 中调用 `observer.disconnect()` 一次性释放 `document.body` 与所有已挂载开放 `ShadowRoot` 上的监听，避免内存泄漏。

### 4. `fast` 模式下等待契约与请求追踪重构（`utils/network.ts`）

#### 等待契约明确声明
- **`executionMode: 'fast'`（显式开启）**：
  - 完整 `settle()` 保持 `30ms 登记 + 150ms DOM 静默（上限 600ms）+ 上限 2000ms 网络请求`；
  - **新增可见加载指示感知**：在 `waitForRequests()` 循环中，若页面新增或激活可见的 `[aria-busy="true"]` 或 `[role="progressbar"]`（复用 `visibleLoadingIndicators()`），且未到达等待上限，则继续每 50ms 轮询等待直到加载指示消失、所有期间新发起的请求落定且 DOM 稳定，或到达上限（从而覆盖“点击后先显示加载指示，300ms 后才发出请求”的真实异步加载模式）；
  - **边界声明**：对于**没有可见加载指示**且防抖/定时器延迟**超过当前静默窗口（>150ms）**才发出的请求或异步校验，`settle()` 不会盲等（与 `REQ-20261126-action-request-settle` 第 85 行原始契约严格一致）；这类场景由模型通过显式等待/下一轮状态检查或业务提供标准 `aria-busy` / `progressbar` 处理；
  - 原 `action-settle.test.ts:173`（无加载指示、依赖旧 `clickElement` 200ms 动画延迟的 300ms 定时器用例）在 `executionMode: 'simulated'` 下保持 100% 回归通过；在 `executionMode: 'fast'` 下补充覆盖“DOM 静默窗内延迟发请求”与“带可见加载指示延迟 300ms 发请求”两条核心用例。

#### 作用域与绝对 `deadlineMs` 全阶段预算透传改造
```typescript
export interface BeginActionOptions {
  maxWaitMs?: number
  /** 绝对截止时间戳（Date.now() 口径）；传入时所有等待阶段统一受 Math.min(started + maxWaitMs, deadlineMs) 约束 */
  deadlineMs?: number
  settleTime?: number
  domTimeout?: number
  abandonMs?: number
  /** 返回 true 时立即中止 settle 轮询与 DOM 等待（用于取消/会话重置） */
  isCancelled?: () => boolean
}
```
- 保留 `beginAction(maxWaitMs?: number)` 旧签名向后兼容；
- 新增 `touch()`（刷新保活定时器）与 `dispose()`（幂等释放作用域）；
- **统一绝对截止点贯穿所有阶段**：在 `waitForRequests()` 中计算唯一绝对截止时刻 `effectiveDeadline = deadlineMs !== undefined ? Math.min(started + maxWaitMs, deadlineMs) : started + maxWaitMs`，定义统一退出谓词 `shouldStop = () => Boolean(isCancelled?.()) || Date.now() >= effectiveDeadline` 与动态剩余时间 `remaining = () => Math.max(0, effectiveDeadline - Date.now())`：
  1. **30ms 请求登记等待**：改为 `sleepCancellable(Math.min(30, remaining()), shouldStop)`；
  2. **网络请求与可见加载指示轮询**：每轮 50ms 改为 `sleepCancellable(Math.min(50, remaining()), shouldStop)`；
  3. **DOM 稳定等待**：进入 `waitForDomSettled` 前先检查 `if (shouldStop()) break`；若仍有剩余预算，传入 `timeout = Math.min(domTimeout, remaining())`、`settleTime = Math.min(settleTime, remaining())` 与 `shouldStop`——**网络阶段耗尽预算后绝不再进入或继续等待 DOM 静默窗**；
- `wait(patch)` 使用同一 firstId 重复等待但不释放；batch 的每步/轻量等待复用整批作用域，最终 settle 或 finally dispose 释放。
- `batch` 创建作用域时直接传入同一个批次绝对 `deadlineMs`（`abandonMs = Math.max(10_000, Math.max(0, deadlineMs - Date.now()) + 5_000)`）和 `isCancelled: () => isStale()`，确保批次在任何等待阶段到期都能主动立即停止，而非事后标记超时。

### 5. 顺序批处理编排与多检查点复核（`handlers/batch.ts`）

```mermaid
sequenceDiagram
  participant Caller as LLM / 事件桥
  participant Coord as 页面共享协调器(window)
  participant Batch as handleBatch
  participant Action as perform* + fast-actions
  participant Net as utils/network.ts
  participant Cache as PageStateCache

  Caller->>Coord: action: 'batch'
  Coord->>Coord: 1. 锁外无状态结构校验 (schema / steps 非空 / 硬上限)
  Coord->>Batch: 2. 获取页面共享串行互斥锁
  Batch->>Batch: 3. 锁内零副作用核验 (isStale / 动态 maxStepsPerBatch / sessionId / expectedRev / deadline)
  Batch->>Batch: 4. 记录基线 (startUrl / knownDialogEls / knownErrorEls / 挂载可见态转换监听)
  loop 顺序执行 step i = 0..n-1
    Batch->>Batch: 5a. [检查点1] 复核取消(代次/重注册) & deadline
    Batch->>Batch: 5b. 实时解析 #ref + isConnected + 写操作 disabled + 无副作用 expect(role/name)
    Batch->>Action: 5c. 执行单步 DOM 动作 (fast 或 simulated)
    Action->>Net: 5d. 按 settlePolicy/step.settle 执行等待（传入绝对 deadlineMs，到期即停）
    Batch->>Batch: 5e. [检查点2] 每次 await 后复核取消 / deadline / URL变更 / 节点级新增或重现弹窗与校验错误
    Note over Batch: 遇阻立即 break，绝不调用 stateCache.update()
  end
  Batch->>Net: 6. 批末统一 settle()（若末尾步骤未完整 settle，传入同一绝对 deadlineMs）
  Batch->>Batch: 7. [检查点3] 批末 settle 后再次复核取消 / deadline / URL变更 / 新增或重现弹窗与校验错误
  Batch->>Cache: 8. [检查点4] withGenerationGuard 内仅发布一次最终快照 + 外壳映射
  Batch-->>Coord: 9. finally 断开可见态监听、清理作用域并释放页面共享互斥锁
```

#### 分级 `settlePolicy` 规则

| `settlePolicy` | `fill`（无显式 `settle`） | `click` / `select` / `scroll` / `hover`（无显式 `settle`） | 批末 |
|---|---|---|---|
| `'smart'`（默认） | 微任务 + 1 个宏任务让出（`setTimeout(0)`），不付 180ms 静默等待 | 轻量 `settle`（`settleTime = 60ms`，若有请求或可见加载指示则在剩余预算内完整等至落定） | 若最后一步未做完整 `settle`，批末统一执行一次完整 `settle()`（消费剩余预算） |
| `'endOnly'` | 仅微任务 + 1 宏任务让出 | 仅微任务 + 1 宏任务让出 | 批末统一执行一次完整 `settle()`（覆盖整批请求范围，消费剩余预算） |
| `'each'` | 每步完整 `settle()`（消费剩余预算） | 每步完整 `settle()`（消费剩余预算） | 最后一步已完整 `settle`，不重复等 |

单步 `step.settle` 覆盖规则：`settle: 'ready'` 是显式依赖屏障，将同一请求作用域的当前所有可观测请求和可见新增/激活加载指示等待至真正落定，并在整批剩余 deadline 内等待完整 DOM 静默；到期则按既有 timeout/回执语义停止后续步骤。普通策略不变；无信号延迟必须分段重新读取。`settle: 'after'` 强制该步后执行完整 `settle()`；`settle: 'none'` 跳过该步等待，延后至批末统一 `settle()`。

#### 不可取消动作的收尾与超时语义
- 若某步 DOM 派发已开始执行并在其后的 `settle` 等待中命中 `deadline`：立即中止等待、标记该步或批次为 `timeout`（未执行的后续步进入 `remainingStepIds`），在 `finally` 中清理追踪句柄与边框/光标，**待收尾完毕后释放互斥锁**，确保下一条排队调用不会与残留操作重叠。
- 若批末统一 `settle()` 之后检查点 3 发现新增弹窗、新增校验错误或 URL 变更：虽然全部步骤的 DOM 动作已执行，但最后一步引发了阻塞状态变化，批次状态降级为 `partial`（`interruptedReason` 记录具体原因，外层 `isError: true` + `errorCode: 'BATCH_INTERRUPTED'`），并在 `content` 返回最新整页状态。

### 6. 页面共享执行协调器（`utils/execution-coordinator.ts`）

```typescript
interface PageAgentExecutionCoordinator {
  /** 全局递增注册代次：每次 registerPageAgentTool 成功替换时递增，使旧实例所有在途/排队调用失效 */
  activeRegistrationId: number
  /** 全局递增会话序号：跨重注册与多份 SDK 副本共享，配合 UUID/随机熵保证 sessionId 永不碰撞 */
  sessionSeq: number
  /** 页面共享串行互斥链：确保同页所有注册实例的 DOM 读写与 executeJavascript 严格串行 */
  queueTail: Promise<void>
}
```
- 挂载位置：`window.__pageAgentExecutionCoordinator`（无 `window` 时退化为模块级单例）。
- 纳入互斥的动作：`click`、`fill`、`select`、`scroll`、`hover`、`batch`、`browserState`、`searchTree`、**以及独立 `executeJavascript`**（避免并发脚本在 `batch` 等待期修改 DOM 或发起网络请求污染追踪）。仅 `clipboard` 不读写页面 DOM/快照，不经互斥队列。
- 代次双检查：每个工具调用同时捕获 `expectedRegistrationId = coordinator.activeRegistrationId` 与 `expectedGeneration = sessionGeneration`；`isStale()` 为 `expectedRegistrationId !== coordinator.activeRegistrationId || expectedGeneration !== sessionGeneration`。
- `sessionId` 生成：`crypto?.randomUUID ? 's-' + crypto.randomUUID() : 's-' + Date.now().toString(36) + '-' + (++coordinator.sessionSeq) + '-' + Math.random().toString(36).slice(2, 8)`，彻底杜绝同毫秒重注册或多副本撞号。

### 7. 跨包桥接适配（`cdp-adapter.ts`）

- `packages/webmcp-cli/src/adapters/cdp-adapter.ts` 的 `callTool` 在捕获 `isContextDestroyed` 且 `newUrl !== urlBefore` 时：
  - 若 `toolName === 'page-agent-tool'` 且 `toolArgs?.action === 'batch'`，返回明确中断态：
    ```json
    {
      "success": false,
      "navigatedMidBatch": true,
      "navigatedTo": "<newUrl>",
      "message": "batch 执行期间页面已导航至 <newUrl>，剩余步骤执行状态未知，请在新页面重新获取 browserState 确认"
    }
    ```
  - 单步动作保持原有导航返回行为不变。

## 依赖变更

无新增第三方依赖。`@page-agent/page-controller` 仍保留用于 `PageController` 实例及 `executionMode: 'simulated'` 回退路径。

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
|---|---|---|
| `inputSchema.action` 新增 `'batch'` 与可序列化 `batchStepSchema` | 新增 | 支持在单次调用内顺序执行白名单子动作，双入口统一运行时校验 |
| `PageAgentToolConfig.executionMode`（默认 `'simulated'`） | 新增 | 可选高速执行通道（保留完整进入事件与子节点命中，无动画硬等待）；可设 `'simulated'` 回退 |
| `PageAgentToolConfig.maxStepsPerBatch`（默认 `20`，硬上限 `50`） | 新增 | 限制单批最大步数；`get/set/resolvePatch/resolveFunctionPatch` 全路径显式支持并做合法性校验 |
| `BrowserStateSnapshot.sessionId` | 新增 | 页面共享协调器生成的全局唯一不可复用会话标识 |
| `BrowserStateSnapshot.batch` | 新增 | `action: 'batch'` 时返回的逐步骤结构化执行摘要（不含敏感输入原文） |
| 错误码 `INVALID_BATCH_INPUT` / `STALE_BATCH_CONTEXT` / `STEP_EXPECTATION_MISMATCH` / `BATCH_INTERRUPTED` / `BATCH_TIMEOUT` | 新增 | 配合统一 MCP 外壳映射表输出 `isError` / `error` / `errorCode`，并从 `index.ts` 导出 |
| `utils/network.ts` `beginAction()` | 修改 | 支持选项对象、剩余预算、取消快速退出与可见加载指示感知，兼容旧签名 |
| `utils/dom.ts` 节点级弹窗/校验错误检测 | 新增 | 内部提供元素身份集合供 `batch` 做精准差集，对外既有文本函数行为不变 |
| `a11y/vnode.ts` `inspectElementA11ySemantics()` | 新增 | 无 ref 分配副作用的单节点语义解析辅助，与 `buildVNode` 同源 |
| `cdp-adapter.ts` 导航捕获（仅 `action: 'batch'`） | 修改 | 批处理中途导航不再误报全部成功，改为返回 `success: false, navigatedMidBatch: true` |

## 风险与兼容

1. **`executionMode: 'fast'` 下无加载指示的延迟请求/防抖边界**：
   - 去除旧 `clickElement` 200ms 动画硬等待后，若页面点击后**既无可见加载指示（`aria-busy`/`progressbar`）**、又用 `>150ms` 定时器/防抖延迟发请求或异步校验，该延迟副作用不会在当次 `settle()` 内被盲等（这与 `REQ-20261126-action-request-settle` 第 85 行原始契约一致）。
   - **缓解措施**：① `settle()` 增强识别可见加载指示并在上限内持续等待；② 对强依赖旧 200ms 动画延时的个别历史场景，可通过 `executionMode: 'simulated'` 一键回退；③ 对于超出静默窗口的防抖或联动，拆批并等待业务就绪信号，重新读取状态后再继续。`settle: 'after'` 不会延长静默窗口。
2. **可选 `fast` 通道对特殊 DOM 组件的兼容**：
   - `fastClickElement` 完整保留 `pointerover`/`pointerenter`/`mouseover`/`mouseenter`、中心点内部子节点命中与原生 `click()`，`fastFillElement` 保留原生 setter + `input → change → blur` + Shadow DOM 穿透；同时保留 `simulated` 回退。
3. **重注册或多份 SDK 副本并存**：
   - 通过 `window.__pageAgentExecutionCoordinator` 统一互斥与注册代次，杜绝新旧实例并发交错与同毫秒 `sessionId` 碰撞。
4. **敏感值与脱敏名称泄漏风险**：
   - 硬约束 `BatchStepReport` 不含 `text` 字段；`STEP_EXPECTATION_MISMATCH` 与所有错误摘要均不回显输入原文或实测节点名称。
5. **与既有 Spec 及构建产物的一致性核对（实施时须同步回写）**：
   - `REQ-20261126-action-request-settle/design.md`：同步 `beginAction()` 扩展、可见加载指示等待及 `fast` 模式下无 400ms 派发前等待的说明；
   - `REQ-20261123-stable-ref-diff`：同步 `BrowserStateSnapshot.sessionId` 与 `batch` 批内不推进 `rev`、批末单次发布 Diff 的契约；
   - `packages/next-wxt/public/vendor/runtime.js`：开发完成后重新构建并同步，避免扩展侧停留在旧版产物。

## 备选方案（未采用）

- **在 `batch` 内使用 `Promise.all` 并发执行同页步骤**：浏览器单页共享唯一焦点、弹层与事件流，并发填写/点击会导致焦点互抢与状态不可预测，明确不采用。
- **使用嵌套 `snapshot` 字段重塑 `batch` 返回体**：破坏宿主与 `webmcp-cli` 对顶层 `kind`/`rev`/`baseRev`/`content` 的快照解析与折叠逻辑；采用顶层兼容平铺 + 附加 `batch` 元数据 + 明确外壳 `isError` 映射，兼容性最优。
- **在 `fast` 模式下人为硬加 200ms 固定延迟以迁就旧测试**：违背 P2 极致速度目标，改为通过“可见加载指示感知 + `simulated` 模式兼容回退 + 明确静默窗口契约”解决。

## 实施补充

- 归一化后的步骤 id（显式 id 或 s1/s2…）必须唯一，避免 remainingStepIds 歧义；steps 回执仅列已开始步骤，remainingStepIds 列未开始的后续步骤。
- completedCount 统计已完成 DOM 派发的步骤；随后的等待超时/中断不抹除已生效计数。普通动作错误不回显底层异常原文。
- validateBatchContext 在共享锁内、进入遮罩/清理 finally 之前执行，前置拒绝连视觉 DOM 都不修改。排队取消返回 cancelled + 全部 remainingStepIds。
- batch-interruptions.ts 负责批次存续期节点身份与显隐监测；vnode.ts 保留同源的内部元数据（tokens、declaredName 等），单节点检查不分配 ref。

DOM 静默与批次可见态监听过滤 SDK 自身遮罩/高亮层的 MutationRecord，避免光标动画被当成业务页面变化；沿用滚轮观察器同一过滤逻辑。

## 严格审查后的补充契约

- batch 方向滚动只定位一次，计数在滚动指令已派发时推进，等待中断仍计为已生效一步；所有滚动等待支持取消轮询。
- `expect` 按实际呈现 ref 的语义检查：工具发布快照/searchTree 时通过内部 collector 记录注册实例私有的弱引用 ref 目标→语义来源，实时检查该来源仍与目标有组合树祖先关系；只对相关子树做只读投影，以固定 -1 交互标记复用原 serializer（不分配稳定 ref、不触碰会话分配器/快照）。同源 Static-Lift 和合并回退名称因此与快照完全一致，动态角色/文本变化仍可识别。
- 阻塞节点身份检测可包含无展示文案节点：匹配选择器、几何/可见性与展示文本阈值分离。旧节点短文案/长文案切换不再视为隐藏；实际隐藏、移除或退出匹配后重现仍中断。对外 detectPageDialog/detectValidationErrors 继续保留原文案阈值。
- 可见加载指示排除自身或组合树祖先 opacity:0，透明加载指示不消耗网络等待预算。

进入事件遵循原生 `composed:false`：沿组合祖先路径（包括 host）显式各派发一次，避免多个内部不冒泡 enter 跨 Shadow boundary 在 host 重复 AT_TARGET。pointerover/mouseover/down/up 与表单事件仍 composed:true；焦点查找仅限落点到原动作目标。已用真实鼠标进入与 fast 点击对照验证。

节点身份模式保留全部匹配的嵌套校验节点，只在展示文本模式去除嵌套重复；父节点退出 error 匹配不会使持续存在的子错误被误判新增。

呈现语义来源 WeakMap 由 registerPageAgentTool 每会话独占，resetSession 时更换；仅内部 buildA11yTreeWithPresentation/searchA11yTreeWithPresentation collector 更新，公开 buildA11yTree/searchA11yTree 不写任何工具会话共享状态。只读局部投影显式接收来源，不依赖模块全局映射。

## agy 有效意见修订

1. batch根请求作用域的普通等待不覆盖maxWaitMs，沿用2000ms单次上限；普通wait/settle取min(本次等待开始+2000, 批次deadline)。waitResult同时进入当前步骤和顶层快照；常驻加载指示在无请求时也给出说明。根作用域保活与整批请求追踪范围不变。
2. 第一个终止状态锁定；只有session_reset可覆盖它。catch已经识别特定步骤错误时保留错误码及专属文案，未知异常才考虑同检查点的中断原因。发布前仍总是检查取消，防止写入新会话缓存。
3. activeRegistrationId在modelContext可注册性检查通过后、旧注册注销前递增；跳过注册保持旧实例有效。锁外结构失败附轻量当前上下文。
4. 只读语义投影blacklist用deepQuerySelectorAll穿透查询，同时单独匹配source自身；被剪枝来源返回空role/name而不是回退原始语义。

只读投影以serializer实际呈现的精确ref目标为准：来源仍存在但合并后的目标被剪枝时，也返回空role/name，禁止回退原始名称让expect误通过。

### 批内等待和呈现校验边界

- 高频轮询只读取消、时间、URL 和已记录的中断原因。页面发生相关变更或到达步骤边界时检查弹窗与启用的错误检测，共用开放 ShadowRoot 列表。
- 普通等待同一请求从首次参与等待起最多阻塞 2 秒（`ready` 使用整批剩余 deadline）。超时后仍报告未完成请求，后续步骤继续等待新请求和可见加载指示，整批 deadline 仍然生效。
- expect 从来源向上检查至 document.body 之前（根本身与正式构树一样不参与剪枝），按组合树祖先校验隐藏态与黑名单，复用当前样式规则并限制匹配范围，避免返回已剪枝目标的原始语义。hover、scroll 与单步一致，允许查看禁用控件，click、fill、select 拒绝禁用目标。

### 架构评审后的兼容约定

单步和批处理都默认 simulated，显式指定 fast 才启用高速路径。fast 点击及 hover 的指针事件模拟主鼠标，pointerId 为 1。executeJavascript 按语法选择表达式或函数体，只执行一次。从实际执行起限时 30 秒，超时返回 isError 和 error，事件桥返回 success=false 并保留完整 result，随后释放队列。计时器不能抢占同步死循环或撤销脚本已启动的异步副作用。跳过注册不覆盖配置，clipboard 不清理其他动作的高亮。

加载指示仅跟踪动作后新出现或状态变化的可见 aria-busy 与不定进度条。初始常驻指示和带 aria-valuenow 的确定进度条不阻塞。同一节点在批内普通等待最多阻塞 2 秒（`ready` 使用整批剩余 deadline），超时仍提示。弹窗监听初始化收集开放根，变更时仅对新增子树补挂，合并高频刷新，步骤边界同步检查。

批处理共用一个动作窗口。步骤和批末等待调用 `wait()`，在返回前统一调用 `feedback(waitResult)` 收集提示与写请求，最后通过 `dispose()` 释放。与单步一样，提示写入 `announcements` 和 `announcementsMore`，仅 diff 无变化且存在写请求时附加 `actionNote`。

批处理取 ref 时沿用单步的当前文档检查。fast 在元素所属文档中命中目标并派发局部坐标，绘制光标时通过 `frameOffset` 加上各层 iframe 偏移。单节点语义投影按快照的 document.body 范围解析黑名单，避免漏掉外部关联标签中的排除项。

按快照遍历规则回溯呈现来源。遇到子文档 body 时检查其隐藏态，再从对应 frameElement 继续向上，直到 SDK 所在文档的 body（不含）。黑名单沿用构树时的解析范围。浏览器测试入口在运行 Vitest 前构建 SDK runtime，避免依赖上次构建的 dist。

### 检视修订

呈现检查复用快照的名称换行规范与悬浮样式范围。中断监控按活动同源文档及开放影子根维护候选，等待域跟踪初始指示离开可见态。快照构造失败时保留首个错误或返回 BATCH_INTERRUPTED，附 snapshotUnavailable 与脱敏 batch，不伪造快照。滚动清理共享绝对截止时间。批内方向滚动使用一次 instant 定位，避免重复触发 scrollend 和加载请求。插入或移除带 ID 的子树时刷新声明式表单的外部控件关联。

CLI 复用同一导航结果函数，日志在落盘前仅保留工具名和结果状态。browser_tool_call 将 isError 或 success=false 映射到 MCP 外层。E2E 复用 CLI 浏览器发现。通过 pnpm 对内置 polyfill 补丁保留工具名并使用增量发现，SDK 构建后同步 WXT。

- 排队期间独立计时，会话已失效时优先返回 SESSION_RESET，其他情况到期返回 BATCH_TIMEOUT（仅附 url、rev、sessionId，无快照和 batch），不释放前序锁，过期任务永久跳过。若获锁回调先运行，按会话、限额、上下文、截止时间顺序校验，前序任务推进 rev 时可先返回 STALE_BATCH_CONTEXT。
- 直接 CDP 的 batch 失败时保留标准输出回执并以非零状态退出。
- 内置 polyfill 在外层 fieldset 禁用或恢复时刷新后代表单。

- WXT 桥在发出 page-agent-tool 请求时将响应截止时间写入可选 dispatchDeadlineMs（Unix 毫秒）。SDK 获锁时拒绝已过期的单步操作，批次取该时间与自身截止时间的较早者。已启动的单步脚本仍按原有规则执行，无法撤销副作用。WXT 与 CDP 均为批次失败回执设置退出码 1。

- CDP 和 WXT 的 page-agent-tool 批次及独立脚本返回失败时退出 1，WXT run 的异常日志不记录输入和异常栈。
- 脚本调用持锁期间，同页 page-agent-tool-call 事件（clipboard 除外）立即拒绝，避免脚本等待自己释放锁。调用超时后事件可重新入队，脚本异步副作用可能仍在继续。直接注册入口继续排队。批内原生滚动与滚轮均在实际派发后计数。批末等待失败返回部分回执，保留步骤和首个错误，快照不可用时标记 snapshotUnavailable。

- SDK 注册期间暂时隐藏同名声明式表单，注销后恢复。独立脚本语法错误、抛错、拒绝及缺少脚本均返回 isError 和 error，CDP 与 WXT 退出 1。

合并 REQ-20261223 后，批根作用域同时观察 Navigation API；已观察到整页跳转且未切换即停止后续步骤，返回 `navigation_pending`，不复用旧页面编号。pagehide 与调用结果竞速，批次返回结构化中断且不声称剩余步骤完成，旧续体由 signal / generation 阻止。单步保留 8 秒导航等待；批处理不增加独立的 8 秒预算。旧 WebSocket 客户端已由 Native Messaging 的 HostConnection 替换，工具参数绝对截止时间在新客户端发送前计算。
