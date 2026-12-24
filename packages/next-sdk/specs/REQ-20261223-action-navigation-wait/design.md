# Design：动作触发整页跳转时等待新页面

## 方案概述

`utils/navigation.ts` 的 `observeNavigation()` 在 `beginAction()` 时监听 `window.navigation`，动作结束时移除监听。`settle()` 完成请求与 DOM 等待后，`pendingUrl()` 仍有值时每 50ms 检查一次，直到没有进行中的跳转或到达 8 秒。

新页面替换当前页面时，执行中的脚本随旧文档销毁，`settle()` 不会返回。调用方按各自机制得知：CDP 报告执行上下文已销毁，CLI 返回 `navigatedTo`；扩展的 `scripting.executeScript` 返回 `result: null`，`next-wxt` 据此返回页面已跳转的说明。

## 跳转状态的判断

以下行为均在 Chrome 153 实测：

| 情况 | 浏览器行为 | 处理 |
| --- | --- | --- |
| 链接、表单提交、`location` 赋值 | 派发 `navigate`，`sameDocument` 为 `false`，之后到页面卸载没有其他事件 | 记为进行中 |
| `pushState`、hash | `sameDocument` 为 `true` | 不记录 |
| 带 `download` 属性的链接、`mailto:` | `downloadRequest` 非 `null` / 目标不是 http(s) | 不记录 |
| `intercept()` 接管 | 处理期间 `navigation.transition` 非空，地址栏已是目标地址，完成后派发 `navigatesuccess` | `transition` 非空时不算进行中；`navigatesuccess` 且地址相同时清除 |
| `preventDefault()`、`window.stop()`、离开确认框中选择留下 | 中止 `signal` | 在下一个任务中清除 |
| 跳转期间调用 `pushState` / `replaceState` | 同步中止原跳转的 `signal`，再派发新的 `navigate`；原跳转仍会完成 | 收到新的同文档 `navigate` 时撤销清除 |
| 响应为附件下载（链接不带 `download` 属性）或 204 | 不派发任何事件，页面不变 | 无法识别，等到上限 |

## 涉及模块 / 文件

| 路径 | 职责 |
| --- | --- |
| `packages/next-sdk/page-tools/utils/navigation.ts` | 新增：判断当前页面是否有进行中的整页跳转 |
| `packages/next-sdk/page-tools/utils/network.ts` | `settle()` 等待跳转，到达上限时生成 `waitResult` |
| `packages/next-wxt/entrypoints/sidepanel/mcpServer.ts` | 执行结果为空时返回页面已跳转的说明 |

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
| --- | --- | --- |
| `click` / `fill` / `select` / `scroll` 返回前的等待 | 修改 | 有整页跳转时最多等 8 秒；其余情况不变 |
| 工具结果 `waitResult` 字段 | 修改 | 新增跳转或下载尚未完成时的说明，此时不再列出未完成的请求 |

## 风险与兼容

- **附件下载与 204**：链接不带 `download` 属性时，动作等到 8 秒上限才返回。`waitResult` 注明可能是文件下载，避免 Agent 重复点击。
- **调用方不处理脚本中断**：新页面替换旧页面后工具没有返回值。响应快的页面在此前同样如此，等待跳转使这种情况成为常态，嵌入方需要按「页面已跳转」处理空结果或上下文销毁错误。
- **跳转期间调用 `pushState` 后又取消跳转**：`signal` 已经中止，无法得知后来的取消，动作等到上限。

## 备选方案（未采用）

- **固定延长 DOM 等待时间**：所有动作都会变慢。
- **监听 `beforeunload`**：只能得知跳转开始，跳转被取消时没有后续事件。
- **由扩展用 `webNavigation` 等待**：只对扩展有效，且需要额外权限。
