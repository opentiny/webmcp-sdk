# Design：快照进入同源 iframe

## 方案概述

`a11y/frame.ts` 的 `getFrameDocument(el)` 返回同源 iframe 的 `contentDocument`，跨源时返回 null。下面三处经由它进入 iframe：

- `getComposedChildren`：iframe 的子节点是其文档 `body` 的子元素，`body` 被 `isHidden` 判为隐藏时没有子节点（`body` 有子元素时不经过 `buildVNode`，隐藏判断在这里做）；`body` 没有子元素时返回 `body` 本身，由末级文本兜底输出 `body` 的文字（`body` 带 `cursor: pointer` 时按常规规则分配编号）。`buildVNode` 递归时沿用同一个 `ElementRefAllocator`，编号与页面其他元素连续；`WeakMap` 可以持有同一 JS 上下文中其他同源文档的节点。
- `sensitive.ts` 的 `walkDeep`：扫描敏感控件和 `aria-labelledby` / `aria-owns` 引用时进入 iframe 文档。构树时的敏感上下文和 `page-agent-tool.ts` 的新敏感控件检测都基于它，iframe 内的控件按相同规则脱敏。
- `buildVNode`：iframe 的角色为 `iframe`（显式 role 与 `a11yConfig.roles` 优先），`title` 作为声明名，不再当作 tooltip；`frameSourceToken` 输出 `src`，读不到文档时追加 `cross-origin`。iframe 不分配编号。

序列化时 iframe 是文档边界：祖先的内容汇总（`innerText`）读不到其中文字，所以 `hasInteractiveDescendant` 把 iframe 计为交互分支，`isStaticBranch` 排除 iframe，`findSingleKeptDescendant` 计入 iframe，祖先不会折叠、上提或合并掉它。`serializeVNode` 对 iframe 输出一行，再在下一级输出子文档内容。

`src` 经 `utils/url.ts` 的 `displayUrl` 处理：不带用户信息的同源地址只留路径，其他地址留 origin + 路径，去掉查询串、hash 与用户信息，省略处标出 `…`（见 `REQ-20261215-display-url-omission`）。`displayUrl` 从 `utils/network.ts` 移出，`frame.ts` 若导入 `network.ts` 会形成 `sensitive → frame → network → dom → sensitive` 的循环。

iframe 内元素属于另一个 realm，`instanceof` 判断改为按 `tagName` 或命名空间：`fill`（`INPUT` / `TEXTAREA`，降级写值用元素所在 realm 的原生 `HTMLInputElement` / `HTMLTextAreaElement` 原型上的 setter，继承原生输入框的自定义元素同样适用）、`select`（`SELECT`）、`isEditingHost`（HTML 命名空间）、`label for` 的目标（在 label 的 `ownerDocument` 中查找）、`aria-describedby` 的 tooltip（在元素的 `ownerDocument` 中查找）、`utils/dom.ts` 的 `isInShadowDom`（改用 `sensitive.ts` 的 `getShadowHostParent` 按节点特征判断，`select`、`fill` 据此决定是否补发 `composed` 事件）。`click` 由 `@page-agent/page-controller` 的 `clickElement` 执行，本包不修改。

iframe 导航、移除或替换后，旧文档的元素在浏览器中仍 `isConnected`，点击不报错但事件不会到达当前页面。`resolveRefOrError` 除 `isConnected` 外还检查元素的 `ownerDocument` 是否仍是其窗口的当前文档（`defaultView.document === ownerDocument`，读取异常视为否），对应 WebDriver 对失效元素的定义，不满足时按元素已移除处理。

`frameOffset(el)` 逐层累加 iframe 内容区的位置，遮罩边框、`hover` 光标与高亮框加上该偏移。

`click` 由 `@page-agent/page-controller` 的 `clickElement` 执行，它在元素所在文档上用 `elementFromPoint` 取命中元素，命中元素位于编号元素内时把事件派发给命中元素。原判断要求命中元素 `instanceof HTMLElement`，iframe 内的元素不满足，事件只能派发给编号元素本身。`patches/@page-agent__page-controller@1.12.4.patch` 去掉这一类型判断，并在命中元素没有 `click()` 方法时改为派发 `click` 事件；顶层文档中命中 SVG 时，事件目标也随之变为 SVG 元素，`click` 事件冒泡到外层按钮。同一补丁中的 `signal` 与 `onDispatch` 参数见 [`REQ-20261223-action-navigation-wait`](../REQ-20261223-action-navigation-wait/design.md)。

## 涉及模块 / 文件

| 路径                                                                                                                   | 职责                                                                      |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `packages/next-sdk/page-tools/a11y/frame.ts`                                                                           | `getFrameDocument`、`frameSourceToken`、`frameOffset`                     |
| `packages/next-sdk/page-tools/a11y/utils.ts`                                                                           | `getComposedChildren` 进入 iframe；tooltip 引用在元素自身文档查找         |
| `packages/next-sdk/page-tools/a11y/sensitive.ts`                                                                       | `walkDeep` 进入 iframe                                                    |
| `packages/next-sdk/page-tools/a11y/vnode.ts`                                                                           | iframe 角色、名称、token、不编号；序列化按文档边界处理                    |
| `packages/next-sdk/page-tools/a11y/config.ts`                                                                          | `isEditingHost`、`label for` 选中态不依赖 realm                           |
| `packages/next-sdk/page-tools/handlers/fill.ts`、`select.ts`                                                           | 目标类型按 `tagName` 判断                                                 |
| `packages/next-sdk/page-tools/utils/dom.ts`                                                                            | `isInShadowDom` 不依赖 realm                                              |
| `packages/next-sdk/page-tools/utils/url.ts`、`utils/network.ts`                                                        | `displayUrl` 移到独立模块                                                 |
| `packages/next-sdk/page-tools/page-agent-mask/SimulatorMask.ts`、`page-agent-highlight/index.ts`、`page-agent-tool.ts` | 边框、高亮、光标加 iframe 偏移；`page-agent-tool.ts` 判定旧文档的编号失效 |

## 依赖变更

`@page-agent/page-controller` 在 catalog 中固定为 `1.12.4`，根 `package.json` 的 `pnpm.patchedDependencies` 对该版本应用 `patches/@page-agent__page-controller@1.12.4.patch`。patch 按精确版本声明，安装解析到其他版本时 patch 不会被应用，所以版本一并固定；升级该依赖时需要同时更新或移除 patch。

## API / 行为变更

| 符号或行为                         | 变更类型 | 说明                                                                               |
| ---------------------------------- | -------- | ---------------------------------------------------------------------------------- |
| `browserState` / `searchTree` 快照 | 修改     | 同源 iframe 的内容进入快照；iframe 行改为 `- iframe`，不再带编号与 `tooltip` token |
| `fill` / `select`                  | 修改     | 支持 iframe 内的控件                                                               |
| `click`                            | 修改     | iframe 内事件派发给命中的后代元素；命中元素没有 `click()` 方法时派发 `click` 事件  |

## 风险与兼容

- 含同源 iframe 的页面快照变长，token 用量增加。
- iframe 原先因 `title` 分配的编号取消，对 iframe 执行 `hover` 不再可用。
- iframe 内的异步结果可能在动作返回后才出现（见 `requirements.md` Out of Scope）。
