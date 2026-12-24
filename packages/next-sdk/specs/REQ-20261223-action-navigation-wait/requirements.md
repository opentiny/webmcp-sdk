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
- `packages/webmcp-cli/src/commands/run.ts`、`src/adapters/cdp-adapter.ts`：执行上下文销毁时返回 `navigatedTo`
- [Navigation API](https://developer.mozilla.org/docs/Web/API/Navigation_API)

## 范围

### In Scope

- `click`、`fill`、`select`、`scroll` 期间当前页面发起整页跳转时，在请求与 DOM 等待之后继续等到新页面替换当前页面，从开始等待算起最多 8 秒。
- 到达上限时返回当前页面的状态，`waitResult` 说明目标地址（经 `displayUrl` 处理）与不要重复操作，并注明可能是文件下载。
- 跳转被取消（`preventDefault()`、`window.stop()`、用户在离开确认框中选择留下）时停止等待。
- `next-wxt` 执行页面工具期间文档被替换时，返回页面已跳转的说明，不返回错误。

### Out of Scope

- 在新标签页或新窗口打开的链接、iframe 内的跳转。
- 等待结束之后才由定时器发起的跳转。
- 等待新页面加载完成，或返回新页面的状态。
- 不支持 Navigation API 的浏览器：行为不变。
- 可配置的等待上限。

## 用户故事与验收标准

1. 作为 Agent，点击链接后，我不希望收到旧页面和「没有变化」。
   - 验收：跳转一直没有完成时，`handleClick` 等待至少 8 秒，`waitResult` 包含目标路径与「不要重复操作」，不含查询串的内容。
   - 验收：跳转期间页面调用 `replaceState` 时仍等待该跳转。
2. 作为 Agent，我不希望不会离开页面的操作变慢。
   - 验收：同文档跳转、`intercept()` 接管的跳转（处理中或已完成）、带 `download` 属性的链接、`mailto:` 链接都不等待，结果不含 `waitResult`。
   - 验收：跳转 1 秒后被取消时，`handleClick` 在 4 秒内返回，结果不含 `waitResult`。
   - 验收：上一次动作的跳转不影响下一次动作。
3. 作为 `next-wxt` 用户，点击触发跳转后，我不希望工具报错。
   - 验收：`executeScript` 的 `result` 为 `null` 时，工具结果说明页面已跳转，不含 `Error`。

## 非功能要求

- 不新增公开 API 或配置项；没有整页跳转时不增加等待时间。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md` 与 `skills/page-agent/SKILL.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
