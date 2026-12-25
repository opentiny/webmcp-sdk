# Design：动作结果报告提示文案与无变化时的写请求

## 方案概述

两项信息都在已有的动作窗口内采集：`beginAction()` 开始，`settle()` 结束。

- **提示文案**：新模块 `utils/announcements.ts`。`beginAction()` 调用 `observeAnnouncements()`，在 `document` 上启动 `MutationObserver`（`childList`、`subtree`、`characterData`，以及 `attributeFilter` 为 `hidden`、`aria-hidden`、`style`、`class` 的属性变化）。候选是 `Element` 或 `Text`，每个候选保存 `shown`：最近一次采样时节点已连接、可见、文本非空的文本，尚未满足时为空串；隐藏、清空、移除都不改写它。同一任务内插入又移除的节点在回调时已断开，不会被采样。回调按批处理记录，每批每个候选只采样一次：
  - 新插入且匹配提示选择器的节点及其匹配的后代登记为候选（不论是否可见），并采样；live region 节点只在自身就是 live region 根且不为 `off` 时登记，显式设为 `aria-live="off"` 的 `role="status"` / `"alert"` 不登记。
  - live region 内的新增节点或文本变化（只看 `Element` 与 `Text`，忽略注释等节点）登记变化所在的候选，与屏幕阅读器的播报范围一致。所在区域取 live region 根：从变化所在的元素（文本节点取父元素）向上找第一个有 live 值的节点，live 值取合法的显式 `aria-live`（`off` / `polite` / `assertive`，忽略大小写与首尾空白），没有时取角色的隐含值（`alert` 为 `assertive`，`status` 为 `polite`），与 Chromium 的 `LiveRegionRoot` 一致；根为 `off` 时不登记。所在区域为 atomic（`aria-atomic="true"`，或未声明 `aria-atomic` 的 `role="status"` / `"alert"`）时登记整个区域；否则登记新增的元素，新增文本节点与文本变化登记其父元素，父元素就是该区域时只登记该文本节点。区域里原有的提示不计入。
  - 可见的新增（可见且有文本的节点）或可见文本节点的文字变化，还会让沿祖先链已登记的候选重新采样，覆盖新插入的弹窗随后填入文字、非 atomic 区域里新插入的提示其后代改字的情况。
  - 属性变化的目标是候选自身、祖先或后代时，重新采样该候选：自身或祖先的属性影响候选的可见性，后代的属性影响候选的可见文本。
  - 只因移除子节点造成的文字变化不更新 `shown`（`aria-relevant` 默认不含 removals）：某批记录中候选只有子节点被移除，没有可见的新增或文字变化、也没有属性变化时，记下它当时的文本为 `baseline`；之后采样到与 `baseline` 相同的文本时不覆盖 `shown`。可见的新增或文字变化会清除 `baseline`。同一批内另有可见变化或属性变化时不记 `baseline`，文字变化归于后者。

  `settle()` 结束前调用 `collect()`：处理尚未交给回调的记录后停止观察，只为 `shown` 仍为空、仍在文档中的候选补采一次（结束时才可见、经样式表变为可见的情况），不重新读取已有 `shown` 的候选；去掉空文本、重复文本，以及文本已包含在祖先候选文本中的候选（祖先文本是之后才写入的其他内容时，内层显示过的提示仍保留），前 3 条截断后为 `announcements`，其余条数为 `announcementsMore`。去重与包含判断都用截断前的完整文本，前 79 个字符相同的不同提示分别计数。
- **写请求**：`utils/network.ts` 的 `track()` 在登记请求时，把非 `GET` / `HEAD` 的请求另记入 `writeRequests`。请求结束时记下结果：`fetch` 收到响应头时取 `status`（不透明响应为 0，记为「状态不可读」），被拒绝时记为「未收到响应」；包装前的封装同步抛错时请求没有发出，从 `writeRequests` 移除；XHR 在 `loadend` 时取 `status`；请求跟踪在第一次 `beginAction()` 时安装，之前调用 `open` 的 XHR 没有记下方法与地址，按 `GET` 登记、地址显示为 `[无效地址]`、不计入写请求；调用 `send` 时 `readyState` 不是 `OPENED`（未调用 `open`，包括复用已结束的 XHR）的请求没有发出，不登记；页面复用同一 XHR 再次调用 `open()` 时，上一个登记由 `open` 包装函数结束，状态码取调用原 `open()` 之前的值（原 `open()` 会把它重置为 0）。状态码为 0（网络错误、中止、超时、收到响应头前被 `open()` 终止）时记为「未收到响应」。`settle()` 返回编号不小于 `firstId` 的写请求，格式为 `方法 地址（结果）`，尚未结束的记为「未完成」，地址经 `displayUrl` 脱敏（无法解析的地址显示为 `[无效地址]`，不猜测其中的用户信息），相同的字符串只保留一项。`actionNote` 列出前 3 项，其余写「另有 N 项不同的请求未列出」，N 是项数而不是请求数。`writeRequests` 与 `inflight` 一样在进行中的动作数降到 0 时清空。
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

- live region（新插入或文本变化）：`[role="status"]`、`[role="alert"]`、`[aria-live="polite"]`、`[aria-live="assertive"]`；新插入的匹配节点再按 live region 根过滤，文本变化不经选择器，直接查找 live region 根
- 弹窗（仅新插入）：`[role="dialog"]`、`[role="alertdialog"]`

文本合并空白后保存完整文本，输出时按 Unicode 码点截断到 80 个字符，不拆开代理对。

隐藏判定：自身或祖先带 `hidden` 属性或 `aria-hidden="true"`，或自身、祖先的计算样式 `display: none`，或自身 `visibility: hidden`；文本节点按其父元素判定。文本按 DOM 顺序拼接文本节点，跳过读取时的敏感表单控件，以及自身带 `hidden` 属性、`aria-hidden="true"`、`display: none` 或 `visibility: hidden` 的后代与 `script`、`style` 等非内容元素。控件在文本被记下之后才变成敏感字段时，已记下的文本照常报告：敏感字段只在读取时判断，与 `browserState` 的规则一致。不按 `opacity` 判断，toast 常以 `opacity: 0` 插入再淡入。

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
| --- | --- | --- |
| 工具结果 `announcements` 字段 | 新增 | 动作窗口内出现的提示文案，与 Diff 是否变化无关 |
| 工具结果 `announcementsMore` 字段 | 新增 | 去掉嵌套与重复后超过 3 条提示时，未列出的条数 |
| 工具结果 `actionNote` 字段 | 新增 | `diff` 模式下快照无变化、动作窗口内有非 `GET` / `HEAD` 请求时出现，列出请求的状态码 |
| `beginAction().settle()` 返回值 | 修改（模块内） | 由说明文字改为 `ActionSettleResult` |
| `withSettleNote()` 参数 | 修改（模块内） | 由说明文字改为 `ActionSettleResult` |
| `waitResult` 字段 | 不变 | 本需求不改变其生成条件与内容；整页跳转的说明见 `REQ-20261223-action-navigation-wait` |

## 风险与兼容

- **无关提示**：动作期间页面自身出现的提示（自动保存、全局通知）也会列出。`announcements` 只陈述出现的文案，`actionNote` 不以 `announcements` 为空为条件，避免无关提示掩盖写请求。
- **POST 查询与埋点**：会触发 `actionNote`。代价是 Agent 多做一次只读检查；漏报的代价是重复提交，因此采用宽条件，措辞不宣称业务已完成。
- **弹窗重复出现**：真正的确认弹窗新插入时同时出现在 `announcements` 与 `dialogs`，信息重复。
- **观察开销**：观察只在动作窗口内进行，回调对每个新增元素执行一次 `matches` 与 `querySelectorAll`，对新增节点与文字变化沿祖先链查找一次 live region 根；对每条 `hidden`、`aria-hidden`、`style`、`class` 属性变化遍历一次候选，对与变化节点有祖先或后代关系的候选重新采样，同一批记录中每个候选只采样一次；toast 逐帧改 `style` 做动画时每帧采样一次。
- **漏报**：提示组件不带上述角色（如 antd 5.29 的 `message` 没有任何 ARIA 属性）、已挂载弹窗只切换显示状态、提示在 Shadow DOM 或 iframe 内、提示在 `settle()` 之后才出现、提示只经由样式表或伪类变化显示后又在 `collect()` 前移除。根节点设为 `aria-live="off"`、另由播报节点在下一帧写入文字的 Toast（Radix Toast 1.2.14 及更早、Reka UI 2.5.0 及更早）在后台标签页中执行动作时不报告：浏览器暂停后台标签页的 `requestAnimationFrame`，播报节点在动作窗口内不会写入文字。页面在动作窗口内修改 `aria-live` 时，按回调处理记录时的属性值判断。同一批 DOM 变化中候选既有子节点被移除、又有与可见性无关的属性变化时，移除后的文字可能覆盖之前记下的文本。非 atomic 区域一次追加多个文本片段（如 `保存<b>成功</b>`）时按片段分别报告。第一次动作之前调用 `open` 的 XHR 方法未知，不计入写请求：把方法未知的请求都算作写请求会让这类 `GET` 也产生 `actionNote`。

## 备选方案（未采用）

- **延长默认等待时间**：所有动作都会变慢，数秒级的延迟仍然覆盖不了。
- **为不带 `#N` 的节点按 DOM 身份做 Diff**：同文字节点被替换时可以输出增删行，但要改 `structured-yaml-diff` 的匹配键；框架重建列表时会产生大量无意义的增删行，回归面大。
- **拦截重复动作**（同一元素在无变化且有写请求之后再次动作时要求确认）：会拦截计数器、连续添加等合法的重复操作；Agent 也可能改用 `executeJavascript` 重复执行，拦截不到。
- **复用 `detectPageDialog()`**：它要求弹窗位于屏幕中部、文本长度大于 5，短提示与顶部提示检测不到；放宽条件会改变 `dialogs` 字段的现有语义。
