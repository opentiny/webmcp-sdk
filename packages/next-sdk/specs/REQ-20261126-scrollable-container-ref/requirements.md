# Spec：快照为可滚动区域分配编号并标出剩余距离

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无
- 依赖：[`REQ-20261126-scroll-inner-container`](../REQ-20261126-scroll-inner-container/)

## 背景

`scroll` 带 `index` 时滚动该元素或其最近的可滚动祖先，但快照只给可交互元素分配编号。后台页面的列表面板、侧栏通常是没有名称、没有交互角色的 `div`，快照里看不到它可以滚动，也没有它的编号。页面上有多个可滚动面板时，不带 `index` 的 `scroll` 只会滚动视口中央那一个；要滚动其他面板，Agent 只能找面板里某个可交互元素的编号来传，或者改用 `executeJavascript`。快照也不显示面板还能滚多远。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/a11y/vnode.ts`
- `packages/next-sdk/page-tools/utils/scroll.ts`
- browser-use：快照中为可滚动元素标出上方、下方剩余的页数
- page-agent：为可滚动元素输出 `data-scrollable`

## 范围

### In Scope

- `browserState` 快照中，能沿任一轴原生滚动的元素（不含 `body` / `html`）分配 `#N` 编号，并输出 `[scrollable="上方 x 屏，下方 y 屏"]`；只能水平滚动时输出「左侧 / 右侧」。「可滚动」的判定与 `scroll` 相同：该轴计算样式 `overflow` 为 `auto` / `scroll` / `overlay`，且内容超出可视区域。
- 每个可滚动元素在快照中单独占一行，编号指向它自己，带它自己的 `scrollable` token。序列化的唯一子节点合并（父节点输出子节点的编号）不作用于可滚动的父节点或子节点。
- 左侧 / 右侧屏数按物理方向计算（含 RTL 容器、`row-reverse` 横向条带等滚动原点在最右端的容器）；`scroll` 水平滚动时的左右边界判断同样按物理方向。上方 / 下方屏数与上下边界同样按物理方向。滚动原点的判断规则见 [`REQ-20261126-scroll-percent`](../REQ-20261126-scroll-percent/design.md)。
- 可滚动面板有编号后，`fill` / `select` 传面板编号会解析到面板内的控件。写入目标为原生禁用（含 disabled `<fieldset>` 内），或目标自身、渲染层级上的祖先（跨 shadow root）带 `aria-disabled="true"` 时，`fill` / `select` 返回错误，不写入。
- `page-agent-prompt.md` 的 token 说明与 `schema.ts` 的 `scroll` 描述说明可以传该编号滚动。

### Out of Scope

- 文档本身的滚动位置：由 `scroll` 结果报告。
- 只响应 `wheel` 事件的自绘滚动区（`overflow: hidden`）：没有原生滚动范围，不标出。

## 用户故事与验收标准

1. 作为 Agent，我在快照里看到没有名称的滚动面板，希望知道它可以滚动、还能滚多远。
   - 验收：面板带 `#N` 与 `[scrollable="上方 1.0 屏，下方 3.0 屏"]`（`scrollTop` 200、可视高度 200、内容高度 1000）。
2. 内容没有超出，或 `overflow` 为 `hidden` 的元素不标 `scrollable`。
3. 把快照里面板的编号传给 `scroll`，滚动的是这个面板。
   - 验收：`numPages: 1` 时面板 `scrollTop` 增加一个可视高度。

4. 嵌套的可滚动区域、可滚动区域只包着一个可点击元素、带 tooltip 的外层只包着一个可滚动区域时，每个可滚动区域的编号指向它自己，该行带它自己的 `scrollable`。
5. RTL 容器（内容宽 1000、可视宽 200）`scrollLeft` 为 -200 时输出 `左侧 3.0 屏，右侧 1.0 屏`，为 0（初始位置，最右端）时输出 `左侧 4.0 屏，右侧 0.0 屏`；从该位置向右滚到 `scrollLeft` 为 0 时，`scroll` 结果注明已到达右边界。
6. `fill` 的目标是 disabled、`aria-disabled`、disabled `<fieldset>` 内的 `textarea`，或编号指向的面板内只有 disabled 输入框、输入框位于 `aria-disabled="true"` 容器里（含容器在 shadow root 外）时，返回错误且值不变；`select` 编号指向的面板内只有 disabled `<select>` 时，返回错误且选中项不变。

## 非功能要求

- 判定可滚动时先比较尺寸、再取计算样式，快照遍历时只对内容超出的元素取计算样式。
- 不新增公开 API 或配置项。
- 滚动原点判定只在内容超出时读取计算样式。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md`、`skills/page-agent/SKILL.md`、`page-tools/schema.ts`、`page-tools/page-agent-prompt.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
