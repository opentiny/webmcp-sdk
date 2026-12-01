# Design：scroll 按百分比定位并报告当前位置

## 方案概述

`handleScroll` 在选择滚动目标后，根据是否提供 `percent` 决定滚动方式：提供时调用 `scrollTo({ top, behavior: 'instant' })` 直接跳转，否则沿用 `scrollBy`。结果文案按实际位移方向生成，纵向位置信息追加百分比。

## 涉及模块 / 文件

| 路径                                              | 职责                                         |
| ------------------------------------------------- | -------------------------------------------- |
| `packages/next-sdk/page-tools/schema.ts`          | 新增 `percent` 参数                          |
| `packages/next-sdk/page-tools/handlers/scroll.ts` | 按百分比跳转；位置百分比；无滚动范围时的提示 |
| `packages/next-sdk/page-tools/utils/scroll.ts`    | `getScrollInfo` 按视觉方向换算距离；`reversedScrollAxes` 判断滚动原点 |
| `docs/webmcp-sdk/page-agent-tool.md`              | 用户文档                                     |
| `packages/next-sdk/skills/page-agent/SKILL.md`    | 编码 Agent Skill                             |

## 核心逻辑

- 距离来自 `getScrollInfo`：`pixelsAbove` / `pixelsBelow` 是到视觉上边缘 / 下边缘的距离，可滚动范围 = 两者之和。
  - `window`：视口高度取 `document.scrollingElement.clientHeight`（不含滚动条；quirks 模式下 `scrollingElement` 为 `body`），取不到时用 `innerHeight`。`innerHeight` 含横向滚动条，按它计算时 `percent: 100` 会停在真实底部之上一个滚动条高度（Chromium 158 实测差 15px）。宽度同理。
  - 容器：滚动原点在视觉底端时 `scrollTop` 从 0 向负值增长，取值 [−范围, 0]，`pixelsAbove = 范围 + scrollTop`；原点在最右端时 `scrollLeft` 同理，`pixelsLeft = 范围 + scrollLeft`。`atTop` / `atBottom` / `atLeft` / `atRight` 与屏数都按换算后的距离计算。
  - 原点由 `reversedScrollAxes` 按计算样式判断，只在内容超出时读取一次：行内方向在横排时从左往右、竖排时从上往下，`direction: rtl` 与 `writing-mode: sideways-lr` 各反转一次；块方向在横排时从上往下，`vertical-rl` / `sideways-rl` 从右往左，`vertical-lr` / `sideways-lr` 从左往右。flex 容器改用主轴（`row` 为行内方向、`column` 为块方向，`*-reverse` 反转）与交叉轴（另一方向，`wrap-reverse` 反转）。竖直方向的轴反向即原点在底端，水平方向的轴反向即原点在右端。Chromium 159 与 Firefox 148 实测 5 种书写模式 × 2 种 `direction` × 16 种布局（block、grid、各 flex 方向与换行组合）共 160 种组合全部与判断一致。
  - `scrollTop` / `scrollLeft` 已为负值时直接按反向处理，覆盖计算样式之外的来源。
- 目标 `scrollTop` = 当前 `scrollTop` +（范围 × `percent` / 100 − `pixelsAbove`），`percent` 先限制在 0–100。普通容器与 `window` 上等于范围 × `percent` / 100，向上溢出的容器上落在 [−范围, 0]。
- 判定页面能否滚动：页面本身有纵向滚动范围（不同时处于顶部和底部）即可滚动，不区分方向。不带 `index` 时页面能滚动就滚动页面，否则按现有规则找视口中央或可见面积最大的可滚动容器；带 `index` 且没有可滚动祖先时，同样按这一判定决定是否改为滚动 `overflow: hidden` 的元素本身。
- 提供 `percent` 时跳过 [`REQ-20261126-scroll-wheel-fallback`](../REQ-20261126-scroll-wheel-fallback/) 的合成滚轮回退：`percent` 没有方向和距离，无法换算成 `deltaY`。
- 跳转显式传 `behavior: 'instant'`：不传时按 `auto` 处理，会沿用目标 CSS 的 `scroll-behavior: smooth`。
- `instant` 跳转同步更新位置。跳转后位置有变化时仍等待 `scrollend`（超时兜底），让虚拟列表在 `scroll` 事件里渲染出新行后再采集快照；位置没有变化时浏览器不派发 `scrollend`，直接采集。
- 提供 `percent` 时一律按纵向处理；结果文案中的方向取实际位移的正负。没有位移时结果为 `✅ 已在目标位置，未发生滚动`，不套用按方向滚动的「已到达底部 / 顶部」。
- 位置百分比 = `pixelsAbove` /（`pixelsAbove` + `pixelsBelow`），没有滚动范围时为 0。

## 依赖变更

无。

## API / 行为变更

| 符号或行为              | 变更类型 | 说明                        |
| ----------------------- | -------- | --------------------------- |
| `scroll` 参数 `percent` | 新增     | 0–100，可选                 |
| `scroll` 纵向结果       | 修改     | 位置信息末尾追加「位置 x%」 |
| `getScrollInfo` 距离 | 修改     | 滚动原点在底端 / 右端的容器按视觉方向换算上下、左右距离；`window` 视口不含滚动条。`scrollable` 标注与 `scroll` 边界判断随之按视觉方向计算 |

## 风险与兼容

- 虚拟列表的总高度可能随加载变化，同一个百分比对应的行会随之变化；结果附带的位置百分比可用于下一步微调。
- 「滚到底才加载下一页」的列表，`percent: 100` 可以触发加载，加载后位置百分比会变小。
