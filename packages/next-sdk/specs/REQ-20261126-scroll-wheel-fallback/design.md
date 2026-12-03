# Design：scroll 在自行处理滚轮的区域派发滚轮事件

## 方案概述

`handleScroll` 按现有逻辑选择滚动目标并滚动。滚动目标是 `window` 且没有位移时，再派发一次合成 `WheelEvent`，根据页面是否响应决定结果文案。

```mermaid
flowchart TD
  A[scroll 按现有逻辑滚动] --> B{目标是 window 且位移为 0?}
  B -->|否| R[现有结果文案]
  B -->|是| C[目标元素：index 元素，或 pageElementFromPoint 视口中心]
  C --> D[dispatchWheel：距离按 findClippingAncestor 的可视尺寸换算]
  D --> E{页面 DOM 有变化?}
  E -->|是| F[已向 … 派发滚轮事件，页面内容有变化]
  E -->|否| H{preventDefault?}
  H -->|是| I[页面拦截了滚轮事件但内容没有变化，可能已到达边界]
  H -->|否| G[原边界提示 + 派发后页面也没有变化]
```

## 涉及模块 / 文件

| 路径                                              | 职责                                                                             |
| ------------------------------------------------- | -------------------------------------------------------------------------------- |
| `packages/next-sdk/page-tools/utils/scroll.ts`    | `findClippingAncestor`、`dispatchWheel`；`inSdkOverlay` 供命中测试与变化检测共用 |
| `packages/next-sdk/page-tools/handlers/scroll.ts` | 位移为 0 时派发滚轮事件并生成结果文案                                            |
| `packages/next-sdk/page-tools/schema.ts`          | `scroll` 描述                                                                    |
| `docs/webmcp-sdk/page-agent-tool.md`              | 用户文档                                                                         |
| `packages/next-sdk/skills/page-agent/SKILL.md`    | 编码 Agent Skill                                                                 |

## 核心逻辑

- 只在滚动目标仍是 `window` 时派发；提供 `percent` 时不派发（见 [`REQ-20261126-scroll-percent`](../REQ-20261126-scroll-percent/)）。带 `index` 且该元素自身是 `overflow: hidden`、内容超出、文档也不能滚动时，`scroll` 按 [`REQ-20261126-scroll-inner-container`](../REQ-20261126-scroll-inner-container/) 直接滚动该元素，不派发滚轮事件。
- `findClippingAncestor(el, vertical)`：从 `el` 自身沿渲染层级（`composedParent`，穿过 shadow root 与 slot）向上找该轴计算样式 `overflow` 为 `hidden` / `clip` 的元素，到 `body` 为止。自绘滚动区通常用它裁剪内容，它的可视高度就是「一屏」。
- `dispatchWheel(target, delta, wait)`：先用 `MutationObserver` 监听 `body` 子树和文档内每个 open shadow root（`body` 子树的观察不会进入 shadow root，而虚拟列表的行组件可能只改自己的 shadow DOM，变化不一定发生在目标的祖先链上）。接着派发 `bubbles`、`cancelable`、`composed` 的 `WheelEvent`（`deltaMode` 为像素，`clientX` / `clientY` 取目标中心），然后调用第三个参数 `wait` 等待页面渲染。`wait` 默认为 `waitForDomSettled()`；`handleScroll` 传入动作的 `settle()`，先等动作期间发起的请求再等 DOM 稳定（见 [`REQ-20261126-action-request-settle`](../REQ-20261126-action-request-settle/)）。`disconnect` 前用 `takeRecords()` 取回未投递的记录，最后返回 `{ prevented, mutated }`。
- 变化记录的过滤：`target` 在 SDK 遮罩或高亮层内的记录不计；`childList` 记录增删的节点全部是遮罩或高亮层（高亮层直接挂在 `body` 下，插入或移除它的记录 `target` 是 `body`）时也不计。被移除的节点已脱离文档，`closest` 只能匹配节点自身，所以遮罩内部的增删仍按 `target` 判断。
- `handleScroll` 优先按 `mutated` 报「页面内容有变化」；只有 `prevented` 时提示该区域可能已到达边界，因为自绘区域滚到末尾时通常仍会拦截滚轮，报成功会让 Agent 继续滚动。派发目标不是裁剪祖先时写成「<裁剪祖先> 内的 <目标>」。

## 依赖变更

无。

## API / 行为变更

| 符号或行为                           | 变更类型 | 说明                                                       |
| ------------------------------------ | -------- | ---------------------------------------------------------- |
| `scroll`（文档和容器都不能原生滚动） | 修改     | 额外派发一次合成滚轮事件                                   |
| `scroll` 结果文案                    | 修改     | 页面响应时说明派发位置与距离；不响应时在边界提示后追加说明 |

## 风险与兼容

- 合成事件 `isTrusted` 为 `false`，不会触发浏览器的原生滚动，只有页面脚本自己监听 `wheel` 的区域会响应，不会意外滚动其他容器。
- 页面上与滚轮无关的定时更新（如轮播、时钟）可能在等待期间改动 DOM，导致结果报「页面内容有变化」。没有动作期间发起的请求时，观察时间受 `waitForDomSettled` 上限（600ms）约束；有请求时，先等请求（最多 2 秒）再等 DOM 稳定，观察时间相应变长。
- 页面没有任何滚动区域时，多出一次滚轮事件派发；派发后的等待复用 `scroll` 返回前的请求与 DOM 等待，不额外增加等待时间。
- 只观察 open shadow root；closed shadow root 内的变化观察不到，只能依靠 `preventDefault` 判断。
- 页面在等待结束后才更新（防抖超过 150ms 且没有发出请求，或请求超过 2 秒上限）时，结果按「拦截但内容没有变化」或「没有变化」报告。
