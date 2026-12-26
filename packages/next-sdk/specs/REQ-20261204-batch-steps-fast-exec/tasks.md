# Tasks：PageAgentTool 顺序批处理（batch）与高速执行通道（fast mode）

> 用户已授权实施。Tasks 1–7 已完成开发与运行验收，四轮独立严格审查的问题均已由主线程修复并交回复验通过。

## 任务列表

- [x] Task 1：运行期配置全路径扩展、包导出与高速执行通道（P2 基础）
  - 输入：`packages/next-sdk/page-tools/tool-config.ts`、`packages/next-sdk/page-tools/utils/dom.ts`、`packages/next-sdk/page-tools/handlers/{click,fill,select}.ts`、`packages/next-sdk/{index,runtime}.ts`、`packages/next-sdk/page-tools/constants.ts`
  - 产物：
    - `tool-config.ts` 逐项更新 `PageAgentToolConfig`、`PageAgentToolConfigPatch`、`DEFAULT_PAGE_AGENT_TOOL_CONFIG`、`getPageAgentToolConfig`、`resolvePatch`、`resolveFunctionPatch`，新增并校验 `executionMode`（`'fast' | 'simulated'`，默认 `'simulated'`）与 `maxStepsPerBatch`（默认 `20`，硬上限 `50`，非法值抛 `TypeError` / `RangeError`）
    - `packages/next-sdk/index.ts` 导出 `PageAgentExecutionMode`（`runtime.ts` 与 `page-tools/constants.ts` 经核对保持既有导出集合，不新增顶层符号）
    - 新增 `packages/next-sdk/page-tools/utils/fast-actions.ts`（`fastClickElement` / `fastFillElement` / `fastSelectOptionElement`）：`fastClickElement` 区分点击落点 `hitTarget`、进入事件路径 `enterPath` 与聚焦目标 `focusTarget`（沿 `composedParent` 补齐 `pointerenter`/`mouseenter`、聚焦最近适用可聚焦控件、保持原生 `hitTarget.click()` 冒泡，并校验连接态与禁用态），零动画硬等待；`fastFillElement`/`fastSelectOptionElement` 保留完整框架事件顺序（`input → change → blur`、`composed: true`、Shadow DOM、原生 value setter、`contenteditable`、`readOnly`、`disabled`）与非阻塞视觉事件
    - 抽离 `handlers/{click,fill,select,scroll,hover}.ts` 纯动作原语 `perform*`，按 `executionMode` 分发到 `fast` 或 `simulated`
  - [x] 测试：
    - `packages/next-sdk/test/page-tools/tool-config.test.ts`：覆盖 `executionMode`/`maxStepsPerBatch` 默认值、对象 `merge`、`replace`、函数式 patch 保留值、非法模式/越界限额抛错与包根 `index.ts` 类型消费
    - `packages/next-sdk/test/page-tools/fast-actions.test.ts`：覆盖 `fast` 模式下 `<button><span>保存</span></button>` 命中内部 `span` 时父 `<button>` 收到 `pointerenter`/`mouseenter`、`document.activeElement` 为父 `<button>` 且 `event.target` 为 `span` 并触发父点击回调、Shadow DOM 点击与禁用态拒绝、`fill`/`select` 零硬等待与框架事件顺序、`contenteditable`、`readOnly`、`simulated` 回退，并回归 `fill.test.ts`、`select.test.ts`

- [x] Task 2：请求追踪作用域重构、可见加载指示感知与节点身份级中断检测（底座加固）
  - 输入：`packages/next-sdk/page-tools/utils/network.ts`、`packages/next-sdk/page-tools/utils/dom.ts`、`packages/next-sdk/test/page-tools/action-settle.test.ts`
  - 产物：
    - `utils/network.ts` 重构 `beginAction()` 支持选项对象（`maxWaitMs` / `deadlineMs` / `settleTime` / `domTimeout` / `abandonMs` / `isCancelled`）、`touch()` 与幂等 `dispose()`，兼容既有数字参数签名，解除 10 秒 `ABANDONED_ACTION_MS` 对合法长批次的误清理；将绝对 `deadlineMs` 贯穿传入登记等待、网络/加载指示轮询与 DOM 静默等待，网络阶段耗尽预算后直接跳过 DOM 静默等待
    - `waitForRequests()` 增强感知页面可见加载指示（`[aria-busy="true"]` / `[role="progressbar"]`），在剩余预算内等待其消失或期间新发起请求落定；`waitForDomSettled()` 支持 `shouldStop` 快速退出
    - `utils/dom.ts` 新增 `detectPageDialogElements()` / `detectValidationErrorElements()`（返回元素身份与展示数据，供既有文本函数与 `batch` 节点差集及可见态转换监听复用）
  - [x] 测试：`packages/next-sdk/test/page-tools/action-settle.test.ts`（保留 `executionMode: 'simulated'` 下原 300ms 延迟请求回归用例；新增 `fast` 模式下 DOM 静默窗内延迟请求、可见加载指示期间 300ms 后发请求、超过 10s 长批次追踪不丢失、网络阶段耗尽绝对 `deadlineMs` 预算后不再等待 DOM 静默窗、`isCancelled` 快速退出、同精度区间 `preActionHrefs` 抵消用例）

- [x] Task 3：无副作用单节点语义辅助、页面共享协调器与统一契约校验（P1 隔离与契约）
  - 输入：`packages/next-sdk/page-tools/a11y/vnode.ts`、`packages/next-sdk/page-tools/schema.ts`、`packages/next-sdk/page-tools/context.ts`、`packages/next-sdk/page-tools/page-agent-tool.ts`、`packages/next-sdk/page-tools/page-agent-tool-event.ts`、`packages/next-sdk/index.ts`
  - 产物：
    - `a11y/vnode.ts` 新增无 ref 分配副作用的 `inspectElementA11ySemantics()` / 呈现投影 `inspectPresentedRefSemantics()`，与 `buildVNode` 共用角色、规则名与脱敏安全名称计算
    - 新增 `packages/next-sdk/page-tools/utils/execution-coordinator.ts`（挂在 `window.__pageAgentExecutionCoordinator`）：页面共享串行互斥队列（覆盖写动作、`batch`、`browserState`、`searchTree` 与独立 `executeJavascript`，仅 `clipboard` 免锁）、全局注册代次（重注册立即使旧实例在途/排队调用失效）与防撞 `sessionId` 生成器
    - `schema.ts` 固定可序列化 `z.discriminatedUnion` 的 `batchStepSchema`，并实现锁外结构校验 `validateBatchInputStructure()`，配合锁内上下文与动态限额核验构成双入口统一运行时校验
    - `context.ts` 新增 5 个错误码、`BatchExecutionSummary` / `BatchStepReport`、`BrowserStateSnapshot.sessionId` / `batch` 及严格按映射表构造 MCP 外壳（`isError` / `error` / `errorCode` + 保留快照与 `batch`）的辅助函数，并同步 `index.ts` 导出
    - `page-agent-tool.ts` 与 `page-agent-tool-event.ts` 接入共享协调器、统一入口校验与外壳透传
  - [x] 测试：
    - `packages/next-sdk/test/page-tools/page-agent-tool-batch-guard.test.ts`：覆盖 `zodToJsonSchema(inputSchema)` 产出结构、`registerTool.execute` 与 `PAGE_AGENT_TOOL_CALL_EVENT` 双入口对非法批次产出一致 `INVALID_BATCH_INPUT`、`STALE_BATCH_CONTEXT` 零副作用拒绝、**两个携带相同 `expectedRev` 的批次并发排队时前者推进 `rev` 而后者获锁后零副作用返回 `STALE_BATCH_CONTEXT` 且不执行动作**、排队期间修改 `maxStepsPerBatch` 生效拦截、运行中重注册使旧执行失效且不交错、同毫秒重注册与多副本 `sessionId` 唯一、`batch` 与修改 DOM/发请求的独立 `executeJavascript` 串行互斥、事件桥与 `getBuiltinMcpTools` 透传 `partial`/`timeout`/`cancelled` 的 `isError`/`success: false` 与完整快照回执
    - `packages/next-sdk/test/page-tools/a11y/inspect-semantics.test.ts`：覆盖自定义 role/name、白名单、动态语义变化、敏感引用链不泄漏、调用前后 `refAllocator` 计数器严格不变

- [x] Task 4：实现 `handleBatch` 顺序批处理编排（P1 核心）
  - 输入：Task 1–3 产物、`packages/next-sdk/page-tools/page-state-cache.ts`
  - 产物：
    - 新增 `packages/next-sdk/page-tools/handlers/batch.ts`：锁内上下文/限额核验、顺序执行、4 处检查点复核（每步前、每次 `await` 后、批末 `settle` 后发布前、`withGenerationGuard` 内）、节点身份差集 + 覆盖 `document.body` 与开放 `ShadowRoot`（含动态新增 open `ShadowRoot` 发现与 `finally` 统一 `disconnect()`）的 `MutationObserver` 可见态转换监听、同一绝对 `deadlineMs` 贯穿所有等待阶段、分级 `settlePolicy`（`smart` / `endOnly` / `each` + 单步 `settle` 覆盖）、批末单次快照发布、不可取消动作安全收尾与锁释放、严格脱敏回执（不回显 `text` 与敏感节点名）
    - `page-agent-tool.ts` 接入 `case 'batch'` 分发
  - [x] 测试：`packages/next-sdk/test/page-tools/batch.test.ts`（覆盖静态表单批填、`rev`/`baseRev` 单次递增不破坏 Diff 链、`smart`/`endOnly`/`each` 与单步 `settle: 'after'`、中途 `#ref` 失效 `partial` + `isError: true`、`expect` 虚拟列表复用拦截、同文案不同校验错误节点检出、旧弹窗仅改文案不误停、**已有可见弹窗在单次 `settle` 等待期内（分别覆盖 light DOM、开放 `ShadowRoot` 内由 `class`/`style` 或 `data-state` 属性控制的显隐切换、动态新增开放 `ShadowRoot` 内弹窗/校验错误，以及 `[aria-invalid="true"]` / `[role="alert"]` 退出匹配后重新匹配）先隐藏后以同一节点重现被准确检出中断**、URL 变更中断、**最后一步在批末 `settle` 期间触发弹窗/校验错误/URL 变更/取消仍降级不误报 `completed`**、`endTurn()`/`resetSession()`/重注册取消不污染新会话、单步或批内网络阶段耗尽绝对 `deadlineMs` 后不再等待 DOM 静默窗并返回 `BATCH_TIMEOUT`、密码与敏感引用链全路径脱敏断言）

- [x] Task 5：跨包导航边界适配与扩展构建产物同步
  - 输入：`packages/webmcp-cli/src/adapters/cdp-adapter.ts`、`packages/next-wxt/entrypoints/sidepanel/mcpServer.ts`、`packages/next-wxt/public/vendor/runtime.js`
  - 产物：
    - `cdp-adapter.ts` 在 `action === 'batch'` 触发导航导致上下文销毁时返回 `{ success: false, navigatedMidBatch: true, navigatedTo, message }`，不再笼统返回“执行完成”
    - 核验 `next-wxt` 侧 `mcpServer.ts` 对 `batch` schema 与部分失败返回值的透传，重新构建 `next-sdk` 并同步更新 `packages/next-wxt/public/vendor/runtime.js`
  - [x] 测试：
    - `packages/webmcp-cli/test/` 新增 `batch` 中途导航返回 `navigatedMidBatch: true` 断言用例
    - `packages/next-wxt/test/`（或现有桥接单测）补充 `batch` 参数与 `partial` 返回值透传断言

- [x] Task 6：工具提示词、用户文档、Skill 与既有 Spec 一致性回写
  - 输入：Task 1–5 最终实现
  - 产物：
    - `packages/next-sdk/page-tools/page-agent-prompt.md`：补充 `batch` 契约、按级联依赖分段原则、禁止盲猜未渲染 `#N`、高危提交动作独立调用规则
    - `docs/webmcp-sdk/page-agent-tool.md`：补充 `action: 'batch'`、`executionMode`、`maxStepsPerBatch`、`sessionId`、等待契约与错误码/外壳映射说明
    - `packages/next-sdk/skills/page-agent/SKILL.md`：同步新增 API、配置项与批量行为摘要
    - 回写关联既有 Spec（`REQ-20261126-action-request-settle`、`REQ-20261123-stable-ref-diff`），并将本 Spec `requirements.md` 元信息状态更新为「已交付」
  - [x] 测试：`packages/next-sdk/test/page-tools/page-agent-tool-description.test.ts` 回归通过

- [x] Task 7：全量回归与可复现浏览器性能基线验证
  - 前置：执行 `pnpm build` 完成产物构建；启动本地基准页面（包含 5 字段静态表单、2 级联下拉与 1 个展示 `aria-busy="true"` 并在 300ms 后发请求的按钮）及浏览器测试环境（Vitest browser 或 `webmcp-cli` 连接本地 Chrome CDP `127.0.0.1:9222`）
  - 命令与采样方法：
    - 分别在 ① 单步 `simulated`、② 单步 `fast`、③ `batch(settlePolicy: 'smart') + fast` 三种配置下，先预热 2 次再连续采样 10 次；
    - 用 `performance.now()` 独立记录浏览器侧纯 DOM 派发耗时（验证 P95 `< 50ms`）与 5 字段表单整体执行耗时（验证 `batch + fast` P95 `< 350ms`），并核对所有字段最终值与 `rev` 递增正确性
  - 产物：在 PR 说明或测试日志中附 3 组模式的 P50/P95 耗时对照表与成功率结论

## 依赖顺序

1 → 2 → 3 → 4 → 5 → 6 → 7

## 验收命令

```bash
# 1. 单元测试与跨包单测
pnpm -F @opentiny/next-sdk test
pnpm -F @opentiny/webmcp-cli test
pnpm -F @opentiny/next-wxt test

# 2. 全量构建（含 runtime IIFE）
pnpm build

# 3. 本地 PR Gate 校验（需传入符合约定式规范的标题与变更文件清单）
git diff --name-only origin/dev...HEAD > /tmp/pr-changed-files.txt
node .github/scripts/pr-gate.mjs \
  --title "feat(next-sdk): support batch steps and fast execution mode" \
  --changed-files-file /tmp/pr-changed-files.txt
```

## 本次验收记录（2026-12-04）

- SDK：566 测试通过；CLI：96 测试通过（沙箱外）；WXT：29 测试通过。
- `pnpm build`、包根 `test/batch-types-consumer.ts` 独立 tsc 消费与 PR Gate 通过；runtime IIFE 已同步 WXT。
- 真实 Chromium 完整 9 项及后续 Shadow enter / 公开 API 隔离定向复验通过。每模式预热 2 次 + 10 样本：五字段 simulated P50/P95 4465.0/4559.1ms，fast 923.1/928.3ms，batch + fast 186.5/189.3ms；单字段纯 DOM 0.0/0.1ms。均 10/10，满足 <350ms / <50ms 目标。
- 浏览器基准：`packages/webmcp-cli/test/batch-fast.e2e.test.ts`；复用共享 Chromium，先构建 SDK runtime，设置 CHROME_PATH 后从仓库根目录执行 `pnpm --dir packages/webmcp-cli exec vitest run --config vitest.e2e.config.ts test/batch-fast.e2e.test.ts`。基准页含五字段、级联下拉与加载指示，逐次校验最终值/rev。
- standalone tsc：在 next-sdk 运行 `pnpm exec tsc --noEmit --skipLibCheck --strictNullChecks --types vite/client --module ESNext --moduleResolution Bundler --target ES2022 --lib ES2022,DOM test/batch-types-consumer.ts`。
- SDK jsdom 中第三方 polyfill 的 teardown ShadowRoot 日志与 canvas 未实现日志不影响断言结果；UIEvent.view 的 Vitest 全局代理兼容仅在测试夹具中处理，真实浏览器验证原生 view/事件/焦点。

## 独立严格审查结论

第1–4轮由独立只读审查线程执行。实机发现的滚动动画尾包、呈现ref语义与Static-Lift、透明加载指示、短文案/嵌套错误身份检测、Shadow host重复enter、公开只读构树污染会话映射均已补中文复现并修复，逐项交回原探测复验。第四轮确认无新增实现问题，公开构树和直接searchTree两种会话隔离场景均通过；该轮快照独立定向56/56、SDK全量553/553。CLI96/96、WXT29/29；SDK/CLI构建、包根tsc、PR Gate、runtime字节同步与git diff --check通过。所有相关既有Spec与用户文档已对照最终实现回写，无剩余本次待办。

## agy 检视有效意见修复（Bug，先复现后修复）

- [x] F001：恢复单次2秒等待与整批deadline双重预算，保留逐步/最终waitResult，覆盖长请求与常驻加载指示。
- [x] F002：首个已识别步骤故障不被后续超时/页面中断覆盖；会话取消始终最高优先级。
- [x] F003：跳过注册时不递增注册代次，不使旧工具失效。
- [x] F004：锁外结构错误附当前url/rev/sessionId且不推进rev，双入口一致。
- [x] F005：只读投影blacklist穿透开放ShadowRoot并识别来源自身，剪枝后不回退原始语义。
- [x] F006：修正索引状态、配置JSDoc及batch JSON Schema说明（文案/注释豁免独立Spec）。
- [x] 包级全量、类型消费、构建/注入产物同步、真实浏览器验证和PR Gate。

### agy 修复最终验证

6条意见的有效部分均已核实修复，含来源保留/目标剪枝的F005补充边界。最终SDK全量566/566、CLI96/96、WXT29/29；真实Chromium完整11/11、独立定向31/31及慢HTTP/级联/滚动4/4、包根tsc、SDK/CLI构建、runtime字节同步与diffcheck通过。慢HTTP在3秒批次预算内约2037ms completed并返回逐步/顶层waitResult；新的同基准五字段batch P95为190.2ms，纯DOM派发P95为0.1ms（各10/10），仍满足目标。

F002为受控deadline/调度边界复现，不宣称已自然真实时钟复现。修复约定首个故障锁定且取消最高优先。F006文案/注释修正豁免独立新Spec；所有行为修复均附中文复现测试并回写本Spec。

- [x] 复验架构检视中的空闲轮询、慢请求跨步骤等待、祖先剪枝、禁用控件与局部语义查询。

- [x] 验证静态与动态进度条、增量 ShadowRoot、脚本超时释放锁、默认模式和指针兼容、跳过注册与剪贴板隔离。

### 合并 dev 后的兼容性验证

- [x] 验证批末复用完整等待时的提示、多选下拉框文字优先、外部标签黑名单、同源 iframe 移除及 fast 坐标与输入框原型。用例位于 `test/page-tools/batch.test.ts` 和 `test/page-tools/fast-actions.test.ts`。

- [x] 验证嵌套同源 iframe 隐藏、外层黑名单和可见对照组。验证在仅构建 CLI 后运行 pnpm test:browser 会生成最新 runtime 并执行两套 E2E。
- [x] 覆盖空对象、空白字段、未知字段和无编号滚动断言的双入口零副作用校验。

- [x] PR #590 复验快照失败、滚动预算、SVG、焦点切换、同源 frame、等待、表单注册与 CLI 日志及导航。运行 SDK、CLI、WXT 全量单测与真实浏览器测试。
- [x] 回归持锁超时与后续队列、外层 fieldset、CLI 失败退出及主线程卡顿后的滚动位置。

- [x] 验证 WXT 截止时间传递、过期任务跳过及批次失败退出码。

- [x] 回归脚本超时退出码和 WXT 错误日志。

- [x] 验证同名表单接管与恢复、脚本抛错回执及退出码。

### 主线合并回归（2026-12-26）
- [x] 验证未切换整页跳转停止后续批动作、页面离开后不再写旧页；验证原单步导航行为。
- [x] 迁移 HostConnection 截止时间回归；验证 CLI 批失败退出码、原生桥接和 SDK/CLI/WXT 构建。

本地 macOS 合并基线 `9920659e` 验证：SDK 805/805，CLI 222 通过、17 跳过，WXT 35/35；旧浏览器全套 53 通过、5 跳过（bfcache 关闭组不适用），新增真实慢整页导航 1/1 定向通过；SDK/CLI/WXT 构建完成，runtime 与 vendor 字节一致，PR Gate 通过。真实中复杂业务场景的 Agent 成功率及耗时对照仍待后续评测。

### 依赖就绪屏障补充

- [x] 先添加真实 Chromium 复现（同节点同名旧选项延迟刷新，以及未刷新/取消不执行下游），再实现 ready 等待与 timeout/cancel 回执。`batch-fast.e2e.test.ts` 新增 6 项（3.5 秒独立 fetch、2.5 秒独立加载指示、截止、reset、同文档跳转、pagehide 生命周期信号），全部验证旧选项零写入。SDK `batch.test.ts` 另验证前序已耗尽普通等待的活动与持续 DOM 变更；`page-agent-tool-batch-guard.test.ts` 验证脚本超时后晚到副作用不能误报成功。
- [x] 同步用户文档、提示词、Skill、相关 Spec，构建并同步 runtime vendor；SDK/CLI/WXT 单测、独立 tsc、SDK/CLI build、PR Gate、专项真实 Chromium 回归通过。全量 Browser 与中等复杂业务场景 benchmark 在合并候选中独立验证。
