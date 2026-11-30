# Spec：page-agent-tool 工具说明分层与宿主覆盖

## 元信息

- 状态：开发中
- 主责包：`packages/next-sdk`
- 关联 Issue：无

## 背景（变更前）

变更前，`page-agent-tool` 的 `description` 是 `page-agent-prompt.md` 全文加上「已禁用 executeJavascript」提示（仅在关闭 JS 时追加）。全文是为「自主页面 Agent」写的系统提示，混有两类内容：

1. 工具契约：页面状态格式、`#N` 规则、`responseMode`、Diff 语义、错误码与恢复方式。
2. 自主 Agent 的行为规则：人设（`<intro>`）、「你只能处理单页应用」「不要点击 `target=_blank` 链接」、失败哲学、反问用户、任务结束条件、验证码与登录策略等。

宿主把该工具交给自己的 Agent 时（例如浏览器扩展的主 Agent 或子 Agent），第 2 类规则与宿主能力冲突：扩展有多 Tab 能力，模型却按工具说明拒绝点击新 Tab 链接，改用 `executeJavascript` 修改 `location.href`。宿主目前无法改写说明：`registerPageAgentTool` 写死 `description`，`PageAgentToolOptions` 没有对应选项。

默认文本还有对所有宿主都不成立的内容：

- `<input>` 段描述 `<agent_history>`、`<agent_state>`、`<user_request>`、`<step_info>` 输入结构，工具调用中不存在这些结构。
- 「在执行页面操作之前，你必须先调用 browserState」与 `schema.ts` 中 `action` 的同义描述，和 `<responseMode>` 中「动作执行后自动返回 diff，无需再次调用 browserState」矛盾。
- 参数名写为 `num_pages`，`inputSchema` 中为 `numPages`。
- `<browser_state>` 列出「可交互元素总数」，返回的快照（`BrowserStateSnapshot`）没有该字段。
- 「默认情况下，仅列出可见视口中的元素」与 `responseMode` 的「返回当前视口中完整的树」：无障碍树不按视口裁剪，而是受隐藏元素（`isHidden`）、配置排除与无障碍树精简规则影响。
- `numPages` 只对上下滚动生效，水平滚动按 `pixels`（默认 300）。

## 领域术语表

- **工具契约（tool guide）**：任何宿主调用 `page-agent-tool` 都需要知道的内容：动作、参数、返回格式、`#N` 与 Diff 语义、错误码。
- **自主 Agent 规则（agent rules）**：只适用于「把该工具作为唯一能力的自主页面 Agent」的行为策略：人设、能力边界、失败与结束条件、验证码与登录策略、任务规划。
- **说明模式（`promptMode`）**：`'full'` 为工具契约 + 自主 Agent 规则（默认）；`'toolOnly'` 只有工具契约。

## 目标用户 / 场景

- **有自己系统提示的宿主**（浏览器扩展、Agent 框架）：用 `promptMode: 'toolOnly'` 去掉自主 Agent 规则，行为策略写在宿主自己的系统提示里；需要时用 `description` 在默认文本基础上增删。
- **直接集成、没有自己系统提示的宿主**：不传新选项，说明保持工具契约 + 自主 Agent 规则。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/page-agent-tool.ts`：工具注册与 `description` 拼接
- `packages/next-sdk/page-tools/page-agent-prompt.md`：默认说明
- `packages/next-sdk/page-tools/schema.ts`：`inputSchema` 字段描述
- `packages/next-sdk/page-tools/tool-config.ts`：`PageAgentToolOptions` 与运行期配置
- `packages/next-sdk/page-tools/a11y/utils.ts`：`isHidden`（隐藏元素过滤）
- Anthropic《Writing effective tools for agents》：工具说明写动作、参数、返回与副作用，工作流策略由宿主系统提示承担

## 范围

### In Scope

- 默认说明拆为工具契约（`page-agent-prompt.md`）与自主 Agent 规则（`page-agent-agent-rules.md`）两个文件，并导出两段文本。
- `registerPageAgentTool` 增加注册时选项 `promptMode` 与 `description`。
- 修正上文列出的错误条款（同时改 `schema.ts` 中 `action` 的描述）。
- 同步用户文档 `docs/webmcp-sdk/page-agent-tool.md` 与 `skills/page-agent/SKILL.md`。

### Out of Scope

- 运行期修改说明（`setPageAgentToolConfig` 不接受 `promptMode` / `description`）。
- 把 `page-agent-tool` 拆成多个工具，或改变工具名与 `inputSchema` 字段。
- 页面多份 SDK 副本先后注册时的覆盖顺序（仍为后注册者生效）。

## 用户故事与验收标准

1. 作为直接集成的站点，我不传新选项，以便行为不变。
   - 验收：不传 `promptMode` / `description` 时，`description` 为工具契约 + 自主 Agent 规则（+ 禁用 JS 提示）。
2. 作为浏览器扩展宿主，我传 `promptMode: 'toolOnly'`，以便模型不再收到与扩展能力冲突的规则。
   - 验收：`description` 不含「单页应用」「target=_blank」等自主 Agent 规则，仍含 `#N`、`responseMode`、`REF_NOT_PRESENTED` 等工具契约。
3. 作为宿主，我用函数形式的 `description` 在默认文本上追加或删减，以便上游更新工具契约时自动跟进。
   - 验收：函数收到 `{ defaultDescription, toolGuide, agentRules }`，返回值作为说明；`defaultDescription` 随 `promptMode` 变化。
   - 验收：传字符串时整段替换。
4. 作为宿主，我关闭 `enableExecuteJavascript` 后覆盖了说明，以便说明与配置仍一致。
   - 验收：`enableExecuteJavascript` 为 `false` 时，无论是否覆盖，末尾都追加禁用提示；未传时按默认开启处理。
5. 作为调用该工具的模型，我读到的说明与工具实际行为一致。
   - 验收：默认说明与 `action` 字段描述不再要求「每次操作前必须先调用 browserState」，改为当前上下文没有有效 `#N` 时先调用 `browserState` 或 `searchTree`；明确需要 `#N` 的操作动作成功后自动返回页面状态（区别于 `clipboard` / `executeJavascript`）；参数名为 `numPages`；不再出现 `<agent_history>`、`<user_request>` 等不存在的结构、「可交互元素总数」与「仅列出可见视口中的元素」（改为说明页面树不按视口裁剪，仍受过滤与无障碍树精简规则影响）。
6. 作为宿主，我的 `description` 参数或回调异常时，页面上已注册的工具不受影响。
   - 验收：仅 `description === undefined` 回退默认说明；显式传入 `null`、其他非字符串、回调返回非字符串（含带 `trim` 方法的非字符串对象）、说明为空或纯空白、回调抛错，或传给 `resolvePageAgentToolDescription` 的 `options` 为 `null`/`undefined`/非对象且非函数时，在变更全局配置与注销旧工具之前直接抛出 `TypeError`（或宿主回调原异常），已注册的 `page-agent-tool` 与运行期配置保持不变。

## 非功能要求

- 兼容性：新增选项均可选；导出符号只增不删；工具名与 `inputSchema` 字段不变。
- 默认文本有内容变化（修正错误条款，`<browser_rules>` 中的策略条目移到自主 Agent 规则末尾），属于有意的行为变更。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] 用户文档、`skills/page-agent/SKILL.md`、`specs/README.md` 已更新
