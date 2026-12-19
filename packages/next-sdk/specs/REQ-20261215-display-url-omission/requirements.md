# Spec：发给模型的地址标出省略的部分

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无

## 背景

`waitResult`、`actionNote` 中的请求地址与 `browserState` 中 iframe 的 `src` 经 `utils/url.ts` 的 `displayUrl` 处理后发给模型：同源只留路径，跨域留 origin 与路径，去掉查询串、hash 与用户信息，无法解析的地址输出 `[无效地址]`。存在两个问题：

1. **模型不知道地址不完整**：`GET /api/export` 与原地址 `/api/export?id=7&access_token=…` 看起来一样，工具说明也没有提到地址经过处理。模型可能用 `executeJavascript` 向这个地址发请求核实结果，或把 iframe 的 `src` 当成可以导航的地址，得到的是缺少参数的请求或页面。
2. **非 http(s) 地址与路径参数原样输出**：`data:` 地址的 origin 为 `null`，`data:text/plain,secret` 输出为 `nulltext/plain,secret`；路径参数（`/p;jsessionid=…`）原样输出。
3. **相对请求地址的解析基准与浏览器不同**：登记时保存原始字符串，输出时按 `location.href` 解析；浏览器按发出请求时的 `document.baseURI` 解析。页面有指向其他源的 `<base>` 时，跨源请求显示为同源路径；请求发出后页面 `pushState` 切换路由时，不以 `/` 开头的相对地址显示为新路由下的路径。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/utils/url.ts`：`displayUrl`
- `packages/next-sdk/page-tools/utils/network.ts`：`waitResult`、`actionNote` 的请求地址
- `packages/next-sdk/page-tools/a11y/frame.ts`：`frameSourceToken`
- `packages/next-sdk/specs/REQ-20261126-action-request-settle/`、`packages/next-sdk/specs/REQ-20261210-same-origin-iframe/`、`packages/next-sdk/specs/REQ-20261214-action-feedback/`
- 工具说明对敏感输入框已有同类约定：显示为 `value="[已脱敏]"`，并说明它不是字面文本
- agent-browser（vercel-labs/agent-browser）`cli/src/native/observe.rs` 的 `sanitize_url`：无法解析的地址显示固定占位符，非 http(s) 地址只显示 scheme，去掉路径中的分号参数

## 范围

### In Scope

- `displayUrl` 在删去内容的位置标出 `…`：有查询串时末尾加 `?…`，有 hash 时加 `#…`，带用户信息时输出 origin（同源地址也输出）并写为 `协议//…@主机`，路径参数写为 `;…`。原地址没有这些部分时不加标记；`;` 后为空时没有删去内容，不加标记。
- 输出的路径（输出 origin 时连同 origin）超过 80 个字符时截断为 79 个字符加 `…`，再接 `?…` / `#…` 标记，标记不被截掉。
- 请求地址在登记时按当时的 `document.baseURI` 解析为绝对地址，与浏览器解析 `fetch`、XHR `open` 相对地址的基准和时机一致；登记时无法解析的地址输出 `[无效地址]`，不在输出时按页面地址重新解析。
- 非 http(s) 地址只输出协议加 `…`（如 `data:…`）。无法解析的地址仍输出 `[无效地址]`（见 `REQ-20261214-action-feedback`），不输出原文的任何部分。
- 工具说明增加一条规则：工具结果中的请求地址与 iframe 的 `src` 只用于识别请求或来源，`…` 处已省略，不要用这些地址发请求或导航。

### Out of Scope

- 掩码方式（保留参数名、遮盖参数值）：参数名也来自页面，签名地址常有多个参数，结果变长，参数值被遮盖后对模型也没有用处。
- 路径中的 token（如 `/reset/<token>`）：无法与业务 ID 区分。
- 改变 iframe 只输出 http(s) 来源的规则。

## 用户故事与验收标准

1. 作为 Agent，我希望看出工具结果中的地址被删去了哪些部分，以便不把它当作完整地址使用。
   - 验收：动作期间发出 `/api/export?id=7&access_token=SECRET-TOKEN#top` 且超过等待上限，`waitResult` 包含 `GET /api/export?…#…（`，不含 `SECRET-TOKEN`、`access_token`、`#top`。
   - 验收：发出 `https://user:pw@files.example.com/dl/report.csv?X-Amz-Signature=SIG-VALUE`，`waitResult` 包含 `GET https://…@files.example.com/dl/report.csv?…（`，不含 `user:pw`、`SIG-VALUE`。
   - 验收：跨源 iframe 的 `src` 为 `https://pay.example.com/checkout?token=abc123#step2`，iframe 行为 `- iframe [src="https://pay.example.com/checkout?…#…" cross-origin] "支付"`。
   - 验收：地址没有查询串、hash、用户信息与路径参数，且不超过 80 个字符时，输出不带标记（如 `GET /api/list（`）；`/p;/list` 输出为 `GET /p;/list（`。
   - 验收：路径超过 80 个字符且带查询串时，输出以 `…?…` 结尾。
   - 验收：页面有 `<base href="https://cdn.example/assets/">`，动作期间以 `fetch` 发出 `data.json?token=abc`、以 XHR 发出 `POST save` 且超过等待上限，`waitResult` 包含 `GET https://cdn.example/assets/data.json?…（` 与 `POST https://cdn.example/assets/save（`。
   - 验收：页面在 `/app/list`，动作期间发出 `items?page=2` 后 `pushState` 到 `/detail/7`，超过等待上限时 `waitResult` 包含 `GET /app/items?…（`。
   - 验收：页面有 `<base href="about:blank">`，动作期间以 `fetch` 发出 `POST save` 被拒绝且页面不变，`actionNote` 包含 `POST [无效地址]（未收到响应）`，不含 `/save`。
2. 作为 Agent，我不希望看到地址中的凭据或会话标识。
   - 验收：iframe 的 `src` 为无法解析的 `http://user:secret@bad host/a?x` 时，iframe 行不含 `secret`，来源为 `[无效地址]`。
   - 验收：动作期间发出 `data:text/plain,SECRET` 与 `/p;jsessionid=SECRET/list` 且超过等待上限，`waitResult` 包含 `GET data:…（` 与 `GET /p;…/list（`，不含 `SECRET`。
   - 验收：动作期间以 XHR 发出带用户信息的同源地址 `http://admin:SECRET-PW@<当前主机>/api/report` 且超过等待上限，`waitResult` 包含 `GET http://…@<当前主机>/api/report（`，不含 `SECRET-PW`。
3. 作为 Agent，我希望工具说明告诉我这些地址的用途与限制。
   - 验收：工具说明包含规则：工具结果中的请求地址与 iframe 的 `src` 只用于识别，`…` 处已省略，不要用来发请求或导航。

## 非功能要求

- 不新增公开 API、配置项或导出类型。
- 标记最多给输出增加 4 个字符（`?…#…`）与用户信息的 `…@`；同源地址带用户信息时另外输出 origin。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] 工具说明、`docs/webmcp-sdk/page-agent-tool.md` 与 `skills/page-agent/SKILL.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
