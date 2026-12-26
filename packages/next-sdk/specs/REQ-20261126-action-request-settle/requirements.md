# Spec：动作后等待动作期间发起的请求

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无

## 背景

点击搜索、切换筛选或滚到底部加载更多时，页面常先显示加载态或保留旧数据，等接口返回后才渲染新内容。如果动作执行后只等待 DOM 稳定（`waitForDomSettled()`：150ms 内没有 DOM 变化即视为稳定，最长等 600ms）或只等待滚动动画结束，当接口耗时超过上述时间时，动作返回的 Diff 中只有「搜索中…」或旧数据，且结果里没有信息提示页面仍在加载。Agent 需要再调用一次 `browserState`，或改用 `executeJavascript` 查询结果。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/utils/dom.ts`：`waitForDomSettled`
- `packages/next-sdk/page-tools/handlers/{click,fill,select,scroll}.ts`
- Claude in Chrome 提供 `wait` 动作，由模型决定等待时长
- Playwright MCP、Stagehand、Nanobrowser 在动作后等待本次动作期间发起的请求，上限分别为 5s、5s、1.5s；Nanobrowser 在动作结果里列出未完成的请求

## 范围

### In Scope

- `click`、`fill`、`select`、`scroll` 执行后，先等待动作期间页面通过 `fetch` / `XMLHttpRequest` 发起的请求完成，再执行 `waitForDomSettled()` 等待 DOM 稳定。
- `fetch` 请求计到响应体接收完毕（含请求失败、被中止、页面取消响应体），由浏览器产出的 Resource Timing 条目判断，工具不读取响应体。`content-type` 为 `text/event-stream` 的响应、没有 URL 的响应（页面封装合成的 `Response`、`no-cors` 的不透明响应）、非 http(s) 地址，以及不支持 Resource Timing 的环境，只计到响应头。同一地址的多个请求乱序完成时，每个请求都计到响应体接收完毕。
- 按请求开始时间区分：动作开始前已在进行的请求不计入；动作期间开始的请求都计入，不区分是否由动作触发。动作之外的请求不登记。
- 请求等待上限为 2 秒。超过上限后停止等待请求，继续执行 DOM 稳定等待；DOM 稳定后如果又有动作期间发起的请求，在 2 秒上限内继续等待请求与 DOM 稳定。
- `scroll` 在滚动结束并派发合成 `wheel` 事件（如有）之后开始等待。滚动位移按等待前的位置计算，边界提示与当前位置按等待后的位置判断；等待期间滚动位置发生变化时，结果注明变化的像素数（派发合成 `wheel` 时同样注明）。派发合成 `wheel` 时，页面 DOM 变化观察持续到等待结束。
- 等待结束时如果仍有动作期间发起的请求未完成或新增、激活的可见加载指示仍存在，工具结果增加 `waitResult` 字段，列出未完成请求数以及前 3 个请求的方法、地址与已耗时；请求地址脱敏输出，不带用户信息的同源地址只列路径，其他地址列 origin 与路径，均不含查询串、hash 与用户信息（省略处的标记与非 http(s)、无法解析地址的输出见 `REQ-20261215-display-url-omission`）。页面新增或激活可见的 `[aria-busy="true"]` 或 `[role="progressbar"]` 时一并注明。

### Out of Scope

- `hover`、`browserState`、`executeJavascript`。
- WebSocket、通过 `EventSource` 建立的 SSE、`navigator.sendBeacon`、图片等资源加载，由定时器延迟渲染的内容，以及 DOM 稳定之后才由定时器发出的请求（如超过约 150ms 的输入防抖）。
- 新增 `wait` 动作或可配置的等待上限。超过上限的加载由模型根据 `waitResult` 再取一次状态。
- 同源 iframe 内页面发起的请求。
- 动作触发的整页跳转，见 `REQ-20261223-action-navigation-wait`。

## 用户故事与验收标准

1. 作为 Agent，点击「查询」后，我希望返回的状态里已有查询结果，而不是加载态。
   - 验收：点击处理函数发起 800ms 后返回的 `fetch` 请求时，`handleClick` 返回前 DOM 已渲染结果。
2. 作为 Agent，我希望页面上的轮询或长连接不会让每次动作都等到上限。
   - 验收：动作开始前发起、10 秒后才返回的请求，不会让 `handleClick` 的耗时超过 1.5 秒。
3. 作为 Agent，我希望响应头先到、响应体后到的接口也能等到结果。
   - 验收：`fetch` 立即返回响应头、响应体 600ms 后到达时，`handleClick` 返回前 DOM 已渲染结果。
4. 作为 Agent，加载超过上限时，我希望知道还有请求未完成。
   - 验收：点击发起 5 秒才返回的请求时，`handleClick` 在 3 秒内返回，结果包含「仍有 1 个请求未完成」、请求方法与路径（`GET /api/export`），以及页面上的 `progressbar`。
5. 作为 Agent，我希望动作建立的 SSE 连接不会让动作等到上限。
   - 验收：点击后通过 `fetch` 建立 `text/event-stream` 连接时，`handleClick` 在 1 秒内返回，结果不含未完成请求说明。
6. 作为 Agent，我希望滚动触发加载时，滚动结果仍如实反映本次滚动。
   - 验收：容器滚动 300px 后，页面请求数据并将位置重置回顶部，结果包含「垂直滚动 300px」与等待期间位置变化 -300px，不含「已到达」。
   - 验收：滚到底部后加载更多且内容变长时，结果不含「已到达底部」。
   - 验收：加载更多的请求超过上限时，`scroll` 结果包含「仍有 1 个请求未完成」与请求路径。
   - 验收：页面在滚轮处理函数里请求下一页时，`handleScroll` 返回前 DOM 已渲染下一页内容。
   - 验收：滚轮处理函数调用 `preventDefault()` 并等请求返回才渲染下一页时，结果包含「页面内容有变化」，不含「可能已到达」。
   - 验收：滚轮处理函数加载下一页后把窗口滚动到 120px 时，结果包含「页面内容有变化」与等待期间位置变化 120px。
7. 作为页面开发者，我希望请求计数不改变页面请求的结果，也不因异常请求让动作等到上限。
   - 验收：点击触发的 XHR 请求在 800ms 后返回时，`handleClick` 返回前 DOM 已渲染结果。
   - 验收：包装前已安装的 `fetch` 封装返回响应体已被读取的 `Response` 时，页面的 `fetch` 照常成功，`handleClick` 在 1 秒内返回且结果不含未完成请求说明。
   - 验收：包装前已安装的 `fetch` 封装同步抛错、页面捕获异常时，`handleClick` 在 1 秒内返回且结果不含未完成请求说明。
   - 验收：包装前已安装的 `fetch` 封装给请求地址加前缀、响应体 600ms 后到达时，`handleClick` 返回前 DOM 已渲染结果，耗时不超过 1.5 秒且结果不含未完成请求说明。
   - 验收：动作开始前发起的请求与动作发起的请求地址相同、且在动作期间先完成时，`handleClick` 仍等到动作发起的请求完成。
   - 验收：时钟精度较粗、动作开始前发起的同地址请求与动作发起的请求开始时间截断为同一值，且前者在动作期间先完成时，`handleClick` 仍等到动作发起的请求完成。
   - 验收：首次动作之后页面调用 `fetch(null)` 时，包装后的 `fetch` 与原生 `fetch` 一样把 `null` 转发给原函数，不同步抛错。
   - 验收：点击后向同一地址先后发出两个请求（响应体分别在 800ms、100ms 后到达）时，`handleClick` 返回前 DOM 已渲染两个请求的结果，耗时不超过 1.5 秒且结果不含未完成请求说明。
   - 验收：XHR 的 `send` 同步抛出 `InvalidStateError` 时，`handleClick` 在 1 秒内返回且结果不含未完成请求说明。
   - 验收：页面对进行中的 XHR 重复调用 `send`、捕获 `InvalidStateError` 时，`handleClick` 返回前 DOM 已渲染第一个请求的结果。
   - 验收：页面对进行中的 XHR 再次调用 `open` 而不再 `send` 时，`handleClick` 在 1 秒内返回且结果不含未完成请求说明。
   - 验收：页面对正在接收响应体的 XHR 再次调用 `open`，并在 `open` 同步派发的 `readystatechange` 处理函数里调用 `send` 时，`handleClick` 返回前 DOM 已渲染新请求的结果。
   - 验收：页面在第一个 XHR 的 `load` 处理函数里复用同一个对象请求第 2 页时，`handleClick` 返回前 DOM 已渲染第 2 页。
   - 验收：点击后通过 `fetch` 建立不结束的 `text/plain` 流，页面读取一块后取消时，`handleClick` 返回后 300ms 内源流被取消；动作之外页面执行相同操作时，源流在 300ms 内被取消。
8. 作为 Agent，我希望页面在渲染加载态之后才发出的请求也能等到结果。
   - 验收：点击后先显示「加载中…」，在 `clickElement` 返回后（click 之后 300ms）才发出请求时，`handleClick` 返回前 DOM 已渲染结果。
9. 作为页面用户，我不希望请求地址里的 token 或签名通过 `waitResult` 发给模型。
   - 验收：未完成请求的地址带 `access_token`、`X-Amz-Signature`、`user:pass@` 与 hash 时，结果只列出方法与脱敏后的地址，不含这些值（地址格式的验收见 `REQ-20261215-display-url-omission` 用户故事 1）。

## 非功能要求

- 不新增公开 API 或配置项。
- 包装后的 `fetch` 与 `XMLHttpRequest.prototype.send` 原样转发参数、返回值与异常，不改变请求行为；工具不读取、不复制 `fetch` 响应体，页面对响应体的读取与取消不受影响；动作之外的 `fetch` 直接返回原函数的结果，只记录最近一次调用的时刻与地址；包装函数解析不了请求地址时原样转发、不登记，不同步抛错。
- 页面上没有请求时，`click`、`fill`、`select` 只额外等待 30ms 的请求登记时间；`scroll` 在滚动结束后还要等待 DOM 稳定，额外耗时约 30ms + 150ms。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md` 与 `skills/page-agent/SKILL.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过

## 后续扩展（2026-12-04）

默认使用 simulated，原 300ms 无加载指示延迟场景在 simulated 下保留验证；fast 对静默窗内请求和新出现或激活的可见 aria-busy/progressbar 期间延迟请求等待。登记/网络/DOM 阶段共用绝对预算，网络耗尽后不叠加 DOM 等待。batch 长作用域、取消和分级等待见 [batch / fast Spec](../REQ-20261204-batch-steps-fast-exec/requirements.md)。

### 等待说明补充

到单次等待上限时，存在未完成请求或仍有可见加载指示都会返回waitResult。batch普通每次wait/settle同样保留默认2000ms上限，并与整批deadline取较小值；步骤和顶层快照分别保留历史/最近等待说明。

批处理复用请求作用域时，普通等待同一请求从首次参与等待起最多阻塞 2 秒（`ready` 使用整批剩余 deadline），后续等待保留未完成说明并继续追踪新请求及可见加载指示。详见 REQ-20261204-batch-steps-fast-exec。

动作前已常驻的加载指示和带 aria-valuenow 的确定进度条不阻塞。仅新出现或激活的可见指示参与等待，同一节点在单批普通等待内最多阻塞 2 秒（`ready` 使用整批剩余 deadline）。

显式依赖屏障 `settle: 'ready'` 仅用于 batch，复用同一作用域，等待所有可观测未完成请求及新增/激活可见加载指示（包含先前已用尽普通 2 秒上限的活动），再等待 DOM 静默；整批 deadline 耗尽即停止后继步骤，不保证无信号迟发的业务副作用。普通单步和批内等待保持上述兼容时限。
