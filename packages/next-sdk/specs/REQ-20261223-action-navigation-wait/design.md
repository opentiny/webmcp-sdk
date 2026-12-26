# Design：动作触发整页跳转时等待新页面

## 方案概述

`utils/navigation.ts` 的 `observeNavigation()` 在 `beginAction()` 时监听 `window.navigation`，动作结束时移除监听。`settle()` 完成请求与 DOM 等待后，`pendingUrl()` 仍有值时每 50ms 检查一次，直到没有进行中的跳转或到达 8 秒。

新页面替换当前页面时，旧页面先派发 `pagehide`，随后被销毁，或被冻结在往返缓存（bfcache）中，`settle()` 不会返回。`page-agent-tool` 的入口让动作与 `pagehide` 竞速，页面离开时立即返回说明，并使当前会话代次失效：页面从 bfcache 恢复后，未完成的动作不会写入新的状态基线。

旧页面从 bfcache 恢复后，动作从冻结处继续执行。每次调用因此创建一个 `AbortController`，`signal` 经 `ActionContext` 传给 handler。`pagehide` 时依次生成说明、收起本次动作的遮罩、中止 `signal`：

| 动作 | 检查 `signal` 的位置 |
| --- | --- |
| `click` | `clickElement` 移动光标后的两次等待之后，派发事件之前 |
| `fill` | `inputTextElement` 点击输入框的各次等待之后、写值之前；`inputTextElement` 返回后，派发 `change` 与失去焦点之前；进入降级写值之前 |
| `scroll` | 等待滚动结束之后，派发合成 `wheel` 事件之前 |

`clickElement` 与 `inputTextElement` 来自 `@page-agent/page-controller`，没有取消参数，由 `patches/@page-agent__page-controller@1.12.4.patch` 增加 `signal` 与 `onDispatch`。

遮罩在 `pagehide` 时收起，因为动作可能永不结束（如 `executeJavascript` 返回未完成的 Promise）。`signal` 中止后，动作自身不再操作遮罩，避免关闭恢复后新调用显示的遮罩。`clipboard` 不显示遮罩，离开时不收起宿主显示的遮罩。

页面离开的说明由 `utils/page-left.ts` 生成。handler 调用 `beginAction()` 后把返回的动作写入 `ctx.currentAction`，入口据此读取动作进度、跳转目标与写请求：

| 页面离开的时机 | 说明中的动作进度 |
| --- | --- |
| `beginAction()` 之前；`click` 派发鼠标事件之前 | 尚未执行 |
| `fill` / `scroll` 调用 `settle()` 之前 | 已开始，尚未完成 |
| 调用 `settle()` 之后；`click` 开始派发鼠标事件之后 | 已执行 |
| `executeJavascript` | 脚本已开始执行，没有返回结果 |
| `browserState`、`searchTree`、`hover`、`clipboard` | 没有返回结果 |

`click` 在派发鼠标按下、抬起、`click` 等事件之前，由 `clickElement` 的 `onDispatch` 回调标记为已执行：派发后还要等待 0.2 秒，响应快的新页面会在此期间出现。不用 `click` 事件监听器标记：页面可以在捕获阶段拦截该事件。

## 调用方收到的结果

以下行为在 Chrome 159 实测：

| 调用方式 | 页面离开时 |
| --- | --- |
| 扩展的 `scripting.executeScript` | 收到 `pagehide` 时返回的说明，与 bfcache 是否开启无关 |
| 扩展调用不监听 `pagehide` 的工具 | bfcache 关闭时 `result` 为 `null`；开启时一直不返回，旧页面从 bfcache 移除后抛出 `Frame with ID 0 was removed.` |
| CDP（`webmcp-cli`） | 始终抛出执行上下文已销毁的错误；地址变化时 CLI 返回 `navigatedTo`，地址不变时报告错误 |

`next-wxt` 注入 `public/vendor/runtime.js` 中的 page-agent-tool；为应对脚本被销毁的情形，注入函数仍监听 `pagehide`，并把 `null` 与 `Frame with ID … was removed` 作为页面离开处理。扩展侧得不到动作进度与请求记录，说明只包含页面已离开、离开后的页面内容未检查。

## 跳转状态的判断

以下行为在 Chrome 153 实测；`intercept()` 一行在 Chrome 145、159 实测，监听器改跳、取消与派发结束后调用 `preventDefault()` 的行为在 Chrome 151、159 实测：

| 情况 | 浏览器行为 | 处理 |
| --- | --- | --- |
| 链接、表单提交、`location` 赋值 | 派发 `navigate`，`sameDocument` 为 `false`，之后到页面卸载没有其他事件 | 记为进行中 |
| `pushState`、hash | `sameDocument` 为 `true` | 不记录 |
| 带 `download` 属性的链接、`mailto:` | `downloadRequest` 非 `null` / 目标不是 http(s) | 不记录 |
| `intercept()` 接管 | 处理期间 `navigation.transition` 非空，派发 `navigatesuccess` / `navigateerror` 时仍未清空；`transition.to` 与 `navigate` 事件的 `destination` 是同一对象 | 检查等待状态时与派发上述事件时，`transition.to` 是所记录的跳转则清除；没有 `to` 的版本只判断 `transition` 非空 |
| `preventDefault()`、`window.stop()`、离开确认框中选择留下 | 中止 `signal`，其中 `preventDefault()` 在派发结束后同步中止；页面更早注册的 `navigate` 监听器调用 `window.stop()` 时，工具收到事件时 `signal` 已中止，不再派发 `abort` | 收到事件时已中止则不记录；派发期间中止或被有效的 `preventDefault()` 取消则立即清除；其余在下一个任务中清除 |
| 监听器在派发期间改跳其他页面 | 先派发改跳后的 `navigate`，再向其余监听器派发原跳转；此时原跳转的 `signal` 已中止 | 不记录原跳转，保留改跳后的记录 |
| 派发结束后才调用 `preventDefault()` | `defaultPrevented` 变为 `true`，跳转不会取消 | 在 `navigate` 监听器中排入微任务，执行后不再认 `defaultPrevented`；表单提交时该微任务在监听器之间执行，则推迟到下一个任务 |
| 跳转期间调用 `pushState` / `replaceState` | 同步中止原跳转的 `signal`，再派发新的 `navigate`；原跳转仍会完成 | 收到新的同文档 `navigate` 时撤销清除 |
| 响应为附件下载（链接不带 `download` 属性）或 204 | 不派发任何事件，页面不变 | 无法识别，等到上限 |

不按地址判断接管的跳转已完成：跳转期间页面可能把地址栏改为目标地址，表单也可能提交到当前地址。不在 `navigate` 监听器后的微任务中判断：表单提交时，微任务先于页面后注册的监听器执行，此时 `transition` 仍为 `null`。

## 涉及模块 / 文件

| 路径 | 职责 |
| --- | --- |
| `packages/next-sdk/page-tools/utils/navigation.ts` | 新增：判断当前页面是否有进行中的整页跳转 |
| `packages/next-sdk/page-tools/utils/network.ts` | `settle()` 等待跳转，到达上限时生成 `waitResult` |
| `packages/next-sdk/page-tools/page-agent-tool.ts` | 页面离开时立即返回、收起遮罩并中止动作，工具注册与事件桥共用同一入口 |
| `packages/next-sdk/page-tools/utils/page-left.ts` | 新增：生成页面离开的说明 |
| `packages/next-sdk/page-tools/handlers/{click,fill,scroll}.ts` | 等待之后检查 `signal`；`click` 用 `onDispatch` 标记进度 |
| `patches/@page-agent__page-controller@1.12.4.patch` | `clickElement` 增加 `signal`、`onDispatch`，`inputTextElement` 增加 `signal` |
| `.gitattributes` | 补丁文件不转换换行符：补丁包含 CRLF 行，转换后无法应用 |
| `packages/next-wxt/entrypoints/sidepanel/mcpServer.ts` | 注入函数监听 `pagehide`；结果为空或旧页面被移除时返回页面已离开的说明 |
| `packages/webmcp-cli/test/page-navigation.e2e.test.ts` | 真实 Chrome 测试，由 CI 的 Browser E2E 执行 |

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
| --- | --- | --- |
| `click` / `fill` / `select` / `scroll` 返回前的等待 | 修改 | 有整页跳转时最多等 8 秒；其余情况不变 |
| 所有动作的返回 | 修改 | 执行期间页面离开时，返回纯文本说明，不是页面状态 JSON |
| 工具结果 `waitResult` 字段 | 修改 | 新增跳转或下载尚未完成时的说明，此时不再列出未完成的请求 |

## 风险与兼容

- **附件下载与 204**：链接不带 `download` 属性时，动作等到 8 秒上限才返回。`waitResult` 注明可能是文件下载。
- **经 CDP 调用的嵌入方**：收不到页面离开时的说明，需要处理执行上下文已销毁的错误。不能只比较地址：刷新和提交到当前地址时地址不变。
- **测试环境掩盖冻结问题**：Playwright 默认关闭 bfcache，用它启动的浏览器不会冻结旧页面。浏览器测试在开启和关闭 bfcache 时各执行一遍，并断言旧页面确实进入了 bfcache。
- **跳转期间调用 `pushState` / `replaceState` 与取消跳转同时出现**：先调用 `pushState` 再取消，或 `window.stop()` 后立即调用 `replaceState`，都与跳转仍在进行的情况无法区分，动作等到上限。
- **跳转进行中又发起没有替换它的跳转**：下载、被 `preventDefault()` 取消或被 `intercept()` 接管的跳转会中止原跳转的 `signal`，但原跳转仍会完成；工具提前返回当前页面。不恢复原跳转的记录：原跳转随后被 `window.stop()` 停止时没有事件，会等到上限。
- **更早注册的监听器在微任务中调用已失效的 `preventDefault()`，并立即切换路由**：与有效的取消无法区分，工具提前返回当前页面。
- **用户脚本**：`signal` 不能强制中止 `executeJavascript` 中的代码，旧页面从 bfcache 恢复后，尚未结束的脚本可能继续运行。
- **`next-wxt` 的旧版产物**：当前合并候选已重新构建 `public/vendor/runtime.js`，包含 signal 检查；旧版安装包仍可能存在该限制。

## 备选方案（未采用）

- **固定延长 DOM 等待时间**：所有动作都会变慢。
- **监听 `beforeunload`**：只能得知跳转开始，跳转被取消时没有后续事件。
- **由扩展用 `webNavigation` 等待**：只对扩展有效，且需要额外权限。

合并批处理后，单步保留上述导航等待，batch 遇到尚未切换的整页跳转即停止后续步骤。页面离开导致 batch 回执丢失时 SDK、next-wxt 代理与 CLI 都返回明确的中断状态，不声称剩余步骤完成。
