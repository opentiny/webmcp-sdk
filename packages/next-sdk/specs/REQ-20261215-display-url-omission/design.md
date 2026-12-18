# Design：发给模型的地址标出省略的部分

## 方案概述

`utils/url.ts` 的 `displayUrl` 标出省略的部分，调用方（`waitResult`、`actionNote` 的请求地址，iframe 行的 `src`）不变；工具说明增加一条规则。

传入 `displayUrl` 的都是绝对地址：iframe 的 `src` 属性已由浏览器按文档 base URL 解析；`utils/network.ts` 在 `fetch` 调用时与 XHR `open` 时按 `document.baseURI` 解析请求地址再登记。浏览器在这两个时刻按当时的 base URL 解析相对地址，`<base>` 与 `pushState` 都会改变它，输出时（动作结束后）再解析会得到与实际请求不同的地址。因此 `displayUrl` 不带 base 解析：登记时无法解析的地址（包括 `<base>` 指向 `about:blank` 等不透明地址时的相对地址）原样登记，输出 `[无效地址]`，不按输出时的页面地址解析。

`displayUrl(url)` 按以下顺序处理：

1. `new URL(url)`（不带 base）解析失败时返回 `[无效地址]`，不输出原文的任何部分：原文在 `?` 之前可能含用户信息。
2. 协议不是 `http:` / `https:` 时返回 `协议…`（如 `data:…`、`blob:…`）。`data:` 地址的路径就是内容本身，`blob:` 地址内嵌另一个地址，都不输出。
3. 路径中每段 `;` 之后有内容时，`;` 及其后内容替换为 `;…`（如 `/p;jsessionid=…/list` → `/p;…/list`），路径参数常带会话标识。`;` 后为空时没有删去内容，保持不变。
4. 同源且不带用户信息时主体为路径；其他情况主体为 `origin + 路径`，带用户信息时 origin 写为 `协议//…@主机`。`URL.origin` 不含用户信息，同源地址若只输出路径，删去的用户信息就没有位置标记。
5. 主体超过 80 个字符时截断为 79 个字符加 `…`。
6. 有查询串时接 `?…`，有 hash 时接 `#…`。标记在截断之后追加，不会被截掉。

表中以 `/` 开头的输入指当前页面同源的绝对地址。

| 输入 | 输出 |
| --- | --- |
| `/api/export?id=7&access_token=X#top`（同源） | `/api/export?…#…` |
| `https://u:p@files.example.com/dl/a.csv?sig=X` | `https://…@files.example.com/dl/a.csv?…` |
| `https://u:p@app.example/a`（当前页面在 `https://app.example`） | `https://…@app.example/a` |
| `/p;jsessionid=X/list` | `/p;…/list` |
| `/p;/list` | `/p;/list` |
| `data:text/plain,X` | `data:…` |
| `http://u:p@bad host/a?x`（无法解析） | `[无效地址]` |
| `save`（登记时无法解析的相对地址） | `[无效地址]` |
| `/api/list` | `/api/list` |

省略处统一写 `…`：工具说明只需说明一种标记。原来的截断写 `...`，改为 `…` 后同样表示「此处有省略」。

## 涉及模块 / 文件

| 路径 | 职责 |
| --- | --- |
| `packages/next-sdk/page-tools/utils/url.ts` | `displayUrl` 标出省略的部分，处理无法解析与非 http(s) 地址 |
| `packages/next-sdk/page-tools/utils/network.ts` | 登记请求时按 `document.baseURI` 解析为绝对地址 |
| `packages/next-sdk/page-tools/page-agent-prompt.md` | 增加地址用途的规则 |
| `docs/webmcp-sdk/page-agent-tool.md` | 用户文档中 `waitResult` 与 iframe 来源的地址说明 |
| `packages/next-sdk/skills/page-agent/SKILL.md` | 编码 Agent Skill |
| `packages/next-sdk/specs/REQ-20261126-action-request-settle/`、`REQ-20261210-same-origin-iframe/`、`REQ-20261214-action-feedback/` | 地址格式的描述指向本 Spec |

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
| --- | --- | --- |
| `waitResult`、`actionNote` 中的请求地址 | 修改 | 删去的部分以 `…` 标出 |
| iframe 行的 `src` | 修改 | 同上；无法解析时为 `[无效地址]` |
| `waitResult`、`actionNote` 中的相对请求地址 | 修复 | 按发出请求时的 `document.baseURI` 解析，与实际请求的 origin 与路径一致 |
| `displayUrl` | 修改（模块内） | 不从包入口导出 |

## 风险与兼容

- 依赖 `waitResult` 原文做字符串匹配的调用方会受影响；该字段是给模型的说明文字，没有格式承诺。
- 路径中合法的 `;`（非路径参数）也会被替换为 `;…`，只影响展示。

## 备选方案（未采用）

- **掩码（`?token=***&id=***`）**：参数名同样来自页面；签名地址常有多个参数，输出明显变长；值被遮盖后对模型没有用处。
- **只在工具说明中声明地址经过处理，不加标记**：模型无法区分「原地址就是这样」与「原地址被删减过」。
