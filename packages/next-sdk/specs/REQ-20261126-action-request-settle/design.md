# Design：动作后等待动作期间发起的请求

## 方案概述

`utils/network.ts` 负责请求登记与动作后等待。首次执行动作时，模块包装页面的 `window.fetch` 与 `XMLHttpRequest.prototype.open` / `send`。动作执行前调用 `beginAction()`：记下下一个请求编号 `firstId`，并将进行中的动作数 `activeActions` 加 1。在动作期间开始的请求会分配单调递增编号，连同方法、URL 与开始时间记录到进行中集合 `inflight`，并在结束时移除；没有进行中的动作时，请求不登记，`fetch` 直接返回原函数的结果。动作执行后调用 `settle()`，只等待编号大于等于 `firstId` 的请求。等待结束时如果仍有这类请求未完成，`settle()` 返回说明文字，handler 通过 `withSettleNote` 将其写入结果的 `waitResult` 字段。`settle()` 结束时将 `activeActions` 减 1；减到 0 时取消所有响应副本读取。

```mermaid
sequenceDiagram
  participant H as handler
  participant N as network.ts
  participant P as 页面
  H->>N: beginAction()（安装包装，记下 firstId，动作数 +1）
  H->>P: click / fill / select / scroll
  P->>N: fetch / XHR 开始（登记，编号 ≥ firstId）
  H->>N: settle()
  N->>N: 等 30ms 让请求登记
  loop 直到没有新请求或到达 2s
    N->>N: 每 50ms 检查编号 ≥ firstId 的请求是否都结束
    P->>N: 请求结束（fetch 响应副本读完 / XHR loadend）
    N->>N: waitForDomSettled()
  end
  N->>N: 生成仍未完成的请求说明
  N->>N: 动作数 -1，为 0 时取消所有响应副本读取
  N->>H: 说明（或 undefined）
  H->>H: buildBrowserStateResponse + waitResult
```

## 涉及模块 / 文件

| 路径                                              | 职责                                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `packages/next-sdk/page-tools/utils/network.ts`   | 请求登记与 `beginAction()` / `settle()`                                                           |
| `packages/next-sdk/page-tools/utils/scroll.ts`    | `dispatchWheel` 接收等待函数参数，观察 DOM 变化到等待结束                                         |
| `packages/next-sdk/page-tools/handlers/click.ts`  | 动作前后调用 `beginAction()` 与 `settle()`，通过 `withSettleNote` 附加 `waitResult`               |
| `packages/next-sdk/page-tools/handlers/fill.ts`   | 同上                                                                                              |
| `packages/next-sdk/page-tools/handlers/select.ts` | 同上                                                                                              |
| `packages/next-sdk/page-tools/handlers/scroll.ts` | 滚动动画结束后调用 `settle()`；派发合成 `wheel` 时将 `settle()` 传给 `dispatchWheel`              |
| `docs/webmcp-sdk/page-agent-tool.md`              | 用户文档                                                                                          |
| `packages/next-sdk/skills/page-agent/SKILL.md`    | 编码 Agent Skill                                                                                  |

## 核心数据结构 / 类型定义

无新公开类型。模块内状态包括：`inflight: Map<number, { method, url, startedAt }>`、`seq: number`、`installed: boolean`、`activeActions: number`、`bodyReaders: Map<number, ReadableStreamDefaultReader>`、`xhrPending: WeakMap<XMLHttpRequest, () => void>`。

```typescript
export function beginAction(maxWaitMs = 2000): { settle(): Promise<string | undefined> }
export function withSettleNote<T>(res: T, note: string | undefined): T
// utils/scroll.ts
export function dispatchWheel(target, delta, wait = waitForDomSettled): Promise<{ prevented; mutated }>
```

- **登记范围**：`track()` 在 `activeActions` 为 0 时不登记。动作开始前已在进行的请求编号小于 `firstId`，动作之外开始的请求不登记，两者都不影响 `settle()`。若 handler 在 `beginAction()` 之后提前返回（如 `fill` 目标不可填写）或抛错而未调用 `settle()`，`beginAction()` 设置的 10 秒兜底定时器会在超时后按动作已结束处理。
- **`fetch`**：包装函数在有进行中动作时分配编号并调用原函数。响应到达后，由于 `fetch` 的 Promise 在响应头到达时即落定、页面通常要等响应体收完才能渲染结果，模块读取 `response.clone()` 的响应体直到结束再移除编号。`content-type` 为 `text/event-stream` 的响应不会结束，在响应头到达时移除编号；请求失败时立即移除编号。如果响应体已被读取或已锁定（包装前已安装的 `fetch` 封装可能返回此类 `Response`）导致 `clone()` 抛错，按已结束处理；读取副本步骤不向外抛错，避免使页面的 `fetch` 失败。
- **副本读取的结束**：`activeActions` 减到 0 时，对 `bodyReaders` 中所有副本调用 `cancel()` 并移除对应编号。后续动作只等待自己期间开始的请求，不需要这些副本。`clone()` 会把响应体分成两个分支，浏览器只有在两个分支都取消时才会取消源流：如果副本一直读取，即使页面对响应体调用 `cancel()`，网络连接仍不会关闭，不结束的非 SSE 流（如以 `text/plain` 返回的生成接口）会持续下载（Chrome 实测：页面的 `cancel()` 立即完成，但服务端连接直到副本取消才关闭；Node 的 Streams 实现中页面的 `cancel()` 会一直不完成）。
- **XHR**：包装 `open` 记录方法与 URL；包装 `send` 分配编号并注册 `loadend` 监听，当 `loadend` 派发且 `readyState` 为 `DONE` 时移除编号并注销监听。如果页面在上一个请求的 `load` 或 `readystatechange` 处理函数里复用同一个 XHR 再次调用 `send`，上一个请求的 `loadend` 会在之后才派发，此时 `readyState` 为 `OPENED`（Chrome 实测），不属于当前请求；`xhrPending` 记录每个 XHR 当前登记中的请求，再次 `send` 时先结束上一个登记。若原 `send` 同步抛错（如未 `open` 或重复 `send`），请求没有发出且不会触发 `loadend`，模块移除编号并重新抛出异常。同步 XHR 会在 `send` 返回前派发 `loadend`，因此登记与监听必须在调用原 `send` 之前完成。
- **`scroll`**：滚动动画结束后取快照 `moved`，据此计算位移并判断是否派发合成 `wheel`。派发时将 `settle()` 作为 `dispatchWheel` 的等待函数，使 DOM 变化观察持续到请求与 DOM 等待结束，从而将滚轮拦截后等待请求才渲染的内容计为「页面内容有变化」。不派发时直接调用 `settle()`；`settle()` 在单次滚动中只执行一次。等待结束后取快照 `after`，据此判断边界并输出当前位置；若 `after` 与 `moved` 在滚动轴上不同，结果注明等待期间位置变化的像素数。这两次快照不能合并：只用等待前的快照，加载更多后仍会提示已到达底部；只用等待后的快照，页面重渲染重置位置时位移会被算成 0，导致误报已到达边界。
- **`settle()`**：先等待 30ms（事件处理函数常在 `await` 之后才发请求），再每 50ms 检查一次，直到没有编号大于等于 `firstId` 的进行中请求或到达上限，然后调用 `waitForDomSettled()`。如果 DOM 稳定后仍有这类请求（页面先渲染加载态，再用定时器发请求）且未到上限，重复上述等待。等待结束时如果仍有编号大于等于 `firstId` 的请求，返回形如 `[等待结果] 已等待 2.2s，仍有 1 个请求未完成：GET /api/export（已 2.2s）；页面有加载指示（progressbar）。返回的页面状态可能还未更新` 的说明：最多列出 3 个请求；加载指示取未隐藏的 `[aria-busy="true"]` 与 `[role="progressbar"]`。
- **请求地址**：同源只显示路径，跨域显示 origin 与路径，不含查询串、hash 与用户信息，超过 80 个字符时截断。由于请求地址不显示在页面上，且查询串常包含 token 或签名（如 `access_token`、`X-Amz-Signature`），按参数名脱敏无法列全，因此整体去掉查询串。

用编号而不是时间戳区分动作前后的请求，确保同一毫秒内登记的请求也能区分开。

## 依赖变更

无。

## API / 行为变更

| 符号或行为                                                     | 变更类型 | 说明                                                                                                      |
| -------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `click` / `fill` / `select` 返回前的等待                       | 修改     | 先等动作期间发起的请求，再等 DOM 稳定；DOM 稳定后又有请求时在上限内继续等                                 |
| `scroll` 返回前的等待                                          | 修改     | 滚动动画结束并派发合成 `wheel`（如有）后，等待动作期间发起的请求与 DOM 稳定；位移按等待前的位置计算       |
| `scroll` 合成 `wheel` 的变化检测                               | 修改     | 观察 DOM 变化直到请求与 DOM 等待结束                                                                      |
| 工具结果 `waitResult` 字段                                     | 新增     | 等待结束时仍有动作期间发起的请求未完成时出现；地址不含查询串、hash 与用户信息                             |
| 页面 `window.fetch` / `XMLHttpRequest.prototype.open` / `send` | 修改     | 首次动作时包装；只登记动作期间开始的请求，动作之外的 `fetch` 直接返回原函数的结果                         |

## 风险与兼容

- **改写页面全局对象**：如果页面在首次动作之后整体替换 `window.fetch`，且新函数不经过包装后的 `fetch`，后续 `fetch` 请求不计入等待，XHR 仍然计数。检查 `fetch` 是否为原生实现的页面（如对比 `fetch.toString()`）会看到非原生函数。
- **2 秒上限**：接口耗时超过 2 秒时，动作返回的仍是加载态，结果的 `waitResult` 会说明仍有请求未完成，Agent 需要再取一次状态。模型调用一次通常需要数秒，再次取状态时多数接口已返回；如果上限过长，每次遇到慢请求或长轮询的动作都会变慢。
- **读取响应副本**：动作期间，`clone()` 会让浏览器同时向页面和副本提供响应体；页面不读取响应体时副本仍会读取，页面取消响应体后连接也需要等动作结束才关闭。副本读取最长持续到最后一个进行中的动作结束（约 2.6 秒；handler 未调用 `settle()` 时最长 10 秒）。动作期间页面取消了不结束的非 SSE 流时，由于副本仍在读取，动作会等到上限并在 `waitResult` 中列出该请求。
- **页面在包装之前缓存了 `fetch` 引用**（例如模块初始化时 `const f = window.fetch`）：通过该引用发出的请求不计数。XHR 包装的是原型，不受影响。
- **耗时增加**：页面没有请求时，`click`、`fill`、`select` 多出 30ms 的登记等待时间；`scroll` 在滚动结束后还要等待 DOM 稳定，每次多出约 30ms + 150ms。
- **轮询、埋点、预取请求**：按开始时间区分请求时，动作期间开始的轮询以及动作触发的埋点或预取请求也会被等待，最长到 2 秒上限。
- **DOM 稳定之后才发出的请求**：在输入防抖超过约 150ms 等情况下，请求在 `settle()` 返回之后才发出，不会被等待，也不会出现在 `waitResult` 中。
- **合成 `wheel` 的变化检测**：有请求未完成时观察时间变长，与滚轮无关的 DOM 变化（如轮播、时钟）更容易被计为「页面内容有变化」。

## 备选方案（未采用）

- **提供 `wait` 动作，由模型决定等待时长**：不改写页面全局对象，但每次加载都要模型多调用一步，且模型必须判断当前是否为加载态。
- **固定延长 `waitForDomSettled` 的等待时间**：所有动作都会变慢，且接口耗时不固定时仍然不可靠。
- **使用 `PerformanceObserver` / Resource Timing 判断进行中的请求**：Resource Timing 条目在响应体结束后才生成，进行中的请求没有条目（Chromium 上实测 fetch、XHR、流式响应、SSE 均如此），无法用于动作后等待。
- **使用扩展的 `chrome.webRequest`**：能看到进行中的请求且不改写页面全局对象，但需要宿主扩展声明 `webRequest` 权限；本包作为页面内 SDK 运行时没有扩展，仍需要页面内实现。
- **使用 `pipeThrough` 包装响应体并返回新的 `Response`，以页面自身的读取判断结束**：不需要副本，取消也能直接传到源流；但新 `Response` 的 `url`、`redirected`、`type` 与原响应不同，且页面不读取响应体时请求永远无法判定结束。
