---
name: next-sdk-page-agent
description: >-
  @opentiny/next-sdk 的 page-agent-tool / a11y / registerPageAgentTool 相关开发。
  在修改 page-tools、无障碍配置、console-cloud 预设、runtime 注入时使用。
---

# next-sdk Page Agent Skill

## 动手前（硬门禁）

先遵守根 [`AGENTS.md`](../../../../AGENTS.md)「任务分流」。修改下列任一内容前，**必须**先创建或更新 `packages/next-sdk/specs/REQ-YYYYMMDD-slug/`（仅当用户明确豁免时可例外）：

- 公开 API / 类型（含 `A11yRoleRule`、`A11yConfig`、`PageAgentToolOptions` 等）
- `consoleCloudPageAgentToolOptions` 或其他默认/预设行为
- 无障碍树构建、剪枝、Static-Lift、序列化语义
- 需要更新 `docs/webmcp-sdk/page-agent-tool.md` 的行为说明

近期示例：[`specs/REQ-20261123-stable-ref-diff/`](../../specs/REQ-20261123-stable-ref-diff/)、[`specs/REQ-20260904-contenteditable-a11y-ref/`](../../specs/REQ-20260904-contenteditable-a11y-ref/)、[`specs/REQ-20260903-mask-cursor-lifecycle/`](../../specs/REQ-20260903-mask-cursor-lifecycle/)。

拿不准是否琐碎 → **先问用户**，不要默认开写。

## 何时使用

- 改 `packages/next-sdk/page-tools/**`
- 注册或配置 `registerPageAgentTool`
- 调整 `a11yConfig`、站点预设 `consoleCloudPageAgentToolOptions`
- 改 `runtime.ts` 挂载的 page-agent API

权威长文：[docs/webmcp-sdk/page-agent-tool.md](../../../../docs/webmcp-sdk/page-agent-tool.md)

## 入口

| 入口 | 用途 |
|---|---|
| `index.ts` | 完整浏览器侧导出 |
| `core.ts` | 无 DOM 精简入口（不含完整 page-agent API） |
| `runtime.ts` | CDN/IIFE：挂 API，**不**自动 `registerPageAgentTool` |

## 关键 API（符号级）

```ts
import {
  registerPageAgentTool,
  getPageAgentToolConfig,
  setPageAgentToolConfig,
  defineA11yConfig,
  consoleCloudPageAgentToolOptions,
  isConsoleCloudHost,
  buildA11yTree,
  searchA11yTree,
  PAGE_AGENT_TOOL_CALL_EVENT,
  PAGE_AGENT_TOOL_RESULT_EVENT,
} from '@opentiny/next-sdk'
```

- `registerPageAgentTool(options?)`：注册 `page-agent-tool`，内部调用 `initializeBuiltinWebMCP()`（默认 `forcePolyfill: true`，覆盖会崩溃的 Chromium 实验性 native）；重复调用为 **replace** 式重新初始化。返回 `{ showMask, hideMask, resetSession }`；重复调用（含页面中多份 SDK 副本）共用同一个遮罩（`window.__pageAgentSimulatorMask`）与当前生效的会话重置函数（`window.__pageAgentResetSession`），任一句柄都能控制当前生效实例；跨副本共用要求每份副本都读写该全局，不读写它的旧版本副本仍各自创建遮罩。遮罩为**懒挂载**（`SimulatorMask.mounted` / `disposed` 只读属性）：注册/构造不插入 DOM、不创建 Motion，第一次 `show()` 才注入样式、插入 wrapper 并创建呼吸灯；`acquireSimulatorMask()` 对未挂载且未释放的实例同样复用（严格 `mounted === false`，无该属性的旧版本副本实例仍按 `wrapper.isConnected` 判定），已 dispose 或已挂载但 wrapper 被移出文档的实例 dispose 重建。Chrome 146+ 原生 `registerTool` 在非 origin-keyed 文档上抛 `SecurityError` DOMException；SDK 会中和 `document`/`navigator` native 并把 JS polyfill 挂到 document 实例。polyfill 在 `originAgentCluster === false` 时也会抛空消息 `SecurityError`，仅对 polyfill 实例绕过该检查。polyfill 在 `isSecureContext === false`（纯 HTTP）时入口跳过注入；SDK 在初始化窗口内临时影子化 `isSecureContext` 使非安全上下文也注入（无选项、默认生效，结束后恢复原值并 warn 明文风险）。影子化失败（属性不可配置等）时降级为无 bypass 初始化：polyfill 自行跳过，页面无 `modelContext` 时注册被跳过、也不发风险 warn。
- **稳定 `#ref` 与结构化 Diff**：会话内通过 `ElementRefAllocator`（`WeakMap<Element, number>` + 单调递增计数器）将 `#N` 绑定到 DOM 元素，不复用旧编号；`structured-yaml-diff.ts` 实现同父同 `#ref` 就近配对（跨父移动含同名无 `#ref` 父节点间带子树移动按各自文档位置输出）、全局无交互包装层/改名父节点抵消与 `DiffContextTracker` 最小父级缩进锚点，`PageStateCache` 负责 `rev`/`baseRev` 版本管理与三项熔断回退判定（前置大窗口 O(N) 低重合预判 / Myers `maxEditLength` 超限、变化行数 `> 50%`、Diff 字符体积 `>= full`）。状态 JSON 含 `kind: 'full' | 'diff'`、`url`、`rev`（`diff` 下含 `baseRev`；`responseMode: 'both'` 固定 `kind: 'full'` 不带 `baseRev`）。单步失效 `#ref` 统一返回 `isError: true` + `errorCode: 'REF_NOT_PRESENTED'`（单步不塞整页树，batch 的 partial 则携带 full 现场）；`PAGE_AGENT_CHAT_END_EVENT` 仅清空 Diff 基线（`rev` 持续递增、`#N` 不跨轮复用），新建/清空会话时由宿主显式调用 `handle.resetSession()` 归零。见 [`REQ-20261123-stable-ref-diff`](../../specs/REQ-20261123-stable-ref-diff/)。
- **结果文案**：工具单次结果（错误、`actionNote`、`waitResult`、搜索结果等）只写观察到的内容、检查范围和仍不确定的部分，不建议下一步操作；主动用法写在 `page-agent-prompt.md`。见 [`REQ-20261224-factual-tool-results`](../../specs/REQ-20261224-factual-tool-results/)。
- **工具说明**：默认为 `PAGE_AGENT_TOOL_GUIDE`（工具契约，`page-agent-prompt.md`）+ `PAGE_AGENT_AGENT_RULES`（自主 Agent 规则，`page-agent-agent-rules.md`）。注册选项 `promptMode: 'toolOnly'` 只保留工具契约；`description` 为字符串时整段替换、为函数时基于 `{ defaultDescription, toolGuide, agentRules }` 改写；`enableExecuteJavascript: false` 时末尾始终追加禁用提示。两项只在注册时生效，运行期 `setPageAgentToolConfig` 类型未定义且运行时不读取它们；说明在注册第一步计算，仅 `description === undefined` 回退默认说明，若 `options` 为 `null`/非对象或非函数值、回调抛错或入参/返回值非字符串、纯空白时直接抛出（`TypeError` 或宿主原异常）、不注销已有工具或修改配置。计算逻辑在 `page-tools/tool-description.ts`。见 [`REQ-20261128-page-agent-tool-description`](../../specs/REQ-20261128-page-agent-tool-description/)。
- **batch / fast**：默认 `executionMode: 'simulated'`，可设 `'fast'` 提速；`maxStepsPerBatch` 默认 20、合法整数 1–50。公开 `PageAgentExecutionMode` 与 `Batch*` 类型由包根导出，runtime 挂载集合不增加。`action: 'batch'` 只接收 click/fill/select/scroll/hover；公共入口统一结构校验，再在页面共享锁内校验动态限额、sessionId 与 expectedRev。除 clipboard 外所有 DOM/脚本/状态调用共享 window 级互斥队列。重注册使旧在途与排队调用失效。
- 动作前已常驻的加载指示和带 `aria-valuenow` 的确定进度条不会阻塞。新增或激活的可见加载指示普通等待在同一批内每个节点最多阻塞 2 秒。
- `executeJavascript` 从开始执行起限时 30 秒，超时返回 `isError: true` 并释放队列。同步死循环无法由计时器打断，已经启动的异步操作可能继续执行。

- 普通等待同一请求首次参与等待后最多阻塞 2 秒，超时后仍提示未完成，后续继续等待新请求和可见加载指示。expect 会检查祖先隐藏态和黑名单。提供 `expect` 时只能包含 `role`、`name`，至少提供一项，每项必须含非空白字符。带 `expect` 的 `scroll` 必须指定 `index`。禁用控件允许 hover 或 scroll，禁止 click、fill 和 select。

- **batch 等待/故障**：脚本调用持锁期间，同页 page-agent-tool-call 事件（clipboard 除外）立即失败，请等调用结束后再发起。超时释放锁后事件可重新入队，原脚本的异步副作用可能仍在继续。直接注册入口仍串行排队。批末等待异常保留已派发步骤的回执。排队期间独立计时，会话已失效时优先返回 SESSION_RESET，其他情况到期返回 BATCH_TIMEOUT（仅附 url、rev、sessionId，无快照和 batch），不释放前序锁，过期任务永久跳过。若获锁回调先运行，按会话、限额、上下文、截止时间顺序校验，前序任务推进 rev 时可先返回 STALE_BATCH_CONTEXT。执行中超时或 partial 通常附 full 快照。若 snapshotUnavailable 为 true，仅凭 batch 回执不能判断业务结果，先重新获取 browserState。普通单次wait/settle上限2000ms（ready 除外）且受整批deadline约束；步骤仅记录该步实际等待产生的 waitResult。smart 下 fill 可能只在批末等待，说明此时仅出现在顶层。后续等待完全落定会清除顶层旧说明，历史步骤说明保留。单次上限不等于整批timeout。首个故障锁定，唯有会话取消可覆盖。投影blacklist穿透ShadowRoot并含来源自身；剪枝后不回退原始名称。跳过注册不推进代次，锁外输入失败也返回url/rev/sessionId。
- **batch 编排**：`settlePolicy` smart/endOnly/each + 每步 after/none/ready；ready 是显式依赖等待屏障，使用整批剩余 deadline 等待当前作用域所有未完成请求及新增/激活可见加载指示落定、DOM 静默，未落定至截止停止后续。无信号迟发副作用仍需按依赖分段并重新核实；completedCount 与 ready 不证明业务成功。绝对 timeoutMs（500–25000，默认 20000，含排队）贯穿等待。整批请求作用域支持 wait/touch/dispose，批内不推进 rev，批末只发布一次。目标失效/expect 不匹配/新弹窗或错误（含开放 ShadowRoot 中隐藏后重现）/URL变化/检测到未切换整页跳转即停（`navigation_pending`）；pagehide 立即返回 `BATCH_INTERRUPTED`，不附旧页面快照，剩余步骤状态未知；执行中 partial/timeout 通常带 full 快照与 batch、isError/error，partial 的 errorCode 可缺省，cancelled 不写新缓存。steps 回执禁止回显 text/敏感名称；高危提交单独调用。见 [`REQ-20261204-batch-steps-fast-exec`](../../specs/REQ-20261204-batch-steps-fast-exec/)。
- 运行期唯一配置面：`getPageAgentToolConfig` / `setPageAgentToolConfig`（`a11yConfig` 数组合并；`enableHighlight` / `cursorMode` 覆盖；支持 `mode: 'replace'`）。
- `cursorMode`：`'actionOnly'`（默认，仅操作类出光标） / `'always'` / `'never'`。无参 `showMask()` 默认不出光标；操作类结束后若遮罩仍开着且 `cursorMode !== 'always'` 则收光标。`always` 下显式 `{ showCursor: false }` 仍可临时隐藏；`never` 覆盖显式 `showCursor: true`。
- `whitelist` / `blacklist` 中的选择器字符串在构建无障碍树时 **动态解析**。黑名单集合同时传给名称计算与文字收集（`computeAccessibleName` 经 `vnode.ts` 的 `computeName` 把 `isExcludedFromName` 判定的节点视为 `display: none`：黑名单元素；自身或组合树祖先命中黑名单的关联 `<label>`、`aria-owns` 目标；向上到名称计算根节点之间有黑名单祖先、且途中没有 `aria-labelledby` 引用目标的其他节点，覆盖 slot 分配的子元素和下拉框选中项。`collectDescendantText` 的 `options.excluded` 另外跳过分配到黑名单内 slot 的子元素，`collectTitleLabel` 按组合树祖先判断，`serializeVNode` 接收 `excluded` 参数），黑名单元素的文字与 `title` 不进入其他节点的名称。例外：`aria-labelledby` 直接引用的元素自身或祖先命中黑名单时仍计入；依赖库直接读取文字的来源（SVG `<title>`、slot 分配的文本节点、非原生 textbox 的 `textContent`）与控件 `value` token 不受黑名单影响。见 [`REQ-20261210-blacklist-text-in-names`](../../specs/REQ-20261210-blacklist-text-in-names/)。
- `A11yRoleRule.name`：可选声明可访问名（不改 DOM），用于 landmark / 布局容器在 YAML 中保留分区名。
- 站点预设：云控制台用 `consoleCloudPageAgentToolOptions` + `isConsoleCloudHost()`（含 `ti-app-layout-*` landmark）。
- **`clipboard` action**：`text` 有值写剪切板、无值读剪切板；不依赖 `index`、不展示 mask；handler 见 `page-tools/handlers/clipboard.ts`。
- **contenteditable**：`browserState` 将自身声明 `contenteditable` 的编辑宿主标为 `textbox`（显式 role 优先）、分配 ref、输出 `[contenteditable]` token；`fill` 用该 ref 填写。继承可编辑的子孙不单独占 ref。见 [`REQ-20260904-contenteditable-a11y-ref`](../../specs/REQ-20260904-contenteditable-a11y-ref/)。
- **敏感值脱敏**：原生 `input[type=password]` 与 `autocomplete`（按 ASCII 空白分隔且大小写不敏感匹配）为密码、验证码、银行卡字段的 `input`/`textarea`/`select`，`value` token 输出 `[已脱敏]`（`a11y/sensitive.ts` 的 `isSensitiveField`），并封堵 `aria-valuenow`/`valuetext`、`exposedAttributes`、兜底文本/Static-Lift、名称计算（引用链、关联 `<label>`、`<slot>`）、`select` 选项原文与选中态（选项打码列出）、`dialogs`/`validationErrors`/`tooltips`；出现新敏感控件且 Diff 含删除行时回退 `full`。见 [`REQ-20261126-sensitive-value-redaction`](../../specs/REQ-20261126-sensitive-value-redaction/)。
- **隐藏子元素的行**：`buildVNode` 末级文本兜底只把会生成 VNode 的子元素（非 `isHidden`、非黑名单）算作「由子节点捕获」，子元素全部隐藏时按 composed tree（shadow root、slot 分配内容）收集自身可见文字作为名称，避免「文本 + `:hover` 才显示的按钮组」整行丢失。见 [`REQ-20261210-hidden-child-row-text`](../../specs/REQ-20261210-hidden-child-row-text/)。
- **下拉选项**：原生 `<select>` 不递归子节点，`buildVNode` 用 `listSelectableOptions` 收集用户能看到的选项（选项或所在 `<optgroup>` 隐藏、命中黑名单的排除）写入 `VNode.selectOptions`（敏感下拉框的选项文字经 `maskSensitiveText` 打码，不记录选中态），`serializeVNode` 在下拉框行下逐行输出 `- option`（最多 30 个加选中项）；判断节点是否保留时用 `isKept`（有 ref 或 `selectOptions` 已定义），禁用的下拉框也单独成行，单 ref 合并不合并下拉框。`role="option"` 与 computed `cursor: pointer` 且有名称的 `listitem` 分配 ref。规则 1 折叠时，未被行名称覆盖的静态子节点单独输出。`handlers/select.ts` 在 `listSelectableOptions(select)`（不排除黑名单）中按选项文字 → `value` → 不区分大小写文字匹配；某一轮匹配到多个时先合并文字与 `value` 都相同的选项，再选 `value` 等于输入的唯一选项；仍有多个或没有匹配时返回带可选项的错误，敏感下拉框只列打码后的文字。见 [`REQ-20261210-dropdown-options`](../../specs/REQ-20261210-dropdown-options/)。
- **同源 iframe**：`a11y/frame.ts` 的 `getFrameDocument` 返回同源 iframe 的文档（跨源为 null）；`getComposedChildren` 与 `sensitive.ts` 的 `walkDeep` 经由它进入 iframe。iframe 节点角色为 `iframe`、`title` 为声明名、输出 `src`（`utils/url.ts` 的 `displayUrl`：省略查询串、hash、用户信息与路径参数，省略处标出 `…`，见 [`REQ-20261215-display-url-omission`](../../specs/REQ-20261215-display-url-omission/)）或 `cross-origin`，不分配 ref；`hasInteractiveDescendant` / `isStaticBranch` / `findSingleKeptDescendant` 把 iframe 当作交互分支，祖先不折叠、不上提它。iframe 内元素属于另一个 realm，类型判断用 `tagName` 或命名空间，ShadowRoot 按节点特征判断（`utils/dom.ts` 的 `isInShadowDom`），不用 `instanceof`；`resolveRefOrError` 要求元素的 `ownerDocument` 仍是其窗口的当前文档，iframe 导航后旧编号失效；遮罩边框、hover 光标、高亮框加 `frameOffset`。iframe 内的 `click` 依赖 `patches/` 中对 `@page-agent/page-controller` `clickElement` 的补丁（命中判断不用 `instanceof`，SVG 等没有 `click()` 的命中元素改派 `click` 事件；同一补丁还增加了 `signal` 与 `onDispatch` 参数，见「动作后等待整页跳转」），升级该依赖时同时更新或移除补丁。见 [`REQ-20261210-same-origin-iframe`](../../specs/REQ-20261210-same-origin-iframe/)。
- **scroll 目标**：带 `index` 时滚动该元素或其最近的可滚动祖先；不带 `index` 且文档不能滚动时，滚动视口中央所在的可滚动容器，再回落到可见面积最大的可滚动容器（`utils/scroll.ts` 的 `findScrollableAncestor` / `findLargestScrollContainer`）。见 [`REQ-20261126-scroll-inner-container`](../../specs/REQ-20261126-scroll-inner-container/)。
- **可滚动区域编号**：`buildVNode` 为能原生滚动的元素分配 ref 并输出 `[scrollable="上方 x 屏，下方 y 屏"]`（`utils/scroll.ts` 的 `scrollContainerToken`）；`serializeVNode` 的唯一子节点合并跳过带 `scrollable` 的父节点或子节点。`fill` / `select` 写入前用 `utils/dom.ts` 的 `isDisabledControl` 拒绝禁用目标（编号可能指向滚动面板，handler 会解析到面板内的控件）。见 [`REQ-20261126-scrollable-container-ref`](../../specs/REQ-20261126-scrollable-container-ref/)。
- **scroll 滚轮回落**：文档和容器都不能原生滚动且位移为 0 时，在目标元素上派发合成 `WheelEvent`（`utils/scroll.ts` 的 `dispatchWheel`）。`dispatchWheel` 返回事件是否被 `preventDefault`，以及在第三个参数 `wait` 结束前页面 DOM 是否有变化（观察 `body` 与所有 open shadow root，不计 SDK 遮罩与高亮层；`handleScroll` 传入 `settle()`）。只拦截不变化时，结果提示可能已到达边界。见 [`REQ-20261126-scroll-wheel-fallback`](../../specs/REQ-20261126-scroll-wheel-fallback/)。
- **scroll 百分比**：`percent`（0–100）用 `scrollTo({ behavior: 'instant' })` 直接跳到可滚动范围的该比例处，位置没有变化时不等待 `scrollend`、结果说明已在目标位置；纵向结果附「位置 x%」；`percent` 模式不走滚轮回落。距离与目标位置都由 `getScrollInfo` 按视觉上下方向换算（滚动原点在底端 / 右端的容器的负 `scrollTop` / `scrollLeft`，由 `reversedScrollAxes` 按书写模式、`direction` 与 flex 方向判断；`window` 视口取 `scrollingElement` 不含滚动条的尺寸）。见 [`REQ-20261126-scroll-percent`](../../specs/REQ-20261126-scroll-percent/)。
- **动作后等待整页跳转**：`beginAction()` 同时调用 `utils/navigation.ts` 的 `observeNavigation()`；单步请求与 DOM 等待结束后，`pendingUrl()` 仍有值时继续等待，从开始等待算起最多 8 秒，到达上限时写入 `waitResult`。不能只用 `navigate` 事件的 `signal` 判断跳转已取消：跳转期间页面调用 `replaceState` 也会中止它，而原跳转仍会完成；也不能用地址判断 `intercept()` 接管的跳转已完成，要比较 `navigation.transition.to` 与 `event.destination`。工具入口 `runPageAgentTool` 在 `pagehide` 时立即返回 `utils/page-left.ts` 生成的说明：旧页面可能冻结在 bfcache 中，恢复后动作从冻结处继续执行，因此 `pagehide` 时还会收起遮罩并中止 `ctx.signal`。handler 每次等待之后、操作页面之前都要检查 `ctx.signal`（`throwIfAborted()`，或传给 `clickElement` / `inputTextElement`），`catch` 中的降级操作同样如此；收尾遮罩用 `hideMaskAfterCall(signal)`。`executeJavascript` 的用户脚本无法中止。新增会触发跳转的动作时，把 `beginAction()` 的返回值写入 `ctx.currentAction`，说明才能写出动作进度、跳转目标与写请求。说明只写已确认的事实和检查范围，不写下一步建议。相关测试要在 bfcache 开启和关闭时各跑一遍（`packages/webmcp-cli/test/page-navigation.e2e.test.ts`）。见 [`REQ-20261223-action-navigation-wait`](../../specs/REQ-20261223-action-navigation-wait/)。
- **动作后等待请求**：`click` / `fill` / `select` / `scroll` 在动作前调用 `utils/network.ts` 的 `beginAction()`，动作后调用 `settle()` 等待请求完成与 DOM 稳定。首次动作时包装 `window.fetch` 与 `XMLHttpRequest.prototype.open` / `send` 计数，只登记 `beginAction()` 到 `settle()` 结束之间开始的请求。`fetch` 以 `PerformanceObserver` 收到的 Resource Timing 条目为结束信号（条目结束地址相同、开始时间不晚于条目的登记中开始最晚的一个，同地址请求乱序完成时也能逐个结束；与动作开始落在同一精度区间、动作开始前发出的同地址请求的条目先被抵消，不结束动作期间的登记；响应头到达后补充 `response.url` 作为候选地址），不读取响应体；`text/event-stream`、`response.url` 为空、非 http(s) 地址与不支持 Resource Timing 的环境只计到响应头。XHR 在 `open` 时结束上一个登记（调用原 `open` 前先移除，使 `open` 同步派发的 `readystatechange` 中的 `send` 被登记；原 `open` 抛错时恢复），进行中重复 `send` 时不改动登记。最后一个进行中的动作结束时清空所有登记。`settle()` 只等待编号不小于动作开始时序号的请求与可见加载指示，DOM 静默也共用 2s 预算，到期立即退出。无可见指示且超过静默窗口才发出的防抖请求不盲等。`settle()` 返回 `ActionSettleResult`。有未完成请求或新增、激活的加载指示时，`withSettleNote` 附加 `waitResult`，`waitResult` 与 `actionNote` 中的地址经 `displayUrl` 处理；`beginAction()` 同时调用 `utils/announcements.ts` 的 `observeAnnouncements()`，动作窗口内新插入或文字变化的 live region 与新插入的 `dialog` / `alertdialog` 文本写入 `announcements`（非 atomic 的 live region 只取变化所在的元素；最多 3 条，其余的条数写入 `announcementsMore`）（观察在 `settle()` 结束或动作被放弃时停止）；`diff` 模式下结果为 `# (no changes)` 且动作窗口内有非 `GET` / `HEAD` 请求时附加 `actionNote`，列出这些请求的状态码（或未收到响应、未完成）（见 [`REQ-20261214-action-feedback`](../../specs/REQ-20261214-action-feedback/)）。`scroll` 在滚动结束并派发合成 `wheel`（如有）后才调用 `settle()`；位移取等待前的快照，边界与当前位置取等待后的快照，不能合并成一次快照；两次快照位置不同时，原生滚动与合成 `wheel` 的结果都注明变化的像素数。见 [`REQ-20261126-action-request-settle`](../../specs/REQ-20261126-action-request-settle/)。

## 测试落点

`packages/next-sdk/test/page-tools/`（Vitest + jsdom）

修 Bug 须在用例中用中文写清复现场景，例如：

```ts
it('复现：… —— 前置…；步骤…；期望…', () => {})
```

## 注意

- 不要再引入已废弃的独立 `getA11yConfig` / `setA11yConfig`。
- 包约定见 [`packages/next-sdk/AGENTS.md`](../../AGENTS.md)。
