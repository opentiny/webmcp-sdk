# Spec：动作触发整页跳转时等待新页面

## 元信息

- 状态：开发中（已实现，待评审）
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
- 到达上限时返回当前页面的状态，`waitResult` 说明目标地址（经 `displayUrl` 处理）与不要重复操作，并注明可能是文件下载。
- 跳转被取消（`preventDefault()`、`window.stop()`、用户在离开确认框中选择留下）时停止等待。
- 任何动作执行期间页面离开（跳转、刷新、关闭）时，`page-agent-tool` 立即返回「当前页面已离开，操作结果未确认」。旧页面进入往返缓存（bfcache）时同样返回。
- `next-wxt` 执行页面工具期间页面离开时，返回同样含义的说明，不返回错误，也不一直等待；页面使用旧版 page-agent-tool 或其他工具时同样适用。

### Out of Scope

- 在新标签页或新窗口打开的链接、iframe 内的跳转。
- 等待结束之后才由定时器发起的跳转。
- 等待新页面加载完成，或返回新页面的状态。
- 判断操作是否成功：结果只说明页面已离开，由 Agent 查看新页面后判断。
- `webmcp-cli`：经 CDP 执行时收不到页面离开前返回的结果；地址不变的跳转（刷新、提交到当前地址）仍报告执行上下文已销毁的错误，另行处理。
- 不支持 Navigation API 的浏览器：行为不变。
- 可配置的等待上限。

## 用户故事与验收标准

1. 作为 Agent，点击链接后，我不希望收到旧页面和「没有变化」。
   - 验收：跳转一直没有完成时，`handleClick` 等待至少 8 秒，`waitResult` 包含目标路径与「不要重复操作」，不含查询串的内容。
   - 验收：跳转期间页面调用 `replaceState` 时仍等待该跳转，包括把地址栏改为跳转的目标地址、表单提交到当前地址。
   - 验收：新页面出现时，工具在 bfcache 开启和关闭两种情况下都返回「当前页面已离开」。
   - 验收：从 bfcache 恢复旧页面后，`browserState` 返回全量页面状态。
   - 验收：动作开始 2 秒后才开始等待、总时长超过 10 秒时，写请求记录不丢失。
2. 作为 Agent，我不希望不会离开页面的操作变慢。
   - 验收：同文档跳转、`intercept()` 接管的跳转（处理中、已完成或处理失败，页面的监听器晚于工具注册）、带 `download` 属性的链接、`mailto:` 链接都不等待，结果不含 `waitResult`。
   - 验收：跳转 1 秒后被取消时，`handleClick` 在 4 秒内返回，结果不含 `waitResult`。
   - 验收：上一次动作的跳转不影响下一次动作。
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
