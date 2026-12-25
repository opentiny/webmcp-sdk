# Spec：动作触发整页跳转时等待新页面

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 协作包：`packages/next-wxt`
- 关联 Issue：无

## 背景

点击链接或提交表单后，浏览器先请求新文档，响应返回前旧页面照常显示。`REQ-20261126-action-request-settle` 只等待 `fetch` / `XMLHttpRequest`，整页跳转不经过这两个接口，因此新文档响应较慢时，动作在 DOM 稳定后返回旧页面和 `# (no changes)`。Agent 会判断点击没有生效，重复点击或重复读取旧页面。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/utils/network.ts`：`beginAction()` / `settle()`
- `packages/webmcp-cli/src/commands/run.ts`、`src/adapters/cdp-adapter.ts`：执行上下文销毁且地址变化时返回 `navigatedTo`
- [Navigation API](https://developer.mozilla.org/docs/Web/API/Navigation_API)

## 范围

### In Scope

- `click`、`fill`、`select`、`scroll` 期间当前页面发起整页跳转时，在请求与 DOM 等待之后继续等到新页面替换当前页面，从开始等待算起最多 8 秒。
- 到达上限时返回当前页面的状态，`waitResult` 说明目标地址（经 `displayUrl` 处理）、页面尚未切换，并注明无法区分响应较慢与文件下载。
- 跳转被取消（`preventDefault()`、`window.stop()`、用户在离开确认框中选择留下）时停止等待。
- 任何动作执行期间页面离开（跳转、刷新、关闭）时，`page-agent-tool` 立即返回说明。旧页面进入往返缓存（bfcache）时同样返回。
- 页面离开时中止执行中的动作：旧页面从 bfcache 恢复后，该动作不再点击、写值、派发事件或关闭遮罩。页面离开时开始收起本次动作显示的遮罩，`removeMaskAfterToolCall` 为 `false` 时保留。
- 说明只写已确认的事实和检查范围：动作进度（已执行、已开始但尚未完成、尚未执行；「点击已执行」指鼠标按下、抬起等事件已派发，不表示页面处理了点击）、观察到的跳转目标、期间的非 `GET` / `HEAD` 请求及结果、新页面的内容未检查、原页面的 `#N` 编号在新页面中无效。没有观察到的内容省略，不建议下一步操作。
- `next-wxt` 执行页面工具期间页面离开时，说明页面已离开、离开后的页面内容未检查，不返回错误，也不一直等待；页面使用旧版 page-agent-tool 或其他工具时同样适用。

### Out of Scope

- 在新标签页或新窗口打开的链接、iframe 内的跳转。
- 等待结束之后才由定时器发起的跳转。
- 等待新页面加载完成，或返回新页面的状态。
- 判断操作是否成功：结果只陈述工具确认过的事实，由 Agent 决定如何判断。
- `webmcp-cli`：经 CDP 执行时收不到页面离开前返回的结果；地址不变的跳转（刷新、提交到当前地址）仍报告执行上下文已销毁的错误，另行处理。
- 不支持 Navigation API 的浏览器：行为不变。
- 可配置的等待上限。
- 中止 `executeJavascript` 中的用户脚本：旧页面从 bfcache 恢复后，尚未结束的脚本可能继续运行。
- 调用方取消工具调用时中止动作。

## 用户故事与验收标准

1. 作为 Agent，点击链接后，我不希望收到旧页面和「没有变化」。
   - 验收：跳转一直没有完成时，`handleClick` 等待至少 8 秒，`waitResult` 包含目标路径与「页面尚未切换」，不含查询串的内容。
   - 验收：跳转期间页面调用 `replaceState` 时仍等待该跳转，包括把地址栏改为跳转的目标地址、表单提交到当前地址。
   - 验收：页面更早注册的 `navigate` 监听器改跳其他页面时，等待改跳后的页面，说明中的跳转目标是改跳后的地址。
   - 验收：路由守卫在事件派发结束后的其他任务中（如等待接口结果之后）才调用 `preventDefault()` 并切换路由时，跳转不会取消，仍等待该跳转。
   - 验收：新页面出现时，工具在 bfcache 开启和关闭两种情况下都说明点击已执行与跳转目标。
   - 验收：点击期间发出过写请求时，页面离开的说明列出请求地址与状态码，不含查询串的内容；没有观察到跳转或写请求时省略对应内容。
   - 验收：点击事件派发前、填写过程中、脚本返回前页面离开时，分别说明尚未执行、尚未完成、没有返回结果。
   - 验收：页面在捕获阶段拦截 `click` 事件并跳转时，仍说明点击已执行。
   - 验收：从 bfcache 恢复旧页面后，`browserState` 返回全量页面状态。
   - 验收：`click`、`fill`、`scroll` 执行中离开，从 bfcache 恢复旧页面后，不再派发事件或写值，遮罩已消失；恢复后新调用显示的遮罩不会被旧动作关闭。
   - 验收：动作开始 2 秒后才开始等待、总时长超过 10 秒时，写请求记录不丢失。
2. 作为 Agent，我不希望不会离开页面的操作变慢。
   - 验收：同文档跳转、`intercept()` 接管的跳转（处理中、已完成或处理失败，页面的监听器晚于工具注册）、带 `download` 属性的链接、`mailto:` 链接都不等待，结果不含 `waitResult`。
   - 验收：跳转 1 秒后被取消时，`handleClick` 在 4 秒内返回，结果不含 `waitResult`。
   - 验收：页面更早注册的 `navigate` 监听器已取消跳转时，不等到上限。
   - 验收：路由守卫取消跳转并用 `pushState` / `replaceState` 切换路由时，不等到上限，包括 `preventDefault()` 之后异步切换、表单提交触发的跳转。
   - 验收：上一次动作的跳转不影响下一次动作。
   - 验收：动作期间由页面定时器等发起的跳转，`waitResult` 写「期间页面发起了到…」，不归因于本次动作。
3. 作为 `next-wxt` 用户，点击触发跳转后，我不希望工具报错。
   - 验收：`executeScript` 的 `result` 为 `null`、抛出 `Frame with ID 0 was removed.`，或工具未返回而页面派发 `pagehide` 时，工具结果说明页面已离开，不含 `Error`。
   - 验收：工具以空值拒绝时报告错误，不当作页面离开。

## 非功能要求

- 不新增公开 API 或配置项；没有整页跳转时不增加等待时间。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md` 与 `skills/page-agent/SKILL.md` 已更新
- [x] `tasks.md` 中的验收命令通过
