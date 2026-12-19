# Spec：快照进入同源 iframe

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无

## 背景

订单详情里的开票表单、后台页面里嵌的编辑器、第三方组件的配置面板常放在同源 iframe 里。`browserState` 遍历子节点时只处理 `shadowRoot` 和 `<slot>`，不进入 iframe 的文档，iframe 只输出一行 `generic #0 [tooltip="开票表单"]`。Agent 看不到其中的输入框和按钮，只能改用 `executeJavascript` 操作 `contentDocument`。

`fill`、`select` 用 `instanceof HTMLInputElement` 等判断目标类型。iframe 内的元素属于另一个 realm，这些判断为 false，即使拿到编号也会走错分支。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/a11y/utils.ts`：`getComposedChildren`
- `packages/next-sdk/page-tools/a11y/sensitive.ts`：已按节点特征识别 ShadowRoot，以兼容同源 iframe 的节点
- `@page-agent/page-controller` 的 `clickElement`：按 `ownerDocument` 与 `frameElement` 处理 iframe 内元素
- Playwright `ariaSnapshot`：iframe 节点下缩进输出子文档；page-agent、nanobrowser：同一遍历器进入 `contentDocument`，编号跨 frame 连续，跨源时跳过并注明

## 范围

### In Scope

- 快照进入同源 iframe：iframe 输出为 `- iframe` 行，带 `title` 名称与 `src` 来源，子文档内容在下一级按常规规则输出，编号与页面其他元素连续。
- 读不到文档的 iframe（跨源，或 sandbox 未允许同源）输出带 `cross-origin` 的 iframe 行。
- iframe 行不分配编号；祖先节点不折叠、不上提 iframe 的内容。
- iframe 内的敏感控件按与页面相同的规则脱敏，新出现的敏感控件同样触发 Diff 回退 `full`。
- `fill`、`select`、编辑宿主识别、`label for` 的选中态、元素是否位于 shadow DOM 内，按 iframe 自身的 realm 与文档判断。
- iframe 导航、移除或替换后，指向其旧文档元素的编号失效。
- iframe 内的 `click` 与当前文档相同：事件派发给编号元素中心处命中的后代元素；命中元素没有 `click()` 方法（如 SVG 图标）时派发 `click` 事件。
- 遮罩边框、`hover` 光标与高亮框加上 iframe 的偏移。

### Out of Scope

- 跨源 iframe 的内容。页面脚本读不到，需要浏览器扩展按 frame 注入。
- 动作后的等待只覆盖当前文档：iframe 内页面发起的请求不计入等待，DOM 稳定检测只观察当前文档。iframe 内的异步结果没有出现在 Diff 中时，需要再调用 `browserState`。
- 批处理中断监听会检查活动同源 iframe 内的弹窗与校验错误。快照附加字段 `dialogs` / `validationErrors` / `tooltips` 的检测、只在 `:hover` 时声明手势的样式表扫描、`whitelist` / `blacklist` 选择器的解析，仍只作用于当前文档。
- `scroll` 不跨 iframe 查找可滚动容器（见 `REQ-20261126-scroll-inner-container`）。

## 用户故事与验收标准

1. 作为 Agent，我在订单页调用 `browserState`，希望看到 iframe 里的开票表单并能填写提交。
   - 验收：iframe 行为 `- iframe "开票表单"`，下一级输出带编号的输入框和按钮，`refMap` 指向 iframe 内的元素，不包含 iframe 本身。
   - 验收：`fill` iframe 内的 `input` 时补发 `change`；`select` iframe 内的 `<select>` 时选中对应选项；`<select>` 位于 iframe 内的 shadow DOM 中时，宿主外的监听者收到 `change`。
   - 验收：在真实浏览器中填写两个输入框、点击提交后，快照出现提交结果。
2. iframe 只有静态文字时（包括 `body` 直接包含文字、没有子元素），文字在 iframe 行下输出，不被外层带名称的节点折叠掉。iframe 的 `body` 隐藏时，iframe 行下没有内容，其中的元素不分配编号。
3. 跨源 iframe 输出 `- iframe [src="https://pay.example.com/checkout?…#…" cross-origin] "支付"`，来源不含查询串与 hash，省略处标出 `…`（见 `REQ-20261215-display-url-omission`），不分配编号。
4. iframe 内的密码框、`autocomplete="one-time-code"` 输入框，以及引用它们的名称，不出现原值。
5. iframe 内的 `contenteditable` 编辑宿主识别为 `textbox` 并分配编号；`label for` 关联的复选框选中态输出在 label 行。
6. iframe 导航后，旧文档中的元素仍 `isConnected`；对指向它们的编号执行动作时返回 `REF_NOT_PRESENTED`，不派发事件。
7. 作为 Agent，我点击 iframe 内的卡片或图标按钮，希望触发页面挂在其内部元素上的点击处理器。
   - 验收：卡片的点击处理器挂在内层文字元素上时，`click` 卡片会触发该处理器。
   - 验收：命中位置是按钮里的 SVG 图标时，按钮的点击处理器触发，动作不报错。

## 非功能要求

- 不新增公开 API 或配置项。
- 不含 iframe 的页面，快照输出不变。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md`、`page-agent-prompt.md`、`skills/page-agent/SKILL.md`、`specs/README.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
