# Spec：scroll 在自行处理滚轮的区域派发滚轮事件

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无
- 依赖：[`REQ-20261126-scroll-inner-container`](../REQ-20261126-scroll-inner-container/)

## 背景

有些滚动区域不使用原生滚动：容器设为 `overflow: hidden`，页面脚本监听 `wheel` 事件，自己平移内容或只渲染可见的行（自绘列表、日志时间线、地图、画布）。这类区域没有可修改的 `scrollTop`，`scroll` 找不到可滚动的文档或容器，只能滚动 `window`。位移为 0，结果返回「已到达底部」，而区域里还有内容。

Agent 收到「已到达底部」后会停止滚动，或改用 `executeJavascript` 自己构造 `WheelEvent` 派发。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/handlers/scroll.ts`
- `packages/next-sdk/page-tools/utils/scroll.ts`
- browser-use：JS 滚动没有位移时，通过调试协议在容器中心发送真实滚轮事件

## 范围

### In Scope

- 文档和容器都不能沿该方向原生滚动、位移为 0 时，在目标元素上派发一次合成 `WheelEvent`。目标元素：带 `index` 时为该元素；不带 `index` 时为视口中央最上层的页面元素（跳过 SDK 操作遮罩与高亮层）。
- 滚动距离：`pixels`；没有 `pixels` 时为 `numPages` × 最近的 `overflow: hidden` / `clip` 祖先的可视高度（没有这样的祖先时用视口高度）；水平方向默认 300px。
- 派发后先等待动作期间发起的请求，再等待 DOM 稳定，并检查这期间页面 DOM 是否有变化。检查范围是 `body` 子树与文档内所有 open shadow root，不计 SDK 遮罩与高亮层内的变化，也不计插入或移除这两层本身。结果分三种：
  - DOM 有变化：结果说明派发目标（目标不是裁剪祖先时写成「<裁剪祖先> 内的 <目标>」）、距离，以及「页面内容有变化」。
  - DOM 没有变化、但事件被 `preventDefault`：自绘区域滚到末尾时通常仍会拦截滚轮。结果说明派发目标与距离，并提示「页面拦截了滚轮事件，但内容没有变化，该区域可能已到达底部」（按方向为顶部 / 左边界 / 右边界）。
  - 两者都没有：保留原有的边界提示，并追加「派发滚轮事件后页面也没有变化」。
  - 三种结果中，等待期间窗口滚动位置发生变化时，都在末尾注明变化的像素数（见 [`REQ-20261126-action-request-settle`](../REQ-20261126-action-request-settle/)）。

### Out of Scope

- 检查 `isTrusted` 的页面：合成事件 `isTrusted` 为 `false`，这类页面不会响应，需要调试协议发送真实滚轮，`page-tools` 运行在页面内不具备该能力。
- 自绘区域内的位置信息（已滚过多少、还剩多少）：页面没有暴露。

## 用户故事与验收标准

1. 作为 Agent，在只响应滚轮的区域上不带编号调用 `scroll`，希望区域内容向下平移。
   - 验收：视口中央元素收到 `deltaY` = 裁剪祖先可视高度的滚轮事件；结果含「已向 <div#…> 内的 <p> 派发滚轮事件」与「页面内容有变化」。
2. 带编号时在该元素上派发，距离按它最近的裁剪祖先换算。
   - 验收：`numPages: 2`、向上，裁剪祖先高 300px 时 `deltaY` 为 -600；结果含「已向 <div#map> 内的 <span> 派发滚轮事件」。
3. 视口中央最上层是 SDK 操作遮罩时，事件派发给遮罩下面的页面元素。
4. 派发期间只有 SDK 遮罩自己的 DOM 有变化，或另一个调用清空、移除、重建高亮层时，不算页面响应。
5. 页面没有响应时，结果仍含「已到达底部」，并追加「派发滚轮事件后页面也没有变化」。
6. 滚轮处理只调用 `preventDefault`、不更新内容时，结果含「页面拦截了滚轮事件，但内容没有变化，该区域可能已到达底部」，不含「页面内容有变化」。
7. 滚轮处理不调用 `preventDefault`、只更新行组件 shadow root 内的内容时，结果含「页面内容有变化」。

## 非功能要求

- 不新增公开 API 或配置项。
- 文档或容器能原生滚动时，行为与现状一致，不派发滚轮事件。提供 `percent` 时也不派发（见 `REQ-20261126-scroll-percent`）。带 `index` 的 `overflow: hidden` 元素内容超出时，`scroll` 直接滚动该元素（见 `REQ-20261126-scroll-inner-container`），同样不派发。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md`、`skills/page-agent/SKILL.md`、`page-tools/schema.ts` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
