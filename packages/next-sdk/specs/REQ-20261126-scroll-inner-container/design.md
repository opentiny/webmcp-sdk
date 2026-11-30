# Design：scroll 滚动内部容器

## 方案概述

`handleScroll` 在滚动前先确定滚动目标，再沿用原有的位移计算与边界判断。目标选择只依赖 DOM 与计算样式，不依赖调试协议。

```mermaid
flowchart TD
  A[scroll] --> B{带 index?}
  B -->|是| C[findScrollableAncestor 从元素自身向上]
  C -->|找到| D[滚动该元素]
  C -->|到 body 仍未找到| H{文档不能滚动且元素自身 overflow:hidden 且内容超出?}
  H -->|是| D
  H -->|否| W[滚动 window]
  B -->|否| E{文档能沿该方向滚动?}
  E -->|能| W
  E -->|不能| F[pageElementFromPoint 视口中心 → findScrollableAncestor]
  F -->|找到| D
  F -->|未找到| G[findLargestScrollContainer]
  G -->|找到| D
  G -->|未找到| W
```

## 涉及模块 / 文件

| 路径                                              | 职责                                                                                                      |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `packages/next-sdk/page-tools/utils/scroll.ts`    | `findScrollableAncestor`、`findLargestScrollContainer`、`describeScrollContainer`、`pageElementFromPoint` |
| `packages/next-sdk/page-tools/handlers/scroll.ts` | 选择滚动目标；结果文案注明容器；`numPages` 按目标高度换算                                                 |
| `packages/next-sdk/page-tools/schema.ts`          | `scroll` 描述                                                                                             |
| `docs/webmcp-sdk/page-agent-tool.md`              | 用户文档                                                                                                  |
| `packages/next-sdk/skills/page-agent/SKILL.md`    | 编码 Agent Skill                                                                                          |

## 核心数据结构 / 类型定义

无新公开类型。「可滚动」的判定：

```typescript
function canScroll(el: Element, vertical: boolean, allowHidden = false): boolean {
  const style = (el.ownerDocument.defaultView ?? window).getComputedStyle(el)
  const overflow = vertical ? style.overflowY : style.overflowX
  if (!(allowHidden ? /^(auto|scroll|overlay|hidden)$/ : /^(auto|scroll|overlay)$/).test(overflow)) return false
  return vertical ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1
}
```

`overflow: hidden` 的元素脚本也能滚动，但行内截断文本（line-clamp、固定高度卡片）同样是 `overflow: hidden` 且内容超出（Chromium 158 实测：两者 `scrollHeight > clientHeight`，`scrollBy` 能改变 `scrollTop`）。自动查找只认 `auto` / `scroll` / `overlay`；`allowHidden` 只用于带 `index` 时的最后一步：祖先里没有可滚动元素、文档也不能沿该方向滚动，才滚动元素自身（轮播、自绘滚动条容器）。

- `findScrollableAncestor(el, vertical)`：从 `el` 自身开始向上，下一步依次取 `assignedSlot`、`parentElement`、所在 shadow root 的 `host`；分配到 slot 的元素渲染在 slot 处，`parentElement` 指向 shadow host 会跳过 shadow root 里的滚动容器。到达 `body` / `html` 时返回 `null`，由调用方决定后续目标。
- `pageElementFromPoint(x, y)`：取 `elementsFromPoint` 中第一个不在 SDK 操作遮罩（`#page-agent-runtime_simulator-mask`）和高亮层（`HIGHLIGHT_CONTAINER_ID`）内的元素。Agent 执行动作期间遮罩覆盖整个视口，`elementFromPoint` 会命中遮罩，导致视口中央找不到可滚动祖先。命中的元素有 open shadow root 时，用 `shadowRoot.elementsFromPoint` 逐层向下取里面的元素：文档级命中测试对 shadow root 内的节点只返回 host，shadow root 的命中测试结果也包含 light DOM 的遮罩，同样要跳过（Chromium 158 实测）。
- `findLargestScrollContainer(vertical)`：用 `deepQuerySelectorAll` 遍历 `body` 下的元素（含 open shadow root），先用 `scrollHeight` / `clientHeight` 粗筛，再取计算样式，跳过 `visibility: hidden`（保留布局尺寸，按面积会排在可见面板前面），返回可见面积最大的可滚动元素。可见面积是边框盒与视口、以及沿 composed 父链各层 `overflow` 不为 `visible` 的祖先盒的交集：`getBoundingClientRect` 不反映祖先裁剪，折叠成 0 宽高的抽屉里的容器仍报告完整尺寸。`display: contents`（不生成盒子，矩形为 0×0）和 `display: inline` 的祖先跳过：`overflow` 对它们不生效，计算样式却仍报告 `hidden`（Chromium 158 实测，里面的容器可以命中）。

## 依赖变更

无。

## API / 行为变更

| 符号或行为                             | 变更类型 | 说明                                                                   |
| -------------------------------------- | -------- | ---------------------------------------------------------------------- |
| `scroll`（带 `index`）                 | 修改     | 滚动元素自身或最近的可滚动祖先；都不能滚动且文档也不能滚动时，滚动 `overflow: hidden` 且内容超出的元素自身 |
| `scroll`（不带 `index`，文档不能滚动） | 修改     | 滚动视口中央所在容器，回落到可见面积最大的容器                         |
| `scroll` 结果文案                      | 修改     | 追加「（滚动的是所在容器 …）」或「（页面本身不能滚动，滚动的是容器 …）」；容器已在边界、没有位移时也追加，所以文案只说明滚动目标 |
| `numPages` 换算                        | 修改     | 乘以实际滚动目标的可视高度                                             |

## 风险与兼容

- `findLargestScrollContainer` 遍历全部元素，只在文档不能滚动、视口中心也不在可滚动容器内时执行；粗筛条件过滤掉大多数元素后才取计算样式。
- 页面上有多个可滚动面板时，不带 `index` 只会滚动其中一个；结果文案注明了容器，Agent 可以改传其他面板内元素的编号。
- 「文档能否滚动」按 `window` 的 `scrollY` 与文档高度判断；文档还能滚时行为与现状一致。文档高度取 `html` 与 `body` 的 `scrollHeight` 较大值，`html` 为 `overflow: hidden`、`body` 自身滚动的布局会被判定为文档能滚，不覆盖。
- 带 `index` 指向 `overflow: hidden` 的元素、文档还能沿该方向滚动时，滚动 `window` 而不是该元素。
- 可见面积只计算祖先的 `overflow` 裁剪，不处理 `position: fixed` / `absolute` 脱离裁剪祖先、`clip-path`、遮挡等情况。
- 视口中央的元素在 closed shadow root 内时，取不到 shadow root，从 host 向上查找。

## 备选方案（未采用）

- **在页面内派发合成 `wheel` 事件，由浏览器选择滚动目标**：脚本派发的 `wheel` 与按键事件 `isTrusted` 为 `false`，不会滚动任何容器（在 Chromium 156 上实测：派发到列表行或容器本身，位移都为 0）。Blink 的 `event_dispatcher.cc` 对脚本派发的事件（`click` 除外）跳过默认处理；对应的规范原文见 [UI Events W3C Working Draft 2019-05-30 §3.4 Trusted events](https://www.w3.org/TR/2019/WD-uievents-20190530/#trusted-events)，当前版 UI Events 已删除这一节，`WheelEvent` 改由 Pointer Events Level 4 定义。
- **通过调试协议发送真实滚轮事件**：浏览器会按光标位置选择容器，但需要挂调试器，`page-tools` 运行在页面内不具备该能力。
