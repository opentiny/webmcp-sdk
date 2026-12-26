# next-sdk Specs

本目录存放 **本包** Feature Spec 实例（就近原则）。模板见 [`docs/ai-engineering/templates/`](../../../docs/ai-engineering/templates/)。

**Agent**：改本包非琐碎能力前必须先在此建 `REQ-…`（见根 [`AGENTS.md`](../../../AGENTS.md) 任务分流）。

## 命名

`REQ-YYYYMMDD-短横线 slug/`，内含：

- `requirements.md`
- `design.md`
- `tasks.md`

## 状态

草稿 → 评审 → 开发中 → 已交付（写在 `requirements.md` 元信息中）。

## 索引（近期）

| Spec                                                                                      | 说明                                                                                                        |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [`REQ-20261224-factual-tool-results`](./REQ-20261224-factual-tool-results/) | 工具单次结果的文案只陈述已确认的事实与检查范围，不建议下一步操作；`webmcp-cli` 执行期间页面跳转时不再写「执行完成」 |
| [`REQ-20261223-action-navigation-wait`](./REQ-20261223-action-navigation-wait/) | `click` / `fill` / `select` / `scroll` 触发整页跳转时等到新页面替换当前页面（最多 8 秒）；页面离开时返回说明并中止动作，到达上限时在 `waitResult` 中说明 |
| [`REQ-20261215-display-url-omission`](./REQ-20261215-display-url-omission/) | 发给模型的请求地址与 iframe `src` 以 `…` 标出省略的查询串、hash、用户信息与路径参数；无法解析的地址不输出原文；工具说明要求不用这些地址发请求或导航 |
| [`REQ-20261204-batch-steps-fast-exec`](./REQ-20261204-batch-steps-fast-exec/)             | （已交付）`page-agent-tool` 顺序批处理（`action: 'batch'`）与高速执行通道（`executionMode: 'fast'`）         |
| [`REQ-20261214-action-feedback`](./REQ-20261214-action-feedback/) | `click` / `fill` / `select` / `scroll` 的结果列出动作期间出现的提示文案（`announcements`）；`diff` 无变化且动作发出过写请求时附加 `actionNote` |
| [`REQ-20261210-blacklist-text-in-names`](./REQ-20261210-blacklist-text-in-names/) | 配置 `blacklist` 时，黑名单元素的文字与 `title` 不进入祖先、关联控件的名称及序列化时上提的文字 |
| [`REQ-20261210-insecure-context-bypass`](./REQ-20261210-insecure-context-bypass/) | 非安全上下文（纯 HTTP）无条件注入 JS polyfill：初始化窗口内影子化 `isSecureContext`，结束后恢复；成功后 warn 明文风险 |
| [`REQ-20261210-hidden-child-row-text`](./REQ-20261210-hidden-child-row-text/) | `browserState` 中子元素全部隐藏、自身无名称的元素（如 `:hover` 才显示按钮的行）输出可见文字，不再整行丢失 |
| [`REQ-20261210-dropdown-options`](./REQ-20261210-dropdown-options/) | `browserState` 在原生下拉框行下列出选项，自定义下拉的选项分配 `#N`，折叠子树不丢字；`select` 按选项文字或 `value` 匹配，失败时列出可选项 |
| [`REQ-20261210-same-origin-iframe`](./REQ-20261210-same-origin-iframe/) | `browserState` 进入同源 iframe 输出其内容并分配编号，跨源 iframe 标 `cross-origin`；`fill` / `select` 支持 iframe 内控件，敏感控件同样脱敏 |
| [`REQ-20261126-action-request-settle`](./REQ-20261126-action-request-settle/) | `click` / `fill` / `select` / `scroll` 后等待动作期间发起的 `fetch` / XHR 完成（最多 2 秒）再返回状态；超时时在结果中列出未完成的请求 |
| [`REQ-20261201-mask-lazy-mount`](./REQ-20261201-mask-lazy-mount/)                         | SimulatorMask 首次 `show()` 才注入样式 / 插入 wrapper / 创建 Motion；注册不改动页面 DOM                       |
| [`REQ-20261128-page-agent-tool-description`](./REQ-20261128-page-agent-tool-description/) | 工具说明拆为工具契约与自主 Agent 规则；注册选项 `promptMode` / `description`；修正与工具行为不符的条款      |
| [`REQ-20261126-scrollable-container-ref`](./REQ-20261126-scrollable-container-ref/)       | `browserState` 为可滚动区域分配编号并标出剩余屏数                                                           |
| [`REQ-20261126-sensitive-value-redaction`](./REQ-20261126-sensitive-value-redaction/)     | `browserState` 对密码、验证码、银行卡输入框的值输出 `[已脱敏]`                                              |
| [`REQ-20261126-scroll-wheel-fallback`](./REQ-20261126-scroll-wheel-fallback/)             | `scroll` 在文档和容器都不能原生滚动时派发合成滚轮事件，供自行处理滚轮的区域使用                             |
| [`REQ-20261126-scroll-percent`](./REQ-20261126-scroll-percent/)                           | `scroll` 新增 `percent` 按比例跳转，纵向结果附位置百分比 |
| [`REQ-20261126-scroll-inner-container`](./REQ-20261126-scroll-inner-container/)           | `scroll` 在文档不能滚动时滚动内部面板；带编号时滚动最近的可滚动祖先                                         |
| [`REQ-20261123-stable-ref-diff`](./REQ-20261123-stable-ref-diff/)                         | 稳定 DOM 元素 `#ref` 绑定、结构化增量 Diff、阈值熔断回退、`rev`/`REF_NOT_PRESENTED`、单轮清空基线与会话重置 |
| [`REQ-20260904-contenteditable-a11y-ref`](./REQ-20260904-contenteditable-a11y-ref/)       | `browserState` 将 contenteditable 编辑宿主标为可填：textbox + ref + token                                   |
| [`REQ-20260904-force-webmcp-polyfill`](./REQ-20260904-force-webmcp-polyfill/)             | 默认强制 JS polyfill，覆盖会崩溃的 Chromium 实验性 `modelContext`                                           |
| [`REQ-20260903-mask-cursor-lifecycle`](./REQ-20260903-mask-cursor-lifecycle/)             | 遮罩接管态默认不出光标；句柄透传 `showCursor`；操作结束收光标；`cursorMode`                                 |
| [`REQ-20260817-clipboard-handler`](./REQ-20260817-clipboard-handler/)                     | Page Agent `clipboard` action：读写系统剪切板（`text` 有值写、无值读）                                      |
| [`REQ-20260807-dev-entry`](./REQ-20260807-dev-entry/)                                     | 新增 `dev` 入口：将 `dom-inspect` 等本地开发能力从主入口拆出                                                |
| [`REQ-20260729-user-do-action`](./REQ-20260729-user-do-action/)                           | mask 展示期间用户 trusted 点击 → `page-agent-user-do-action` 事件                                           |
| [`REQ-20260727-dom-inspect`](./REQ-20260727-dom-inspect/)                                 | Inspect Assist（`enableInspectAssist`）：点选复制 Cursor 元素卡片，辅助改样式/逻辑                          |
| [`REQ-20260724-pr-gate-auto-artifact`](./REQ-20260724-pr-gate-auto-artifact/)             | PR Gate：标题定类型 + 变更文件自动校验 Repro/Spec                                                           |
| [`REQ-20260722-mask-handle`](./REQ-20260722-mask-handle/)                                 | `registerPageAgentTool` 返回 `{ showMask, hideMask }`                                                       |
| [`REQ-20260722-console-layout-landmark`](./REQ-20260722-console-layout-landmark/)         | `A11yRoleRule.name` + 云控制台 ti-app-layout landmark                                                       |
| [`REQ-20260721-remove-set-navigator`](./REQ-20260721-remove-set-navigator/)               | 移除 setNavigator / routeConfig                                                                             |

## 与测试

Spec 是文档；可执行测试在 `../test/`。禁止把 Spec 放进 `test/`。

## 跨包需求

若改动跨多个包，Spec 放在 **主责包** 的 `specs/`；`feat:` PR 的变更中须同时包含该 Spec 目录和至少一个测试文件（门禁自动校验）。
