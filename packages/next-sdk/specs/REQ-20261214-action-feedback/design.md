# Design：动作结果报告提示文案与无变化时的写请求

## 方案概述

两项信息都在已有的动作窗口内采集：`beginAction()` 开始，`settle()` 结束。

- **提示文案**：新模块 `utils/announcements.ts`。`beginAction()` 调用 `observeAnnouncements()`，在 `document` 上启动 `MutationObserver`（`childList`、`subtree`、`characterData`，以及 `attributeFilter` 为 `hidden`、`aria-hidden`、`style`、`class` 的属性变化）。回调中把以下节点记为候选，并立即记下当时的完整文本、是否隐藏，以及读取时是否跳过了敏感控件（同一候选再次变化时更新记录；新文本为空且没有跳过敏感控件时保留之前的文本，覆盖文本节点 `data` 被改为空的情况，可见性取两次记录中任一次为可见；跳过了敏感控件时不保留，之前的文本可能来自后来才变成敏感字段的控件）：新插入且匹配提示选择器的节点及其匹配的后代；位于 live region 内的新增节点或文本变化。后者与屏幕阅读器的播报范围一致：所在区域为 atomic（`aria-atomic="true"`，或未声明 `aria-atomic` 的 `role="status"` / `"alert"`）时记录整个区域，否则只记录新增的元素（新增文本节点与文本变化记录其父元素），区域里原有的提示不计入。属性变化时，重新读取变化节点内（含自身）仍记为隐藏的候选，使插入时隐藏、之后显示又在 `collect()` 前被移除的提示仍可报告。`settle()` 结束前调用 `collect()` 停止观察并生成结果：仍在文档中的候选重新读取文本与可见性（插入后才填充文本、才显示的组件），按上述规则与之前的记录合并；已移除的候选使用之前的记录；记录中或结束时可见即视为可见；去掉空文本、重复文本，以及文本已包含在祖先候选文本中的候选（祖先文本是之后才写入的其他内容时，内层显示过的提示仍保留），前 3 条截断后为 `announcements`，其余条数为 `announcementsMore`。去重与包含判断都用截断前的完整文本，前 79 个字符相同的不同提示分别计数。
- **写请求**：`utils/network.ts` 的 `track()` 在登记请求时，把非 `GET` / `HEAD` 的请求另记入 `writeRequests`。请求结束时记下结果：`fetch` 收到响应头时取 `status`（不透明响应为 0，记为「状态不可读」），被拒绝时记为「未收到响应」；包装前的封装同步抛错时请求没有发出，从 `writeRequests` 移除；XHR 在 `loadend` 时取 `status`；请求跟踪在第一次 `beginAction()` 时安装，之前调用 `open` 的 XHR 没有记下方法，按 `GET` 登记、不计入写请求；调用 `send` 时 `readyState` 不是 `OPENED`（未调用 `open`，包括复用已结束的 XHR）的请求没有发出，不登记；页面复用同一 XHR 再次调用 `open()` 时，上一个登记由 `open` 包装函数结束，状态码取调用原 `open()` 之前的值（原 `open()` 会把它重置为 0）。状态码为 0（网络错误、中止、超时、收到响应头前被 `open()` 终止）时记为「未收到响应」。`settle()` 返回编号不小于 `firstId` 的写请求，格式为 `方法 地址（结果）`，尚未结束的记为「未完成」，地址经 `displayUrl` 脱敏，相同的字符串只保留一项。`actionNote` 列出前 3 项，其余写「另有 N 项不同的请求未列出」，N 是项数而不是请求数。`writeRequests` 与 `inflight` 一样在进行中的动作数降到 0 时清空。
- **写入结果**：`settle()` 改为返回 `ActionSettleResult`。`withSettleNote()` 写入 `waitResult`、`announcements`、`announcementsMore`（大于 0 时），并在结果 `kind` 为 `diff`、`content` 为 `# (no changes)` 且有写请求时写入 `actionNote`。`scroll` 自行拼装结果，改为同样调用 `withSettleNote()`。

```mermaid
sequenceDiagram
  participant H as handler
  participant N as network.ts
  participant A as announcements.ts
  participant P as 页面
  H->>N: beginAction()
  N->>A: observeAnnouncements()
  H->>P: click / fill / select / scroll
  P->>N: POST /api/claim（登记为写请求）
  P->>A: 插入 role=status「领取成功」（记下文本与可见性）
  H->>N: settle()
  N->>N: 等待请求与 DOM 稳定（不变）
  N->>A: collect()（停止观察，生成 announcements）
  N->>H: { waitResult, announcements, writeRequests }
  H->>H: buildBrowserStateResponse → withSettleNote
```

## 涉及模块 / 文件

| 路径 | 职责 |
| --- | --- |
| `packages/next-sdk/page-tools/utils/announcements.ts` | 新增：动作窗口内采集提示节点文本 |
| `packages/next-sdk/page-tools/utils/network.ts` | 记录写请求；`settle()` 返回 `ActionSettleResult`；`withSettleNote()` 写入三个字段 |
| `packages/next-sdk/page-tools/handlers/scroll.ts` | 结果改由 `withSettleNote()` 附加等待相关字段 |
| `packages/next-sdk/page-tools/page-agent-prompt.md` | 工具说明列出 `announcements`、`announcementsMore`、`waitResult`、`actionNote`；「操作后不需要再调用 `browserState`」注明例外 |
| `docs/webmcp-sdk/page-agent-tool.md` | 用户文档 |
| `packages/next-sdk/skills/page-agent/SKILL.md` | 编码 Agent Skill |

## 核心数据结构 / 类型定义

无新公开类型。模块内类型：

```typescript
// utils/network.ts
interface ActionSettleResult {
  waitResult?: string
  announcements: string[]
  announcementsMore: number
  writeRequests: string[] // 如 'POST /api/submit（200）'，已去重
}
export function beginAction(maxWaitMs = 2000): { settle(): Promise<ActionSettleResult> }
export function withSettleNote<T>(res: T, settled: ActionSettleResult): T

// utils/announcements.ts
export interface CollectedAnnouncements {
  texts: string[] // 最多 3 条
  more: number // 未列出的不同提示文本数
}
export function observeAnnouncements(): { collect(): CollectedAnnouncements }
```

选择器：

- live region（新插入或文本变化）：`[role="status"]`、`[role="alert"]`、`[aria-live="polite"]`、`[aria-live="assertive"]`
- 弹窗（仅新插入）：`[role="dialog"]`、`[role="alertdialog"]`

文本合并空白后保存完整文本，输出时按 Unicode 码点截断到 80 个字符，不拆开代理对。

隐藏判定：自身或祖先带 `hidden` 属性或 `aria-hidden="true"`，或自身、祖先的计算样式 `display: none`，或自身 `visibility: hidden`。文本按 DOM 顺序拼接文本节点，跳过敏感表单控件，以及自身带 `hidden` 属性、`aria-hidden="true"`、`display: none` 或 `visibility: hidden` 的后代与 `script`、`style` 等非内容元素。候选自身隐藏时仍取文本，因为组件常先隐藏插入再显示，候选在 `collect()` 前被移除时要用插入时的记录。不按 `opacity` 判断，toast 常以 `opacity: 0` 插入再淡入。

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
| --- | --- | --- |
| 工具结果 `announcements` 字段 | 新增 | 动作窗口内出现的提示文案，与 Diff 是否变化无关 |
| 工具结果 `announcementsMore` 字段 | 新增 | 去掉嵌套与重复后超过 3 条提示时，未列出的条数 |
| 工具结果 `actionNote` 字段 | 新增 | `diff` 模式下快照无变化、动作窗口内有非 `GET` / `HEAD` 请求时出现，列出请求的状态码 |
| `beginAction().settle()` 返回值 | 修改（模块内） | 由说明文字改为 `ActionSettleResult` |
| `withSettleNote()` 参数 | 修改（模块内） | 由说明文字改为 `ActionSettleResult` |
| `waitResult` 字段 | 不变 | 生成条件与内容不变 |

## 风险与兼容

- **无关提示**：动作期间页面自身出现的提示（自动保存、全局通知）也会列出。`announcements` 只陈述出现的文案，`actionNote` 不以 `announcements` 为空为条件，避免无关提示掩盖写请求。
- **POST 查询与埋点**：会触发 `actionNote`。代价是 Agent 多做一次只读检查；漏报的代价是重复提交，因此采用宽条件，措辞不宣称业务已完成。
- **弹窗重复出现**：真正的确认弹窗新插入时同时出现在 `announcements` 与 `dialogs`，信息重复。
- **观察开销**：观察只在动作窗口内进行，回调对每个新增元素执行一次 `matches` 与 `querySelectorAll`，对新增节点执行一次 `closest`；对每条 `hidden`、`aria-hidden`、`style`、`class` 属性变化遍历一次候选，只对位于变化节点内、仍记为隐藏的候选重新读取。
- **漏报**：提示组件不带上述角色（如 antd 5.29 的 `message` 没有任何 ARIA 属性）、已挂载弹窗只切换显示状态、提示在 Shadow DOM 或 iframe 内、提示在 `settle()` 之后才出现、提示只经由样式表或伪类变化显示后又在 `collect()` 前移除。第一次动作之前调用 `open` 的 XHR 方法未知，不计入写请求：把方法未知的请求都算作写请求会让这类 `GET` 也产生 `actionNote`。

## 备选方案（未采用）

- **延长默认等待时间**：所有动作都会变慢，数秒级的延迟仍然覆盖不了。
- **为不带 `#N` 的节点按 DOM 身份做 Diff**：同文字节点被替换时可以输出增删行，但要改 `structured-yaml-diff` 的匹配键；框架重建列表时会产生大量无意义的增删行，回归面大。
- **拦截重复动作**（同一元素在无变化且有写请求之后再次动作时要求确认）：会拦截计数器、连续添加等合法的重复操作；Agent 也可能改用 `executeJavascript` 重复执行，拦截不到。
- **复用 `detectPageDialog()`**：它要求弹窗位于屏幕中部、文本长度大于 5，短提示与顶部提示检测不到；放宽条件会改变 `dialogs` 字段的现有语义。
