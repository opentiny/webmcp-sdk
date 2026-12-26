# Design：动作后等待动作期间发起的请求

## 方案概述

`utils/network.ts` 负责请求登记与动作后等待。首次执行动作时，模块包装页面的 `window.fetch` 与 `XMLHttpRequest.prototype.open` / `send`。动作执行前调用 `beginAction()`：记下下一个请求编号 `firstId`，并将进行中的动作数 `activeActions` 加 1。在动作期间开始的请求会分配单调递增编号，连同方法、URL（按当时的 `document.baseURI` 解析的绝对地址，见 `REQ-20261215-display-url-omission`）与开始时间记录到进行中集合 `inflight`，并在结束时移除；没有进行中的动作时，请求不登记，`fetch` 直接返回原函数的结果。动作执行后调用 `settle()`，只等待编号大于等于 `firstId` 的请求。等待结束时如果仍有这类请求未完成，`settle()` 返回的结果带说明文字，handler 通过 `withSettleNote` 将其写入结果的 `waitResult` 字段（`settle()` 结果中的其他字段见 `REQ-20261214-action-feedback`）。`settle()` 结束时将 `activeActions` 减 1；减到 0 时清空所有登记。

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
    P->>N: 请求结束（fetch 的 Resource Timing 条目 / XHR loadend）
    N->>N: waitForDomSettled()
  end
  N->>N: 生成仍未完成的请求说明
  N->>N: 动作数 -1，为 0 时清空登记
  N->>H: 结果（waitResult 为说明或 undefined）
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

无新公开类型。模块内状态包括：`inflight: Map<number, { method, url, startedAt }>`、`seq: number`、`installed: boolean`、`activeActions: number`、`resourceTimingSupported: boolean`、`awaitingTiming: Map<number, { urls, startTime }>`、`timingEntries: PerformanceEntry[]`、`xhrPending: WeakMap<XMLHttpRequest, () => void>`。

```typescript
export function beginAction(options?: number | BeginActionOptions): {
  settle(): Promise<ActionSettleResult>
  feedback(waitResult?: string): ActionSettleResult
  wait(patch?: BeginActionOptions): Promise<string | undefined>
  touch(): void
  dispose(): void
}
// BeginActionOptions: maxWaitMs/deadlineMs/settleTime/domTimeout/abandonMs/isCancelled
export function withSettleNote<T>(res: T, settled: ActionSettleResult): T
// utils/scroll.ts
export function dispatchWheel(target, delta, wait = waitForDomSettled): Promise<{ prevented; mutated }>
```

- **登记范围**：`track()` 在 `activeActions` 为 0 时不登记。动作开始前已在进行的请求编号小于 `firstId`，动作之外开始的请求不登记，两者都不影响 `settle()`。若 handler 在 `beginAction()` 之后提前返回（如 `fill` 目标不可填写）或抛错而未调用 `settle()`，`beginAction()` 设置的 10 秒兜底定时器会在超时后按动作已结束处理。
- **登记的清空**：`activeActions` 减到 0 时清空 `inflight`、`awaitingTiming` 与 `timingEntries`。后续动作只等待自己期间开始的请求，之前的登记不再需要；清空也使永远等不到结束信号的登记不会累积。
- **`fetch`**：包装函数在有进行中动作时分配编号，在调用原函数之前记下请求的绝对地址（`new URL(url, document.baseURI).href`）与 `performance.now()`，放入 `awaitingTiming`。`fetch` 的 Promise 在响应头到达时即落定，而页面通常要等响应体收完才能渲染结果，因此模块以浏览器产出的 Resource Timing 条目作为结束信号：安装时创建 `PerformanceObserver`（`type: 'resource'`），动作期间把 `initiatorType` 为 `fetch` 的条目放入 `timingEntries`，再用条目结束 `awaitingTiming` 中地址相同、开始时间不晚于条目 `startTime` 的登记；符合的登记有多个时，结束开始时间最晚的一个。条目的 `startTime` 与登记时取的 `performance.now()` 来自同一时钟、按同一精度截断，条目不会早于登记，但可能相等（Chrome 158 实测 200 个请求，差值最小为 0），因此比较不留误差。动作开始前发起的请求，条目 `startTime` 在调用 `fetch` 期间取得，不晚于 `beginAction()` 时取的 `batchStart`（没有进行中的动作时开始的动作才更新）；动作期间的登记不早于 `batchStart`。两者只在同一精度区间内可能相等：`select`、只读输入框的 `fill` 在 `beginAction()` 后同步派发事件，处理函数发出的请求可能与 `beginAction()` 落在同一区间（显式开启 fast 通道时同步派发，click/fill 同样依赖此保护；simulated 保留动画延时）。为此包装函数在动作之外调用原 `fetch` 返回后记下 `performance.now()` 与地址，只保留最近一个时刻的记录；`beginAction()` 时若该时刻等于 `batchStart`，把这些地址放入 `preActionHrefs`。`startTime` 等于 `batchStart` 的条目先抵消 `preActionHrefs` 中的同地址请求，再参与匹配。条目无法区分属于哪个请求时，这样做让动作多等（至多到上限），而不是提前结束动作期间的请求；代价是动作前的请求在调用期间跨过精度区间、条目 `startTime` 早于 `batchStart` 时，它在 `preActionHrefs` 中的记录不会被抵消，会抵消动作期间同一时刻同地址请求的条目，使该请求等到上限并列入 `waitResult`。一个条目可以结束的登记，都是开始时间不晚于该条目的登记，开始越早的条目可选的登记越少；每次选开始最晚的登记，把开始较早的登记留给开始较早的条目，同一地址的请求乱序完成时（如向同一个 GraphQL 地址先后提交的两个查询，后提交的先完成），已产出的条目都能结束对应数量的登记。页面先安装的异步封装推迟调用原生 `fetch` 时，条目结束的可能不是它自己的请求，但结束的登记数量不变。条目可能早于响应头回调到达，因此未匹配的条目保留到动作结束。工具不读取响应体，页面对响应体的读取与取消直接作用于源流。Chrome 158 实测：条目在响应体接收完毕时产出，页面不读取响应体（含 4MB 响应体）、响应头到达后中止、页面取消不结束的流、网络错误与响应头到达前中止时都会产出，`PerformanceObserver` 回调在 6ms 内到达；条目的 `name` 是请求的初始地址（重定向不改变，保留 hash），跨域请求与 HTTP 缓存命中也有条目，`data:`、`blob:` 地址没有条目。
- **`fetch` 只计到响应头的情况**：以下情况在响应头到达时移除编号——`content-type` 为 `text/event-stream`（不会结束）；`response.url` 为空，包括页面封装合成的 `Response`（没有网络请求，也没有条目）和 `no-cors` 的不透明响应（有网络请求和条目，Chrome 实测条目的 `name` 为请求的初始地址，但页面读不到响应体，等待响应体结束不会让页面状态更新）；地址不是 http(s)；环境不支持 `PerformanceObserver` 的 `resource` 类型。页面在包装前安装的 `fetch` 封装可能改写请求地址，此时条目的 `name` 是改写后的地址，与 `response.url` 一致（未重定向时），因此响应头到达后把 `response.url` 加入该登记的候选地址并重新匹配。改写后又发生重定向时，条目的 `name` 是改写后的地址（Chrome 实测），工具看到的地址与 `response.url` 都与它不同，该请求等到上限并列入 `waitResult`。不提供兜底匹配：用没有被任何登记认领的条目结束这类登记时，不透明响应、响应头前失败的请求，以及通过缓存的原生 `fetch` 引用发出的请求，也会产出没人认领的条目，会让请求在完成前被判定结束。包装函数解析请求目标时，`fetch(null)` 与原生一样按地址 `null` 处理；参数无法转换为地址（如 `toString` 抛错）时，原生 `fetch` 返回失败的 Promise 而不是同步抛错，包装函数原样转发、不登记。请求失败时移除编号；原函数同步抛错时（原生 `fetch` 不会，页面先安装的封装可能会）移除编号并重新抛出异常。
- **XHR**：包装 `open` 记录方法与 URL（在 `open` 时解析为绝对地址，与浏览器一致）；包装 `send` 分配编号并注册 `loadend` 监听，当 `loadend` 派发且 `readyState` 为 `DONE` 时移除编号并注销监听。`xhrPending` 记录每个 XHR 当前登记中的请求。`open()` 会终止进行中的请求且不派发 `loadend`（Chrome 实测），因此包装的 `open` 在原 `open` 成功返回后结束该 XHR 上一个登记。对已收到响应头的 XHR 调用 `open()` 时，原 `open` 返回前会同步派发 `readyState` 为 `OPENED` 的 `readystatechange`，页面可以在处理函数里调用 `send`（Chrome 实测）；因此包装的 `open` 在调用原 `open` 之前先从 `xhrPending` 移除上一个登记并记下新的方法与 URL，使这次 `send` 被登记。原 `open` 在终止请求之前校验参数，抛错时上一个请求不受影响，模块恢复上一个登记与请求信息。调用 `send` 时该 XHR 仍有登记，说明上一个请求未结束且之后没有调用 `open`：原 `send` 会抛出 `InvalidStateError`，上一个请求继续进行（Chrome 实测），因此直接调用原函数，不登记、不结束上一个登记。如果页面在上一个请求的 `load` 或 `readystatechange` 处理函数里复用同一个 XHR 再次 `open`、`send`，上一个请求的 `loadend` 会在之后才派发，此时 `readyState` 为 `OPENED`（Chrome 实测），不属于当前请求。调用 `send` 时 `readyState` 不是 `OPENED`（未调用 `open`，包括复用已结束的 XHR），原 `send` 抛出 `InvalidStateError`、请求没有发出，因此直接调用原函数、不登记。登记后原 `send` 同步抛错时（同步 XHR 的网络错误），不会触发 `loadend`，模块移除编号并重新抛出异常。同步 XHR 会在 `send` 返回前派发 `loadend`，因此登记与监听必须在调用原 `send` 之前完成。
- **`scroll`**：滚动动画结束后取快照 `moved`，据此计算位移并判断是否派发合成 `wheel`。派发时将 `settle()` 作为 `dispatchWheel` 的等待函数，使 DOM 变化观察持续到请求与 DOM 等待结束，从而将滚轮拦截后等待请求才渲染的内容计为「页面内容有变化」。不派发时直接调用 `settle()`；`settle()` 在单次滚动中只执行一次。等待结束后取快照 `after`，据此判断边界并输出当前位置；若 `after` 与 `moved` 在滚动轴上不同，结果注明等待期间位置变化的像素数；派发合成 `wheel` 时结果同样附带该说明。这两次快照不能合并：只用等待前的快照，加载更多后仍会提示已到达底部；只用等待后的快照，页面重渲染重置位置时位移会被算成 0，导致误报已到达边界。
- **`settle()`**：30ms 登记、请求/可见加载指示轮询、DOM 静默都受同一绝对截止时间约束（min(started + maxWaitMs, deadlineMs)）。每 50ms 轮询请求和新出现或激活的可见 aria-busy/progressbar；DOM 静默默认 150ms、单次最多 600ms。预算耗尽后不再进入 DOM 等待，取消谓词快速退出。wait(patch) 不释放句柄，供 batch 跨步骤重用同一 firstId；settle() 最终释放，dispose() 幂等，touch() 保活，batch 将 abandonMs 延长至 deadline + 5s，避免 10s 兜底误清理合法长批次。未完成请求仍由 waitResult 说明（不含查询串、hash 和用户信息）。
- **请求地址**：不带用户信息的同源地址只显示路径，其他地址显示 origin 与路径，不含查询串、hash 与用户信息，超过 80 个字符时截断。由于请求地址不显示在页面上，且查询串常包含 token 或签名（如 `access_token`、`X-Amz-Signature`），按参数名脱敏无法列全，因此整体去掉查询串。删去内容的位置标出 `…`，格式见 `REQ-20261215-display-url-omission`。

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
- **整页跳转**：请求等待结束后如果动作触发的整页跳转仍在进行，继续等待，上限为 8 秒，见 `REQ-20261223-action-navigation-wait`。
- **2 秒上限**：接口耗时超过 2 秒时，动作返回的仍是加载态，结果的 `waitResult` 会说明仍有请求未完成，Agent 需要再取一次状态。模型调用一次通常需要数秒，再次取状态时多数接口已返回；如果上限过长，每次遇到慢请求或长轮询的动作都会变慢。
- **依赖 Resource Timing 判断 `fetch` 结束**：浏览器没有为某个请求产出条目时，该请求在动作内一直算作未完成，动作等到 2 秒上限并在 `waitResult` 中列出它。已知情况：页面先安装的封装不发网络请求、直接返回带 `url` 的 `Response`（如缓存的响应副本）；页面封装既改写地址、请求又发生重定向。上述 Chrome 实测之外的浏览器（Firefox、Safari）是否为中止、取消的请求产出条目未验证，没有产出时同样等到上限。
- **页面在包装之前缓存了 `fetch` 引用**（例如模块初始化时 `const f = window.fetch`）：通过该引用发出的请求不计数。XHR 包装的是原型，不受影响。
- **耗时增加**：页面没有请求时，`click`、`fill`、`select` 多出 30ms 的登记等待时间；`scroll` 在滚动结束后还要等待 DOM 稳定，每次多出约 30ms + 150ms。
- **轮询、埋点、预取请求**：按开始时间区分请求时，动作期间开始的轮询以及动作触发的埋点或预取请求也会被等待，最长到 2 秒上限。
- **DOM 稳定之后才发出的请求**：在输入防抖超过约 150ms 等情况下，无可见加载指示时，请求在 `settle()` 返回之后才发出，不会被等待，也不会出现在 `waitResult` 中。
- **合成 `wheel` 的变化检测**：有请求未完成时观察时间变长，与滚轮无关的 DOM 变化（如轮播、时钟）更容易被计为「页面内容有变化」。

## 备选方案（未采用）

- **提供 `wait` 动作，由模型决定等待时长**：不改写页面全局对象，但每次加载都要模型多调用一步，且模型必须判断当前是否为加载态。
- **固定延长 `waitForDomSettled` 的等待时间**：所有动作都会变慢，且接口耗时不固定时仍然不可靠。
- **只用 `PerformanceObserver` / Resource Timing 发现请求**：条目在请求结束后才产出，进行中的请求没有条目（Chromium 上实测 fetch、XHR、流式响应、SSE 均如此），无法知道有哪些请求在进行。因此请求的开始仍由包装函数登记，Resource Timing 只用于判断 `fetch` 的结束。
- **读取 `response.clone()` 的响应体判断 `fetch` 结束**：`clone()` 把响应体分成两个分支，浏览器只有在两个分支都取消时才取消源流；副本读取期间，页面对响应体调用 `cancel()` 不会关闭网络连接，不结束的非 SSE 流会持续下载（Chrome 实测）。响应头晚于动作结束到达时，副本还会在没有动作的情况下继续读取。包装前安装的封装返回响应体已锁定的 `Response` 时，`clone()` 抛错，无法判断结束。
- **使用扩展的 `chrome.webRequest`**：能看到进行中的请求且不改写页面全局对象，但需要宿主扩展声明 `webRequest` 权限；本包作为页面内 SDK 运行时没有扩展，仍需要页面内实现。
- **使用 `pipeThrough` 包装响应体并返回新的 `Response`，以页面自身的读取判断结束**：不需要副本，取消也能直接传到源流；但新 `Response` 的 `url`、`redirected`、`type` 与原响应不同，且页面不读取响应体时请求永远无法判定结束。

## 后续扩展（2026-12-04）

显式开启 fast 时无派发前动画硬等待；默认 simulated 保留原交互路径。batch 的共享作用域、等待分级与统一 deadline 见 [batch / fast Spec](../REQ-20261204-batch-steps-fast-exec/design.md)。默认数字签名仍兼容，单步 maxWaitMs=2000；所有阶段共用预算，不再在网络预算耗尽后叠加静默窗。

DOM 静默与批次可见态监听过滤 SDK 自身遮罩/高亮层的 MutationRecord，避免光标动画被当成业务页面变化；沿用滚轮观察器同一过滤逻辑。

### 等待说明补充

到单次等待上限时，存在未完成请求或仍有可见加载指示都会返回waitResult。batch普通每次wait/settle同样保留默认2000ms上限，并与整批deadline取较小值；步骤和顶层快照分别保留历史/最近等待说明。

批处理复用请求作用域时，普通等待同一请求从首次参与等待起最多阻塞 2 秒（`ready` 使用整批剩余 deadline），后续等待保留未完成说明并继续追踪新请求及可见加载指示。详见 REQ-20261204-batch-steps-fast-exec。

动作前已常驻的加载指示和带 aria-valuenow 的确定进度条不阻塞。仅新出现或激活的可见指示参与等待，同一节点在单批普通等待内最多阻塞 2 秒（`ready` 使用整批剩余 deadline）。

显式依赖屏障 `settle: 'ready'` 仅用于 batch，复用同一作用域，等待所有可观测未完成请求及新增/激活可见加载指示（包含先前已用尽普通 2 秒上限的活动），再等待 DOM 静默；整批 deadline 耗尽即停止后继步骤，不保证无信号迟发的业务副作用。普通单步和批内等待保持上述兼容时限。
