# Spec：动作后等待动作期间发起的请求

## 元信息

- 状态：开发中
- 主责包：`packages/next-sdk`
- 关联 Issue：无

## 背景

`click`、`fill`、`select` 执行后调用 `waitForDomSettled()`：150ms 内没有 DOM 变化即视为稳定，最长等 600ms，然后采集页面状态。`scroll` 只等待滚动动画结束。

点击搜索、切换筛选、滚到底部加载更多时，页面先显示加载态，接口返回后才渲染结果。接口耗时超过上述时间时，动作返回的 Diff 只有「搜索中…」或旧数据，Agent 需要再调用一次 `browserState`，或改用 `executeJavascript` 查询结果。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/utils/dom.ts`：`waitForDomSettled`
- `packages/next-sdk/page-tools/handlers/{click,fill,select,scroll}.ts`
- Claude in Chrome 提供 `wait` 动作，由模型决定等待时长
- Playwright MCP、Stagehand、Nanobrowser 在动作后等待本次动作期间发起的请求，上限分别为 5s、5s、1.5s；Nanobrowser 在动作结果里列出未完成的请求

## 范围

### In Scope

- `click`、`fill`、`select`、`scroll` 执行后，等待动作期间页面通过 `fetch` / `XMLHttpRequest` 发起的请求结束，再执行原有的 DOM 稳定等待。
- `fetch` 计到响应体接收完毕；`content-type` 为 `text/event-stream` 的响应只计到响应头。
- 按请求的开始时间区分：动作开始前已在进行的请求不计入；动作期间开始的请求都计入，不区分是否由动作触发。
- 等待请求的上限 2 秒，超过后不再等待请求，继续执行 DOM 稳定等待。
- `scroll` 在滚动结束、派发合成 `wheel` 事件（如有）之后开始等待。滚动位移按等待前的位置计算；边界提示与当前位置按等待后的位置判断；等待期间滚动位置变化时，结果注明变化的像素数。
- 等待结束时仍有动作期间发起的请求未完成，工具结果增加 `waitResult` 字段：请求数、前 3 个请求的方法、URL 与已耗时；页面有可见的 `[aria-busy="true"]` 或 `[role="progressbar"]` 时一并注明。

### Out of Scope

- `hover`、`browserState`、`executeJavascript`。
- WebSocket、通过 `EventSource` 建立的 SSE、`navigator.sendBeacon`、图片等资源加载，以及由定时器延迟渲染的内容。
- 新增 `wait` 动作或可配置的等待上限。超过上限的加载由模型根据 `waitResult` 再取一次状态。
- 同源 iframe 内页面发起的请求。

## 用户故事与验收标准

1. 作为 Agent，我点击「查询」后希望返回的状态里已有查询结果，而不是加载态。
   - 验收：点击处理函数发起 800ms 后返回的 `fetch`，`handleClick` 返回前 DOM 已渲染结果。
2. 作为 Agent，我希望页面上的轮询或长连接不让每次动作都等到上限。
   - 验收：动作开始前发起、10 秒后才返回的请求，不让 `handleClick` 的耗时超过 1.5 秒。
3. 作为 Agent，我希望响应头先到、响应体后到的接口也能等到结果。
   - 验收：`fetch` 立即返回响应头、响应体 600ms 后到达时，`handleClick` 返回前 DOM 已渲染结果。
4. 作为 Agent，加载超过上限时，我希望知道还有请求没完成。
   - 验收：点击发起 5 秒才返回的请求时，`handleClick` 在 3 秒内返回，结果含「仍有 1 个请求未完成」、请求的方法与路径，以及页面上的 `progressbar`。
5. 作为 Agent，我希望动作建立的 SSE 连接不让动作等到上限。
   - 验收：点击后通过 `fetch` 建立 `text/event-stream` 连接，`handleClick` 在 1 秒内返回，结果不含未完成请求的说明。
6. 作为 Agent，我希望滚动触发加载时，滚动结果仍如实反映这次滚动。
   - 验收：容器滚动 300px 后，页面请求数据并把位置重置回顶部，结果含「垂直滚动 300px」与等待期间位置变化 -300px，不含「已到达」。
   - 验收：滚到底部后加载更多、内容变长，结果不含「已到达底部」。
   - 验收：加载更多的请求超过上限时，`scroll` 结果含「仍有 1 个请求未完成」与请求路径。
   - 验收：页面在滚轮处理函数里请求下一页，`handleScroll` 返回前 DOM 已渲染下一页内容。
7. 作为页面开发者，我希望请求计数不改变页面请求的结果，也不因异常请求让动作等到上限。
   - 验收：点击触发的 XHR 800ms 后返回时，`handleClick` 返回前 DOM 已渲染结果。
   - 验收：包装前已安装的 `fetch` 封装返回响应体已被读取的 `Response` 时，页面的 `fetch` 照常成功，`handleClick` 在 1 秒内返回且结果不含未完成请求的说明。
   - 验收：XHR 的 `send` 同步抛出 `InvalidStateError` 时，`handleClick` 在 1 秒内返回且结果不含未完成请求的说明。

## 非功能要求

- 不新增公开 API 或配置项。
- 包装后的 `fetch` / `send` 原样转发参数、返回值与异常，不改变请求行为；读取响应副本失败时不影响页面的 `fetch`。
- 页面上没有请求时，额外等待只有 30ms 的请求登记时间。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md` 与 `skills/page-agent/SKILL.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
