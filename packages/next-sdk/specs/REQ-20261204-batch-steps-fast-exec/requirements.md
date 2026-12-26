# Spec：PageAgentTool 顺序批处理（batch）与高速执行通道（fast mode）

## 元信息

- 状态：已交付（独立严格审查及 agy 有效意见修复复验通过）
- 主责包：`packages/next-sdk`
- 关联 Issue：无（用户需求，第一期范围 P1 顺序批处理 + P2 高速执行通道）
- 前序 Spec：
  - [`REQ-20261123-stable-ref-diff`](../REQ-20261123-stable-ref-diff/)（稳定 `#ref`、结构化增量 Diff、`rev`/`baseRev`、`REF_NOT_PRESENTED`、`SESSION_RESET`）
  - [`REQ-20261126-action-request-settle`](../REQ-20261126-action-request-settle/)（`beginAction()` / `settle()` 请求与 DOM 稳定等待）
  - [`REQ-20261126-sensitive-value-redaction`](../REQ-20261126-sensitive-value-redaction/)（敏感控件值脱敏）
  - [`REQ-20260903-mask-cursor-lifecycle`](../REQ-20260903-mask-cursor-lifecycle/) & [`REQ-20261201-mask-lazy-mount`](../REQ-20261201-mask-lazy-mount/)（遮罩/光标生命周期与懒挂载）
  - [`REQ-20261128-page-agent-tool-description`](../REQ-20261128-page-agent-tool-description/)（工具说明拆分与注册期覆盖）

## 背景

当前 `@opentiny/next-sdk` 通过 `initializeBuiltinWebMCP()` + `registerPageAgentTool()` 注入 `page-agent-tool`，支持 AI Agent 读取页面 A11y 树并执行点击、填写、下拉选择、滚动、悬浮等页面操作。在云服务控制台购买 ECS、批量配置表单等复杂多步流程中，当前实现存在明显的效率瓶颈：

1. **单步往返过多**：`page-agent-tool` 每次只能执行一个原子动作（如单个 `fill` 或 `click`）。一个 15~30 步的表单配置流程需要 15~30 轮 LLM 思考与工具往返，端到端耗时常常超过 1 分钟，远慢于人类操作。
2. **底层拟人化延迟偏高**：现有 `click` / `fill` / `select` handler 直接委托 `@page-agent/page-controller` 的 `clickElement` / `inputTextElement` / `selectOptionElement`，派发事件前包含面向光标动画的固定等待（单次点击/填写约 400~700ms），叠加每次动作后的 `beginAction().settle()`（至少 30ms 请求登记 + 150ms DOM 静默等待）与全量 `buildA11yTree()` 遍历，即便零模型延迟与零网络延迟，每步仍有近 1 秒的浏览器侧固定底噪。
3. **缺少批量执行与受控中断协议**：浏览器单页共享唯一焦点与弹层状态，不能粗暴使用 `Promise.all` 并发修改 DOM；但对于同屏多个独立字段或已知依赖顺序的一组操作，完全可以在单次工具调用内按序快速执行，只在遇阻或批末统一做一次状态采集与 Diff 发布。

第一期（P1 + P2）聚焦两个高 ROI 基础能力：
- **P1（顺序批处理）**：为 `page-agent-tool` 新增 `action: 'batch'`，在单次工具调用内按顺序执行多步已知操作，支持统一前置校验、同页全局互斥、分级等待、遇阻即停、结构化部分结果回传（含明确的 MCP 外层错误协议映射）与批末单次快照发布。
- **P2（高速执行通道）**：将 DOM 交互执行与拟人化光标动画等待解耦，新增 `executionMode: 'fast' | 'simulated'` 运行期配置，默认沿用 `'simulated'`，显式设置 `'fast'` 才启用高速执行路径，保留完整的框架与指针进入事件兼容（React / Vue / Angular / Knockout / Shadow DOM / 中心点子节点命中）与安全检查，显著压缩单步与批量执行的浏览器侧耗时。

## 领域术语表

- **顺序批处理（Sequential Batch）**：在单次 `page-agent-tool` 调用中传入 `steps` 数组，按数组顺序串行执行多个页面操作；与对同一页面 DOM 做 `Promise.all` 并发执行相对。
- **遇阻即停（Fail-fast）**：批量执行中某一步失败或触发页面阻塞事件（目标失效、禁用、语义不匹配、新增模态弹窗节点、新增校验错误节点、URL 跳转、已观察到尚未切换的整页跳转、会话重置/重注册取消或超时）时，立即中止剩余步骤，保留现场并返回已完成与失败详情。
- **分级等待策略（`settlePolicy`）**：控制批量步骤之间何时等待网络请求、可见加载指示与 DOM 稳定（`'smart'` / `'endOnly'` / `'each'`），允许单步用 `settle` 覆盖。
- **高速执行通道（Fast Mode）**：不等待 `@page-agent/page-controller` 的光标移动/点击动画延时，直接向目标 DOM 派发完整指针进入/按下/抬起/点击与表单事件序列的执行模式；视觉层仅作非阻塞坐标/边框反馈。
- **拟人执行通道（Simulated Mode）**：点击与填写沿用 `@page-agent/page-controller` 的 `clickElement` / `inputTextElement` 路径，保留拟人化光标移动与点击动画延时，用于演示或兼容性回退。下拉选择与 fast 共用 SDK 原生匹配规则。
- **会话标识（`sessionId`）**：每次注册 `registerPageAgentTool()` 或调用 `resetSession()` 时由页面共享协调器生成的全局唯一不可复用标识（跨同毫秒重注册与多份 SDK 副本不碰撞），用于防止重置后 `rev` / `#ref` 归零导致的跨会话误操作。

## 目标用户 / 场景

- **复杂控制台表单填写（如 ECS 购买、安全组配置、工单录入）**：Agent 将同屏无级联依赖的多个填写/点击步骤打包进一个 `batch` 调用，按依赖边界分 3~5 批完成，大幅减少 LLM 往返次数。
- **对响应速度要求极高的交互式 AI 助手**：显式启用 `'fast'` 模式后，单步与批内每个动作在浏览器侧数十毫秒级完成，结合 `batch` 使整体填写速度达到或超越熟练用户。
- **需要慢速可视化演示或兼容旧行为的宿主**：可通过 `registerPageAgentTool({ executionMode: 'simulated' })` 或 `setPageAgentToolConfig({ executionMode: 'simulated' })` 显式切回原有拟人延时路径。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/page-agent-tool.ts`
- `packages/next-sdk/page-tools/schema.ts`
- `packages/next-sdk/page-tools/context.ts`
- `packages/next-sdk/page-tools/tool-config.ts`
- `packages/next-sdk/page-tools/page-state-cache.ts`
- `packages/next-sdk/page-tools/page-agent-tool-event.ts`
- `packages/next-sdk/page-tools/page-agent-prompt.md`
- `packages/next-sdk/page-tools/handlers/{click,fill,select,scroll,hover,executeJavascript}.ts`
- `packages/next-sdk/page-tools/utils/{network,dom,scroll}.ts`
- `packages/next-sdk/page-tools/a11y/{ref-allocator,sensitive,vnode}.ts`
- `packages/next-sdk/{index,runtime}.ts`、`packages/next-sdk/page-tools/constants.ts`
- `packages/next-sdk/test/page-tools/{action-settle,fill,select,tool-config,page-agent-tool-dispatch}.test.ts`
- `packages/webmcp-cli/src/adapters/cdp-adapter.ts`（批量中途导航兼容性）
- `packages/next-wxt/entrypoints/sidepanel/mcpServer.ts` & `packages/next-wxt/public/vendor/runtime.js`（宿主转发与构建产物对齐）

## 范围

### In Scope

**P1：顺序批处理（`action: 'batch'`）**
- `inputSchema` 新增 `action: 'batch'` 与可序列化的步骤判别结构（`steps`），及批量参数（`batchId`、`sessionId`、`expectedRev`、`settlePolicy`、`timeoutMs`、`stopOnValidationError`、`responseMode`）。
- 仅允许白名单内的页面交互子动作进入 `steps`：`click`、`fill`、`select`、`scroll`、`hover`；显式拒绝嵌套 `batch`、`executeJavascript`、`browserState`、`searchTree`、`clipboard`。
- **公共入口统一前置零副作用校验**：`registerTool.execute` 与 `PAGE_AGENT_TOOL_CALL_EVENT` 两条入口均经过同一运行时校验函数——入队前先做无状态结构 Schema 校验；**获取页面共享互斥锁之后、执行任何页面副作用之前**再在锁内校验运行期动态 `maxStepsPerBatch` 限额、`sessionId` / `expectedRev` 一致性及剩余 `deadline`，不通过时不触碰 DOM、不推进 `rev`。
- **页面共享（`window` 级）执行互斥与重注册失效**：同一页面内并发到达的 DOM 读写与脚本操作（含单步 `click`/`fill`/`select`/`scroll`/`hover`、`batch`、`browserState`、`searchTree` 与独立 `executeJavascript`）通过页面共享协调器串行排队；重新调用 `registerPageAgentTool()` 立即使旧实例在途/排队调用失效并与新实例共享互斥边界。
- `BrowserStateSnapshot` 新增可选 `sessionId` 字段（由页面共享协调器生成，同毫秒重注册与多份 SDK 副本不重复）。
- 批内多检查点遇阻即停：在每步副作用前、每次 `await` 返回后及批末统一 `settle()` 后、发布快照前均复核取消/代次/剩余 `deadline`；逐步骤校验 `el.isConnected`、写操作（click/fill/select）的禁用态及无 ref 分配副作用的单节点 `expect: { role?, name? }` 语义校验；基于 **DOM 节点身份 + 覆盖 `document.body` 与开放 `ShadowRoot` 的批次存续期可见态转换监听** 检测新增或消失后重新出现的模态弹窗与表单校验错误（含 light DOM 与开放 Shadow DOM 内单次 `settle` 等待期内先隐藏后重现）；检测 URL 变化。
- 分级等待策略 `settlePolicy`（`'smart'` 默认 / `'endOnly'` / `'each'`）及单步覆盖 `settle?: 'after' | 'none' | 'ready'`；将同一个绝对 `deadlineMs` 贯穿传入每次等待的全部阶段（登记等待、网络/加载指示轮询与 DOM 静默等待均实时扣减剩余预算，到期即停）；重构 `utils/network.ts` 请求追踪作用域，解除 10 秒 `ABANDONED_ACTION_MS` 对合法长批次的误清理，并增强对页面可见加载指示（`[aria-busy="true"]` / `[role="progressbar"]`）的等待感知。
- 批末单次状态发布与完整错误外壳协议：批内不调用 `stateCache.update()`，仅在批次结束或遇阻中断时发布一次快照，保持 `rev` / `baseRev` 增量链严格连续；明确规定 `completed` / `partial` / `cancelled` / `timeout` / 前置校验失败到 MCP 外层 `isError` / `error` / `errorCode` 及事件桥 `success` 的映射，失败与部分成功均完整保留快照与 `batch` 摘要；严格禁止在 `batch` 结果、错误文案与日志中回显步骤输入 `text` 原文或敏感控件实测名称。
- 工具说明（`page-agent-prompt.md`）补充 `batch` 使用契约：何时适合合并、按依赖分段、禁止猜测尚未渲染的 `#N`、不可逆提交按钮不与前置步骤混批。
- 跨包关键边界同步：
  - `page-agent-tool-event.ts` 完整透传 `batch` 部分结果、快照与新增错误码；
  - `packages/webmcp-cli/src/adapters/cdp-adapter.ts` 对 `action === 'batch'` 中途因导航销毁上下文的情况返回明确的导航中断结果（不误报全部步骤成功）。

**P2：高速执行通道（`executionMode: 'fast' | 'simulated'`）**
- `PageAgentToolConfig` / `PageAgentToolConfigPatch` / `PageAgentToolOptions`（含 `DEFAULT_PAGE_AGENT_TOOL_CONFIG`、`getPageAgentToolConfig`、`resolvePatch`、`resolveFunctionPatch` 与包根 `index.ts` 类型导出）新增运行期配置项 `executionMode`（`'fast' | 'simulated'`，默认 `'simulated'`）及批量配置项 `maxStepsPerBatch`（默认 `20`，硬上限 `50`）。
- 新增独立高速动作执行模块（`fastClickElement` / `fastFillElement` / `fastSelectOptionElement`），去除 `@page-agent/page-controller` 的固定光标/点击动画延时，同时完整保留：
  - `fastClickElement` 区分点击落点、进入事件路径与聚焦目标：保留中心点内部子节点点击落点、沿 `composed` 祖先路径补齐 `pointerenter`/`mouseenter`、聚焦最近的适用可聚焦控件、并对目标执行连接态与禁用态检查，以及 `pointerdown` → `mousedown` → `focus` → `pointerup` → `mouseup` → 原生 `click()`；
  - Shadow DOM 内部目标解析与指针/表单事件的 `composed: true` 穿透（不冒泡 enter 按原生 `composed: false` 并沿组合祖先路径显式派发各一次）；
  - `input` / `textarea` 的原生 value setter 写值及 `input → change → blur` 完整事件顺序（兼容 React / Vue / Angular / Knockout）；
  - `contenteditable` 编辑宿主写入；
  - `readOnly` 与 `disabled` / `aria-disabled` 校验；
  - `SimulatorMask` 的非阻塞坐标定位与目标边框反馈（不等待光标缓动完成）。
- 明确 `fast` 模式下的等待契约：无加载指示时保留 `30ms 登记 + 150ms DOM 静默` 窗口（超过静默窗的纯防抖/定时器延迟请求不盲等），存在可见加载指示（`[aria-busy="true"]` / `[role="progressbar"]`）时在上限内持续等待其消失或新请求完成；`executionMode: 'simulated'` 保留原有 `@page-agent/page-controller` 路径，作为慢速演示与历史 200ms 延迟行为的兼容回退开关。
- 对应单元测试、既有 Spec / 用户文档 / Skill 的一致性回写与 WXT 注入产物同步。

### Out of Scope

- **P3 组件驱动与语义组合动作**：Tiny3 / AntD / Element 自定义下拉框的本地 `chooseOption`、`fillForm` 等高级语义原语（留待第二期独立 Spec）。
- **P4 业务级声明式 WebMCP Tool 与快慢模型调度**：如 ECS 专属 `prepareConfig` / `quote` / `submit` 工具或 Agent 层并发规划。
- **高危操作自动识别与弹窗拦截策略引擎**：本阶段仅在提示词契约中明确约束不可逆提交操作独立调用；可编程拦截钩子如后续需要另立 Spec。
- **对同一页面 DOM 使用 `Promise.all` 并发执行多步操作**。
- **动作失败后的自动 DOM 回滚**（浏览器副作用不可逆，批次中止后只如实汇报已完成与剩余步骤）。
- **修改 `@page-agent/page-controller` 外部包源码**。

## 用户故事与验收标准

1. **作为 AI Agent，我希望一次调用 `action: 'batch'` 顺序填写同屏多个独立字段，以便把多轮 LLM 往返压缩为 1 轮。**
   - 验收：传入 3 个独立 `fill` 步骤（默认 `settlePolicy: 'smart'`），3 个输入框均正确写入且各自触发 `input → change → blur`；仅在批末构建一次 A11y 树并推进 `rev` 一次（`rev` 仅 `+1`，`baseRev` 指向批次前已发布快照）；返回 JSON 含顶层快照字段及 `batch: { status: 'completed', completedCount: 3, totalSteps: 3, ... }`，外层无 `isError`（事件桥 `success: true`）。
2. **作为 AI Agent，我希望批内某步或批末等待期间遇阻时立即停止并收到准确状态、快照与错误码，以便安全恢复。**
   - 验收：
     - 目标失效：第 2 步的 `#ref` 在第 1 步执行后被移除或脱离文档时，第 2 步报错 `REF_NOT_PRESENTED`，第 3 步不执行；外层 `isError: true` + `errorCode: 'REF_NOT_PRESENTED'` + 非空 `error` 字符串（事件桥 `success: false`），且 `content` 同时保留最新整页状态（`kind: 'full'`）与 `batch: { status: 'partial', completedCount: 1, failedStep: { id: ..., ... }, remainingStepIds: [...] }`。
     - 语义防呆：第 2 步提供 `expect: { role: 'textbox', name: '实例名称' }`，但同 DOM 节点被虚拟列表复用后名称变为“磁盘名称”时，第 2 步在写值前被无 ref 分配副作用的语义辅助拦截（错误码 `STEP_EXPECTATION_MISMATCH`），不改写 DOM，不增加 `refAllocator` 分配计数，第 3 步不执行。
     - 节点级页面阻塞检测：新增模态弹窗节点或新增表单校验错误节点（含与已有错误同文案的不同节点、原隐藏节点重新出现）时立即中止；同一已可见旧节点仅修改文本不误停；URL 变更时立即中止；**最后一步在批末 `settle()` 期间**才出现上述中断或取消时同样降级为 `partial` / `cancelled`，不误报 `completed`。
3. **作为宿主集成方，我希望批次执行具备全局会话隔离、双入口等价校验、取消响应与页面级互斥，不会串话或交错改写页面。**
   - 验收：
     - `browserState` / 动作响应包含 `sessionId`；调用 `resetSession()` 或同毫秒重调 `registerPageAgentTool()` 后 `sessionId` 均唯一且不复用；携带旧 `sessionId` 或过期 `expectedRev` 的 `batch`（含两个携带相同 `expectedRev` 的并发排队批次中的后者）在获取互斥锁后、执行任何 DOM 操作前被拒绝（`STALE_BATCH_CONTEXT`），零副作用且不推进 `rev`。
     - 同一非法 `batch` 入参经 `registerTool.execute` 与 `PAGE_AGENT_TOOL_CALL_EVENT` 两条入口调用时，均零副作用返回一致的 `INVALID_BATCH_INPUT` 错误。
     - 批次执行过程中收到 `endTurn()`、`resetSession()` 或重新 `registerPageAgentTool()`，当前步之后不再执行后续步骤，返回 `SESSION_RESET` / `status: 'cancelled'`，且不向新会话写入状态缓存；重注册期间新旧实例共享同一页面互斥锁，不会并发交错写 DOM。
     - 同一页面并发发起写操作、读状态或独立 `executeJavascript` 时，均经页面共享协调器串行排队，互不交错改写 DOM 或污染请求追踪。
4. **作为安全与隐私守护者，我希望批量执行结果、语义校验报错与错误信息绝不泄露密码或敏感输入原文。**
   - 验收：批次中包含向 `type="password"` 或敏感 `autocomplete` 输入框的 `fill` 步骤或指向敏感控件（含敏感名称引用链）的 `expect` 校验，无论正常完成、校验不匹配还是中途报错，返回 JSON 的 `batch.steps`、`failedStep.message`、顶层 `error` 与 `content` 均不包含输入密码原文或敏感控件原始值。
5. **作为最终用户，我希望显式开启 `executionMode: 'fast'` 后页面操作极快且完整兼容主流框架与事件模型，同时保留 `simulated` 回退。**
   - 验收：
     - `executionMode: 'fast'`（显式开启）下，`click` 派发完整进入/按下/抬起/点击序列并解析中心点内部子节点；`fill`（含 `input` / `textarea` / `contenteditable` / `readOnly` / Shadow DOM）与 `select` 不引入 400~700ms 的光标/点击硬编码等待；纯 DOM 派发耗时 `< 50ms`；既有 `fill.test.ts`、`select.test.ts`、`tool-config.test.ts` 用例 100% 通过。
     - `fast` 模式下：点击后在 DOM 静默窗口内发起的请求、以及展示 `[aria-busy="true"]` / `[role="progressbar"]` 加载指示期间延迟 300ms 才发起的请求均被 `settle()` 捕获；`executionMode: 'simulated'` 下保留原有 `@page-agent/page-controller` 路径与历史 `action-settle.test.ts` 300ms 用例回归。
     - `getPageAgentToolConfig` / `setPageAgentToolConfig`（对象 `merge`、`replace` 与函数式 patch）均正确读写并校验 `executionMode` 与 `maxStepsPerBatch`。
6. **作为长批次调用方，我希望请求追踪、超时预算与跨包导航边界可靠，不会中途静默丢追踪、突破超时预算或把导航误报为全部成功。**
   - 验收：
     - 批次总运行超过 10 秒时，后续步骤的 `beginAction()` / `settle()` 仍能正确追踪并等待该步发起的 `fetch` / XHR，不被旧的 10 秒清理定时器误清空。
     - 批次总时间预算 `timeoutMs`（默认 20 秒）折算为绝对 `deadlineMs` 并贯穿传入 `settle()` 的登记等待、请求/加载指示轮询与 DOM 静默等待；网络阶段耗尽预算后不得再继续等待 DOM 静默窗，立即停止并返回 `batch.status === 'timeout'`（外层 `isError: true`、`errorCode: 'BATCH_TIMEOUT'`）及已完成步骤。
     - `webmcp-cli` 的 `cdp-adapter` 在执行 `action: 'batch'` 期间因导航销毁上下文时，返回明确标识导航中断的结果（`success: false, navigatedMidBatch: true`），不再返回笼统的“执行完成”。

## 非功能要求

- **向后兼容**：现有所有单步 `action` 的入参格式与顶层响应字段保持 100% 兼容（`sessionId` 为新增可选顶层字段，`batch` 仅在 `action: 'batch'` 时出现）。
- **性能目标**：
  - `executionMode: 'fast'` 下，在固定静态表单基准页上采样 10 次，纯 DOM 交互派发（不含业务接口与 `settle` 等待）P95 `< 50ms`；
  - 5 个独立静态 `fill` 合并为 1 个 `batch`（默认 `settlePolicy: 'smart'`、无网络请求）在浏览器环境下 P95 总执行耗时 `< 350ms`。
- **安全与限额**：
  - 单批步骤数受 `maxStepsPerBatch` 限制（默认 20，硬上限 50），拒绝嵌套 `batch` 与 `executeJavascript`；
  - 所有步骤回执、外层 `error` 与语义校验错误严禁回显用户输入 `text` 原文或敏感控件原值。

## 完成定义

- [x] `requirements.md` / `design.md` / `tasks.md` 已齐（当前状态：已交付）
- [x] 对应自动化测试已在 `tasks.md` 列出并实现（覆盖 P1 批处理、P2 高速通道、页面级互斥与重注册失效、双入口等价校验、节点身份中断检测、无副作用语义校验、敏感脱敏、请求追踪作用域、跨包导航处理）
- [x] 文档与实现一致性核对完成：回写 `docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/page-tools/page-agent-prompt.md` 及关联既有 Spec，并重新构建同步 `packages/next-wxt/public/vendor/runtime.js`
- [x] 回归、基准实机验证与 `pr-gate` 校验通过

## agy 意见核实后的补充验收

- 普通单次完整/轻量 settle 的登记、请求/加载指示轮询和DOM静默共用最多2000ms，并受整批绝对deadline约束；单次上限先到时只返回waitResult，整批仍有预算则不误报BATCH_TIMEOUT。只在整批deadline耗尽时判timeout。
- 每步执行了等待且仍有未完成请求/可见加载指示时，在BatchStepReport.waitResult保留说明；顶层BrowserStateSnapshot.waitResult保留最近一次等待说明。批末等待落定则清除顶层旧说明，历史逐步说明保留。
- 已识别的REF_NOT_PRESENTED/STEP_EXPECTATION_MISMATCH或首个终止原因不被后续非取消检查点覆盖；会话取消优先于所有已有结果，仍禁止新缓存发布。
- 跳过不可注册的modelContext不推进注册代次。锁外INVALID_BATCH_INPUT也包含当前url/rev/sessionId且不推进rev。
- expect只读投影的blacklist解析覆盖来源自身与开放ShadowRoot；来源已剪枝时无可呈现语义，不回退其原始role/name。

只读投影以serializer实际呈现的精确ref目标为准：来源仍存在但合并后的目标被剪枝时，也返回空role/name，禁止回退原始名称让expect误通过。

### 批内等待和呈现校验边界

- 高频轮询只读取消、时间、URL 和已记录的中断原因。页面发生相关变更或到达步骤边界时检查弹窗与启用的错误检测，共用开放 ShadowRoot 列表。
- 普通等待同一请求从首次参与等待起最多阻塞 2 秒（`ready` 使用整批剩余 deadline）。超时后仍报告未完成请求，后续步骤继续等待新请求和可见加载指示，整批 deadline 仍然生效。
- expect 从来源向上检查至 document.body 之前（根本身与正式构树一样不参与剪枝），按组合树祖先校验隐藏态与黑名单，复用当前样式规则并限制匹配范围，避免返回已剪枝目标的原始语义。hover、scroll 与单步一致，允许查看禁用控件，click、fill、select 拒绝禁用目标。

### 架构评审后的兼容约定

单步和批处理都默认 simulated，显式指定 fast 才启用高速路径。fast 点击及 hover 的指针事件模拟主鼠标，pointerId 为 1。executeJavascript 按语法选择表达式或函数体，只执行一次。从实际执行起限时 30 秒，超时返回 isError 和 error，事件桥返回 success=false 并保留完整 result，随后释放队列。计时器不能抢占同步死循环或撤销脚本已启动的异步副作用。跳过注册不覆盖配置，clipboard 不清理其他动作的高亮。

加载指示仅跟踪动作后新出现或状态变化的可见 aria-busy 与不定进度条。初始常驻指示和带 aria-valuenow 的确定进度条不阻塞。同一节点在批内普通等待最多阻塞 2 秒（`ready` 使用整批剩余 deadline），超时仍提示。弹窗监听初始化收集开放根，变更时仅对新增子树补挂，合并高频刷新，步骤边界同步检查。

批处理复用单步动作反馈，整批汇总页面提示与写请求。目标来自同源 iframe 时检查文档是否仍有效，fast 光标使用外层坐标。expect 的名称过滤范围与快照一致，包括外部 label 内的黑名单节点。

同源 iframe 中的步骤若带 expect，须检查各层 iframe、其文档 body 和外部祖先的可见性及快照黑名单。目标已被剪枝时返回 STEP_EXPECTATION_MISMATCH，不派发该步。

提供 `expect` 时只能包含 `role`、`name`，至少提供一项，每项必须含非空白字符。带 `expect` 的 `scroll` 必须指定 `index`。不满足时两个入口均在入队前返回 `INVALID_BATCH_INPUT`，不执行任何步骤。

### PR #590 回归约束

- 快照采集异常不得吞掉已执行步骤。返回错误与 batch 回执，标记快照不可用，调用者须重新获取状态。
- 同源 iframe 内新增错误或弹窗也能中断批处理。空 alert 不算已有错误。确定进度条即使标记 busy 也不阻塞；旧指示隐藏再出现后参与等待。
- 快速点击保留 SVG 子目标，填写和选择聚焦后重新校验；hover 的 enter 不跨 ShadowRoot。滚轮兜底不等不存在的原生滚动，批内方向滚动只定位一次，超时返回后不得继续滚动。
- CLI 的 page-agent-tool 调用日志不落盘输入、返回正文或异常文本。直接 CDP 导航与适配器一致，批次中途导航按未确认处理。MCP 返回外层错误标记并保留原始回执。
- 内置 polyfill 仅在 SDK 工具注册期间为其保留 page-agent-tool 名称，其他声明式表单仍可注册。无关属性变更不触发全页扫描。

- 排队期间独立计时，会话已失效时优先返回 SESSION_RESET，其他情况到期返回 BATCH_TIMEOUT（仅附 url、rev、sessionId，无快照和 batch），不释放前序锁，过期任务永久跳过。若获锁回调先运行，按会话、限额、上下文、截止时间顺序校验，前序任务推进 rev 时可先返回 STALE_BATCH_CONTEXT。
- 直接 CDP 的 batch 失败时保留标准输出回执并以非零状态退出。
- 内置 polyfill 在外层 fieldset 禁用或恢复时刷新后代表单。

- WXT 桥在发出 page-agent-tool 请求时将响应截止时间写入可选 dispatchDeadlineMs（Unix 毫秒）。SDK 获锁时拒绝已过期的单步操作，批次取该时间与自身截止时间的较早者。已启动的单步脚本仍按原有规则执行，无法撤销副作用。WXT 与 CDP 均为批次失败回执设置退出码 1。

- CDP 和 WXT 的 page-agent-tool 批次及独立脚本返回失败时退出 1，WXT run 的异常日志不记录输入和异常栈。
- 脚本调用持锁期间，同页 page-agent-tool-call 事件（clipboard 除外）立即拒绝，避免脚本等待自己释放锁。调用超时后事件可重新入队，脚本异步副作用可能仍在继续。直接注册入口继续排队。批内原生滚动与滚轮均在实际派发后计数。批末等待失败返回部分回执，保留步骤和首个错误，快照不可用时标记 snapshotUnavailable。

- SDK 注册期间暂时隐藏同名声明式表单，注销后恢复。独立脚本语法错误、抛错、拒绝及缺少脚本均返回 isError 和 error，CDP 与 WXT 退出 1。

### 与主线整页跳转及 Native Messaging 的合并约束

- 单步继续遵循 REQ-20261223 的整页跳转等待（最多 8 秒）与 pagehide 中止机制；batch 仍遵循自身绝对 deadline，不在观察到整页跳转后继续派发旧页面步骤。尚未切换时返回 partial / navigation_pending；页面离开时立即返回 BATCH_INTERRUPTED，未获完整回执的剩余步骤状态未知，不返回旧页面快照。
- 页面离开后的旧调用不得在 bfcache 恢复后继续派发动作或覆盖新缓存。WXT 的响应截止时间迁入 HostConnection，保留按会话与目标 Tab 的新桥接行为。
- 工具结果只陈述已确认事实与未知范围；操作策略写入 prompt / Skill。

### 依赖就绪屏障（补充验收）

- 已知下一步依赖前置动作的网络/加载更新且沿用同一已呈现 ref 时，调用方可在前置步指定 `settle: 'ready'`。等待动作期间可观测的请求与新增/激活的可见加载指示全部落定并达到 DOM 静默，使用整批剩余 deadline，不受普通 2 秒单次上限约束。未落定至整批截止则返回 timeout，保留已派发回执、后续步不得执行；会话取消/跳转优先中断。无信号的任意迟发副作用无法保证，须分段、重新读取并核实业务就绪；不把等待完成或派发计数等同业务成功。
- 同一 enabled 下拉保留同名旧选项，模拟 >2 秒请求/加载、成功刷新和永不刷新；断言仅刷新后写入新值、超时或取消零后续写入、partial/timeout 现场可读回恢复。普通 smart/each/after 保持既有单次上限及兼容行为。
