# Design：快照为可滚动区域分配编号并标出剩余距离

## 方案概述

`buildVNode` 为每个元素计算 `scrollContainerToken`。元素可滚动时输出 token，并把它视为可交互元素分配 `#N`。`scroll` 带 `index` 时从元素自身开始查找可滚动元素，所以传面板自己的编号就会滚动面板，`handleScroll` 不需要改动。

可滚动元素有编号后，另外处理三处：

- `serializeVNode` 的唯一子节点合并输出子节点的编号和父节点的 tokens。父节点或子节点带 `scrollable` token 时不合并，否则编号与 `scrollable` 会对应到不同元素，或 `scrollable` 丢失。
- `fill` / `select` 的编号指向容器时会用 `querySelector` 解析到容器内的控件，`@page-agent/page-controller` 的写入函数不检查禁用状态。两个 handler 在写入前用 `isDisabledControl` 检查最终目标：原生禁用，或目标自身、渲染层级上的祖先带 `aria-disabled="true"`（WAI-ARIA 1.2 规定 `aria-disabled` 作用于元素自身及其所有可聚焦后代）。向上查找用 `composedParent`，跨过 shadow root 与 slot。检查放在 handler 而不是分配编号处：面板本身未禁用，面板编号仍会解析到面板内的禁用控件。
- `getScrollInfo` 的元素分支把滚动原点在最右端的容器（如 RTL 容器）的 `scrollLeft`（从 0 向负值增长）换算成到左边缘的距离，`scrollContainerToken` 与 `handleScroll` 的左右边界判断共用该结果。原点判断见 [`REQ-20261126-scroll-percent`](../REQ-20261126-scroll-percent/design.md)。

## 涉及模块 / 文件

| 路径                                                                  | 职责                                                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `packages/next-sdk/page-tools/utils/scroll.ts`                        | `scrollContainerToken`；`canScroll` 改为先比较尺寸；`getScrollInfo` 按物理方向换算左右距离 |
| `packages/next-sdk/page-tools/a11y/vnode.ts`                          | 输出 token，可滚动元素分配编号；唯一子节点合并跳过可滚动元素                            |
| `packages/next-sdk/page-tools/utils/dom.ts`                           | `isDisabledControl`；`composedParent`（从 `scroll.ts` 移入，两处共用）                  |
| `packages/next-sdk/page-tools/handlers/fill.ts`、`handlers/select.ts` | 写入前拒绝禁用目标                                                                      |
| `packages/next-sdk/page-tools/page-agent-prompt.md`                   | token 说明                                                                              |
| `packages/next-sdk/page-tools/schema.ts`                              | `scroll` 描述                                                                           |
| `docs/webmcp-sdk/page-agent-tool.md`                                  | 用户文档                                                                                |
| `packages/next-sdk/skills/page-agent/SKILL.md`                        | 编码 Agent Skill                                                                        |

## 核心逻辑（简化）

```typescript
function scrollContainerToken(el: Element): string | undefined {
  if (el === body || el === html) return undefined
  const vertical = canScroll(el, true)
  if (!vertical && !canScroll(el, false)) return undefined
  // 纵向：上方 pagesAbove 屏，下方 pagesBelow 屏；只能水平滚动时：左侧 / 右侧
  return `scrollable="上方 x 屏，下方 y 屏"`
}
```

```typescript
// getScrollInfo 元素分支
const maxScrollLeft = el.scrollWidth - el.clientWidth
// reversedScrollAxes 按书写模式、direction 与 flex 方向判断滚动原点是否在最右端
const leftward = scrollLeft < 0 || (maxScrollLeft > 0 && reversedScrollAxes(getComputedStyle(el)).left)
const pixelsLeft = leftward ? maxScrollLeft + scrollLeft : scrollLeft
const pixelsRight = maxScrollLeft - pixelsLeft

// fill / select 解析出最终写入目标后
function isDisabledControl(el: Element): boolean {
  if (el.matches(':disabled')) return true
  for (let cur: Element | null = el; cur; cur = composedParent(cur)) {
    if (cur.getAttribute('aria-disabled') === 'true') return true
  }
  return false
}
```

## 依赖变更

无。

## API / 行为变更

| 符号或行为          | 变更类型 | 说明                                  |
| ------------------- | -------- | ------------------------------------- |
| `browserState` 快照 | 修改     | 可滚动元素带 `#N` 与 `[scrollable=…]` |
| 唯一子节点合并      | 修改     | 父节点或子节点可滚动时不合并          |
| `fill` / `select`   | 修改     | 写入目标禁用时返回错误，不写入        |
| `scroll` 水平边界   | 修改     | RTL 容器按物理方向判断左右边界        |

## 风险与兼容

- 每次滚动后 token 中的屏数会变化，增量 Diff 会把该面板列为变更节点。
- 可滚动元素变成可交互元素，编号总数增加；后台页面通常只有几个可滚动区域。
- 嵌套的可滚动区域各自分配编号。
- 按 `scrollable=` token 前缀识别可滚动元素：`exposedAttributes` 暴露名为 `scrollable` 的属性时也会被识别，结果是不合并、多输出一行，编号不会错指。
- `fill` 编号误指向面板时，取面板内第一个 `input` / `textarea`（沿用已有的容器解析行为），不跳过禁用控件：它被禁用时返回禁用错误，不改写后面的输入框；它未禁用时写入它。
- 快照的 `disabled` token 只看元素自身：位于 `aria-disabled="true"` 容器里的控件在快照中不带 `[disabled]`，`fill` / `select` 执行时才返回禁用错误。
- `getScrollInfo` 的 `window` 分支与 `writing-mode: vertical-rl` 容器的左右方向未处理。
