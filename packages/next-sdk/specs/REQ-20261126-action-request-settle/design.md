# Design：动作后等待动作期间发起的请求

## 方案概述

新增 `utils/network.ts`。第一次执行动作时包装页面的 `window.fetch` 与 `XMLHttpRequest.prototype.open` / `send`。动作执行前调用 `beginAction()`：记下下一个请求编号 `firstId`，并把进行中的动作数加一。动作进行期间开始的请求分配单调递增编号，连同方法、URL、开始时间放入进行中集合，结束时移除；没有进行中的动作时，请求不登记，`fetch` 直接返回原函数的结果。动作执行后调用 `settle()`，只等待编号不小于 `firstId` 的请求。等待结束时仍有这类请求，`settle()` 返回说明文字，handler 通过 `withSettleNote` 把它写入结果的 `waitResult` 字段；`settle()` 结束时动作数减一，减到 0 时取消所有响应副本读取。

```mermaid
sequenceDiagram
  participant H as handler
  participant N as network.ts
  participant P as 页面
  H->>N: beginAction()（安装计数，记下 firstId，动作数 +1）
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

| 路径                                              | 职责                                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `packages/next-sdk/page-tools/utils/network.ts`   | 请求计数与 `beginAction()` / `settle()`                                 |
| `packages/next-sdk/page-tools/utils/scroll.ts`    | `dispatchWheel` 增加等待函数参数，观察 DOM 变化到等待结束               |
| `packages/next-sdk/page-tools/handlers/click.ts`  | `waitForDomSettled()` 换成 `settle()`                                   |
| `packages/next-sdk/page-tools/handlers/fill.ts`   | 同上                                                                    |
| `packages/next-sdk/page-tools/handlers/select.ts` | 同上                                                                    |
| `packages/next-sdk/page-tools/handlers/scroll.ts` | 滚动动画结束后调用 `settle()`；派发合成 `wheel` 时把 `settle()` 传给 `dispatchWheel` |
| `docs/webmcp-sdk/page-agent-tool.md`              | 用户文档                                                                |
| `packages/next-sdk/skills/page-agent/SKILL.md`    | 编码 Agent Skill                                                        |

## 核心数据结构 / 类型定义

无新公开类型。模块内状态：`inflight: Map<number, { method, url, startedAt }>`、`seq: number`、`installed: boolean`、`activeActions: number`、`bodyReaders: Map<number, ReadableStreamDefaultReader>`、`xhrPending: WeakMap<XMLHttpRequest, () => void>`。

```typescript
export function beginAction(maxWaitMs = 2000): { settle(): Promise<string | undefined> }
export function withSettleNote<T>(res: T, note: string | undefined): T
// utils/scroll.ts
export function dispatchWheel(target, delta, wait = waitForDomSettled): Promise<{ prevented; mutated }>
```

- **登记范围**：`track()` 在 `activeActions` 为 0 时不登记。动作开始前已在进行的请求编号小于 `firstId`，动作之外开始的请求不登记，两者都不影响 `settle()`。handler 在 `beginAction()` 之后提前返回（如 `fill` 的目标不可填写）或抛错时不会调用 `settle()`，`beginAction()` 设 10 秒兜底定时器，到时按动作已结束处理。
- **`fetch`**：包装函数分配编号并调用原函数。响应到达后读取 `response.clone()` 的响应体直到结束，再移除编号；`fetch` 的 Promise 在响应头到达时就落定，页面要等响应体收完才能渲染。`content-type` 为 `text/event-stream` 的响应不会结束，在响应头到达时移除编号。请求失败时立即移除。响应体已被读取或已锁定（包装前已安装的 `fetch` 封装可能这样返回）导致 `clone()` 抛错时，按已结束处理；读取副本的步骤不抛错，否则页面会拿到失败的 `fetch`。
- **副本读取的结束**：`activeActions` 减到 0 时，对 `bodyReaders` 中所有副本调用 `cancel()` 并移除对应编号。之后的动作只等自己期间开始的请求，不再需要这些副本。`clone()` 把响应体分成两个分支，只有两个分支都取消时源流才取消：副本一直读取时，页面对响应体调用 `cancel()` 后网络连接仍不关闭，不结束的非 SSE 流（如以 `text/plain` 返回的生成接口）会被一直下载（Chrome 实测：页面的 `cancel()` 立即完成，但服务端连接直到副本取消才关闭；Node 的 Streams 实现中页面的 `cancel()` 一直不完成）。
- **XHR**：包装 `open` 记录方法与 URL；包装 `send` 分配编号并注册 `loadend` 监听，`loadend` 派发时 `readyState` 为 `DONE` 才移除编号并注销监听。页面在上一个请求的 `load` / `readystatechange` 处理函数里复用同一个 XHR 再次 `send` 时，上一个请求的 `loadend` 在之后才派发，此时 `readyState` 为 `OPENED`（Chrome 实测），不属于本次请求；`xhrPending` 记录每个 XHR 当前登记中的请求，再次 `send` 时先结束上一个登记。原 `send` 同步抛错（未 `open`、重复 `send`）时请求没有发出、不会触发 `loadend`，移除编号后重新抛出。同步 XHR 会在 `send` 返回前派发 `loadend`，所以登记与监听必须在调用原 `send` 之前完成。
- **`scroll`**：滚动动画结束后取快照 `moved`，据此计算位移、判断是否派发合成 `wheel`；派发时把 `settle()` 作为 `dispatchWheel` 的等待函数，DOM 变化观察到请求与 DOM 等待结束，滚轮处理函数拦截事件后等请求返回才渲染的内容会计为「页面内容有变化」；不派发时直接调用 `settle()`。`settle()` 只执行一次。等待结束后取快照 `after`，据此判断边界、输出当前位置，`after` 与 `moved` 在滚动轴上不同时，结果注明等待期间位置变化的像素数。两次快照不能合并：只在等待前取，加载更多后仍会提示已到达底部；只在等待后取，页面重渲染重置位置时位移算成 0，会误报已到达边界。
- **`settle()`**：先等 30ms（事件处理函数常在 `await` 之后才发请求），再每 50ms 检查一次，直到没有编号 ≥ `firstId` 的进行中请求或到达上限，然后调用 `waitForDomSettled()`；DOM 稳定后仍有这类请求（页面先渲染加载态，再用定时器发请求）且未到上限时，重复上述等待。结束时仍有编号 ≥ `firstId` 的请求，返回形如 `[等待结果] 已等待 2.2s，仍有 1 个请求未完成：GET /api/export（已 2.2s）；页面有加载指示（progressbar）。返回的页面状态可能还未更新` 的说明：最多列 3 个请求；加载指示取未隐藏的 `[aria-busy="true"]`、`[role="progressbar"]`。
- **请求地址**：同源只显示路径，跨域显示 origin + 路径，不含查询串、hash 与用户信息，超过 80 个字符截断。请求地址不在页面上显示，查询串常带 token、签名（如 `access_token`、`X-Amz-Signature`）；按参数名脱敏无法列全，因此整体去掉查询串。

用编号而不是时间戳区分动作前后的请求：同一毫秒内登记的请求也能区分开。

## 依赖变更

无。

## API / 行为变更

| 符号或行为                                                     | 变更类型 | 说明                                                                                                        |
| -------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `click` / `fill` / `select` 返回前的等待                       | 修改     | 先等动作期间发起的请求，再等 DOM 稳定；DOM 稳定后又有请求时在上限内继续等                                   |
| `scroll` 返回前的等待                                          | 修改     | 滚动动画结束并派发合成 `wheel`（如有）后，等动作期间发起的请求与 DOM 稳定；位移按等待前的位置计算           |
| `scroll` 合成 `wheel` 的变化检测                               | 修改     | 观察 DOM 变化到请求与 DOM 等待结束                                                                          |
| 工具结果 `waitResult` 字段                                     | 新增     | 等待结束时仍有动作期间发起的请求未完成时出现；地址不含查询串、hash 与用户信息                               |
| 页面 `window.fetch` / `XMLHttpRequest.prototype.open` / `send` | 修改     | 首次动作后被包装；只登记动作期间开始的请求，动作之外的 `fetch` 直接返回原函数的结果                         |

## 风险与兼容

- **改写页面全局对象**：页面之后整体替换 `window.fetch`、且新函数不经过包装后的 `fetch` 时，`fetch` 请求不再计数，XHR 仍然计数。检查 `fetch` 是否为原生实现的页面（如对比 `fetch.toString()`）会看到非原生函数。
- **2 秒上限**：接口超过 2 秒时，动作返回的仍是加载态，结果的 `waitResult` 说明仍有请求未完成，Agent 需要再取一次状态。模型调用一次通常就要数秒，再取状态时多数接口已经返回；上限越长，每次遇到慢请求或长轮询的动作都越慢。
- **读取响应副本**：动作期间，`clone()` 让浏览器同时向页面和副本提供响应体，页面不读取响应体时副本仍会读取，页面取消响应体后连接也要等动作结束才关闭。副本读取最长持续到最后一个进行中的动作结束（约 2.6 秒；handler 未调用 `settle()` 时最长 10 秒）。动作期间页面取消了不结束的非 SSE 流时，副本仍在读取，动作会等到上限并在 `waitResult` 里列出该请求。
- **页面在包装之前缓存了 `fetch` 引用**（例如模块初始化时 `const f = window.fetch`）：通过该引用发出的请求不计数。XHR 包装的是原型，不受影响。
- **耗时增加**：没有请求时多 30ms；`scroll` 原来不等待 DOM 稳定，现在每次多出约 30ms + 150ms。
- **轮询、埋点、预取请求**：按开始时间区分请求，动作期间开始的轮询，以及动作触发的埋点或预取请求，也会被等待，最长到上限。
- **DOM 稳定之后才发出的请求**：输入防抖超过约 150ms 等情况下，请求在 `settle()` 返回之后才发出，不会被等待，也不会出现在 `waitResult` 中。
- **合成 `wheel` 的变化检测**：有请求未完成时观察时间变长，与滚轮无关的 DOM 变化（轮播、时钟）更可能被计为「页面内容有变化」。

## 备选方案（未采用）

- **提供 `wait` 动作，由模型决定等多久**：不改写页面全局对象，但每次加载都要模型多调用一步，且模型需要判断当前是否为加载态。
- **固定延长 `waitForDomSettled` 的时间**：所有动作都变慢，接口时长不固定时仍不可靠。
- **用 `PerformanceObserver` / Resource Timing 判断进行中的请求**：Resource Timing 条目在响应体结束后才生成，进行中的请求没有条目（在 Chromium 上实测 fetch、XHR、流式响应、SSE 均如此），无法用于等待。
- **扩展的 `chrome.webRequest`**：能看到进行中的请求且不改写页面全局对象，但需要宿主扩展声明 `webRequest` 权限；本包作为页面内 SDK 运行时没有扩展，仍需要页面内实现。
- **用 `pipeThrough` 包装响应体并返回新的 `Response`，以页面自己的读取判断结束**：不需要副本，取消也能直接传到源流；但新 `Response` 的 `url`、`redirected`、`type` 与原响应不同，页面不读取响应体时请求永远不算结束。
