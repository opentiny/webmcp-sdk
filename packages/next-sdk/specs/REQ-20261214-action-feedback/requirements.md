# Spec：动作结果报告提示文案与无变化时的写请求

## 元信息

- 状态：开发中（已实现，待评审）
- 主责包：`packages/next-sdk`
- 关联 Issue：无

## 背景

有副作用的动作（提交、领取、删除）执行后，工具返回的 Diff 为 `# (no changes)` 时，Agent 常判断动作没有生效并再次执行，造成重复提交。以下两种页面在动作已经生效时仍会得到 `# (no changes)`：

1. **反馈文案与上一次相同**：每次领取后插入「领取成功」提示，1.5 秒后移除。连续领取第二张时，上一条提示已移除、新提示插入，前后两份快照都只有一行「领取成功」，Diff 没有变化。不带 `#N` 的行只按文本比较。
2. **页面延迟更新**：点击发出 `POST` 请求，请求很快完成，页面在数秒后才显示结果（异步审批、后台任务）。动作返回时页面确实没有变化。`REQ-20261126-action-request-settle` 只等待请求完成，由定时器延迟渲染的内容不在其范围内。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/utils/network.ts`：`beginAction()` / `settle()` / `withSettleNote()`
- `packages/next-sdk/specs/REQ-20261126-action-request-settle/`
- WAI-ARIA live region：屏幕阅读器在 `role="status"`、`role="alert"`、`aria-live` 区域的内容变化时播报，与页面树是否变化无关
- WAI-ARIA 1.2：`role="alert"` 隐含 `aria-live="assertive"`，`role="status"` 隐含 `aria-live="polite"`，显式的 `aria-live` 优先；`off` 表示焦点不在区域内时不播报。Chromium（`AXObject::LiveRegionStatus` / `LiveRegionRoot`）取自身或最近一个有 live 值的祖先为 live region 根，非法的 `aria-live` 取值按未声明处理，根为 `off` 时不播报
- Radix Toast（`@radix-ui/react-toast` 1.2.14 及更早）与 Reka UI（2.5.0 及更早，含 radix-vue 1.9）的 Toast 根节点带 `aria-live="off"`（角色分别为 `status`、`alert`），另插入一个视觉隐藏的播报节点（`role` 相同，`aria-live` 为 `polite` 或 `assertive`），在之后的帧写入 Toast Provider 的 `label`（默认为 `Notification`）加提示文字；1.2.15 与 2.12.0 去掉了根节点的 `aria-live="off"`
- WAI-ARIA 1.2：`role="alert"` / `"status"` 隐含 `aria-atomic="true"`；非 atomic 区域只播报变化的部分。Sonner 的 toast 插入在常驻的 `section[aria-live="polite"]` 中，toast 自身不带角色
- WebOperator（arXiv:2512.12692 §3.2）以 POST / PUT / DELETE 请求判断动作是否有持久副作用，并说明 GraphQL、WebSocket 上的修改识别不到
- arXiv:2609.29095 §6.6（API 工具场景）：工具说明删去「读取有延迟」后重复写入率由 22% 升至 34%，增加「not idempotent」警告只由 22% 变为 24%；`actionNote` 因此说明页面可能延迟显示结果，而不只是要求不要重复
- TinyVue `Modal.message`（`@opentiny/vue-modal` 3.32.0）渲染为 `div.tiny-modal__box[role="dialog"][aria-modal="true"]`，不带 live region 属性；`detectPageDialog()` 要求文本长度大于 5 且弹窗位于屏幕中部，「保存成功」这类提示不会出现在 `dialogs` 字段中

## 范围

### In Scope

- `click`、`fill`、`select`、`scroll` 的动作窗口（`beginAction()` 到 `settle()` 结束）内：
  - 采集新插入或文本发生变化的 `role="status"`、`role="alert"`、`aria-live="polite"`、`aria-live="assertive"` 节点，以及新插入的 `role="dialog"`、`role="alertdialog"` 节点的文本，写入结果的 `announcements` 字段；按完整文本去掉重复文本、以及文本已包含在外层候选中的内层候选后，超过 3 条时，未列出的条数写入 `announcementsMore` 字段。每个节点报告它在动作窗口内最近一次可见时的非空文本：节点之后被隐藏、被移除或文字被清空时，仍报告该文本；同一任务内插入又移除、从未可见的节点不报告。节点插入时隐藏、在窗口内因自身、祖先或后代的 `hidden`、`aria-hidden`、`style`、`class` 变化而显示时，报告显示后的文本。新插入的弹窗、以及 live region 内新插入的提示，其后代在窗口内新增或改变可见文字时，报告整个节点更新后的文本。live region 按屏幕阅读器的播报范围取文本：变化所在的 live region 根（自身或最近一个有 live 值的祖先，合法的显式 `aria-live` 优先于角色的隐含值）为 `off` 时不采集，新插入的 `role="status"` / `"alert"` 节点显式设为 `aria-live="off"` 时也不采集；`aria-atomic="true"` 或未声明 `aria-atomic` 的 `role="status"` / `"alert"` 区域取整个区域，其他区域只取新插入或文字变化的元素；变化的是非 atomic 区域的直接文本子节点时，只取该文本节点。文本跳过读取时的敏感表单控件。
  - 记录动作窗口内开始的非 `GET` / `HEAD` 的 `fetch` / XHR 请求。`responseMode` 为 `diff` 且 Diff 为 `# (no changes)` 时，如果有这类请求，结果增加 `actionNote` 字段，说明观察到的请求及其结果（HTTP 状态码、未收到响应、状态不可读或未完成）、页面快照没有变化、无法确认业务结果、页面可能在请求结束数秒后才显示结果，提示先等待再检查页面、不要重复执行。
- 工具说明列出 `announcements`、`announcementsMore`、`waitResult`、`actionNote` 字段；「操作后不需要再调用 `browserState`」的说明注明结果带 `waitResult` 或 `actionNote` 时除外。

### Out of Scope

- 动作窗口结束后才出现的提示，以及已挂载的弹窗只切换显示状态（`v-show`、`class`）的情况。
- live region 只因移除子节点而改变的文字：`aria-relevant` 默认为 `additions text`，屏幕阅读器不播报移除，已记下的文本不会被移除后的文字替换。不读取页面声明的 `aria-relevant`。
- 提示内的表单控件在文本被记下之后才变成敏感字段（如之后才设 `autocomplete="one-time-code"`）：已记下的文本照常报告。
- 在同一个任务中写入后又同步清空、从未渲染的文字。
- Shadow DOM 与同源 iframe 内的提示节点。
- `role="log"` 区域（实时日志、聊天记录常带此角色，容易带入与动作无关的内容）。
- 判断请求是否成功、业务是否完成；`actionNote` 只陈述观察到的请求。
- 页面在工具第一次执行动作（请求跟踪安装）之前调用 `open`、在动作期间才 `send` 的 XHR：方法未知，不计入 `actionNote`。
- 用 `GET` 执行写操作的页面：不产生 `actionNote`。
- 延长默认等待时间、改变 Diff 算法、拦截重复动作。

## 用户故事与验收标准

1. 作为 Agent，连续领取时，我希望知道本次动作出现了提示，即使提示文字与上一次相同。
   - 验收：每次点击后移除旧的 `role="status"`「领取成功」并插入新的同文字提示；第二次 `click` 返回的 `content` 为 `# (no changes)`，`announcements` 为 `["领取成功"]`。
2. 作为 Agent，我希望提示在返回前已消失、或在已有提示区域内更新文字时也能看到。
   - 验收：点击后插入 `role="alert"`「已删除」并在 50ms 后移除，`announcements` 为 `["已删除"]`。
   - 验收：已有 `aria-live="polite"` 区域的文字从「待提交」改为「提交中」，`announcements` 为 `["提交中"]`。
   - 验收：常驻的空 `role="status"` 区域显示「保存成功」，50ms 后文字被清空，`announcements` 为 `["保存成功"]`。
   - 验收：常驻的 `role="status"` 区域内文本节点的 `data` 改为「保存成功」，50ms 后改为空字符串（Vue 更新 `{{ msg }}` 的方式），`announcements` 为 `["保存成功"]`。
   - 验收：常驻的 `section[aria-live="polite"]` 中已有「已领取 A 券」，点击后插入「已领取 B 券」，`announcements` 为 `["已领取 B 券"]`。
   - 验收：`aria-atomic="true"` 的区域、以及 `role="status"` 的区域在「第 1 步，共 3 步」后追加「（已保存）」，`announcements` 为整个区域的文字。
   - 验收：`aria-live="polite"` 区域内的 `role="status"` 显示「草稿已保存」后被清空，外层区域随后直接追加「已同步」，`announcements` 为 `["草稿已保存", "已同步"]`。
   - 验收：点击后插入带 `hidden` 的 `role="status"`「已删除」，或插入 `display: none` 容器内的该提示，20ms 后显示、60ms 后移除，`announcements` 为 `["已删除"]`。
   - 验收：常驻的 `role="status"` 显示「保存成功」后被隐藏，隐藏期间文字改为「已关闭」，`announcements` 为 `["保存成功"]`。
   - 验收：非 atomic 区域「待同步<span>（共 3 项）</span>」直接追加文本节点「已同步」，或把原有文本节点改为「已同步」，`announcements` 为 `["已同步"]`。
   - 验收：点击后插入空的 `role="dialog"`，20ms 后填入「保存成功」、40ms 后移除，`announcements` 为 `["保存成功"]`。
   - 验收：常驻的 `section[aria-live="polite"]` 中插入「保存<span>中</span>」，20ms 后 `span` 的文字改为「成功」，`announcements` 为 `["保存成功"]`。
   - 验收：点击后插入 `role="status"`「订单状态：<b>已提交</b>」，之后移除 `<b>`、再修改提示的 `style`，`announcements` 为 `["订单状态：已提交"]`；移除子节点之后另有可见文字新增，或同时显示了隐藏的后代时，报告新的文字。
3. 作为 Agent，我希望看到以 `role="dialog"` 渲染的成功提示。
   - 验收：点击后插入外层容器，其后代 `[role="dialog"]` 的文字为「保存成功」，`announcements` 为 `["保存成功"]`；`role="alertdialog"` 同样报告。
4. 作为 Agent，我不希望看到与提示无关的内容。
   - 验收：点击后插入不带上述角色的普通节点，结果不含 `announcements`。
   - 验收：点击后插入带 `hidden` 属性或 `display: none` 的 `[role="dialog"]`，结果不含 `announcements`。
   - 验收：提示内含密码输入框时，`announcements` 不含输入框的值。
   - 验收：提示内带 `aria-hidden="true"` 的图标文字、带 `hidden` 属性或 `display: none` 的后代不进入 `announcements` 的文本。
   - 验收：点击后插入 5 条不同的 `role="status"` 提示，`announcements` 为前 3 条，`announcementsMore` 为 2；正好 3 条时结果不含 `announcementsMore`。
   - 验收：点击后插入 3 条不同的提示，以及一条重复提示、一条带 `hidden` 的提示和一个内含 `role="status"` 的 `role="alert"`，`announcementsMore` 为 1。
   - 验收：提示文字为 78 个汉字后接「😀xyz」时，`announcements` 为 78 个汉字后接「😀…」，不拆开 emoji。
   - 验收：点击后插入 5 条前 79 个字符相同、超过 80 个字符的不同提示，`announcements` 为 3 条截断后的文本，`announcementsMore` 为 2。
   - 验收：同一任务内插入 `role="status"`「保存成功」又立即移除，结果不含 `announcements`。
   - 验收：非 atomic 区域插入注释节点，结果不含 `announcements`。
   - 验收：`role="status"` 或 `role="alert"` 显式设为 `aria-live="off"`，或 `role="status"` 内设为 `aria-live="off"` 的子区域，动作后文字改为「保存成功」，结果不含 `announcements`；设为 `off` 的容器内的 `role="status"` 或 `aria-live="polite"` 区域、以及 `aria-live` 取值非法的 `role="status"`，文字改变时 `announcements` 为 `["保存成功"]`。
   - 验收：点击后插入 `role="alert"` 且 `aria-live="off"` 的提示「保存成功」，以及视觉隐藏的播报节点（`role="alert"`、`aria-live="polite"`），播报节点 32ms 后写入「Notification 保存成功 撤销」，`announcements` 为 `["Notification 保存成功 撤销"]`。
5. 作为 Agent，动作发出写请求而页面暂未变化时，我希望知道结果无法确认，而不是判断动作没有生效。
   - 验收：点击发出 `POST /api/submit?token=abc` 且请求立即完成、页面不变，结果的 `actionNote` 包含 `POST /api/submit`，不含 `token`，不含「成功」。
   - 验收：同时出现提示时，`announcements` 与 `actionNote` 都返回。
   - 验收：`fetch` 的 `POST` 地址无法解析且带用户信息（含前导空格、多余斜杠）时，`actionNote` 包含 `POST [无效地址]（未收到响应）`，不含用户信息。
   - 验收：`fetch` 的 `POST /api/claim` 返回 409 时，`actionNote` 包含 `POST /api/claim（409）`；`fetch` 被拒绝时包含 `POST /api/claim（未收到响应）`；XHR 的 `POST /api/claim` 以状态码 500 结束时包含 `POST /api/claim（500）`。
   - 验收：点击发出 6 个 `POST`，其中 2 个的地址与结果相同，`actionNote` 列出前 3 项，并说明「另有 2 项不同的请求未列出」。
6. 作为 Agent，我不希望在无关情况下看到 `actionNote`。
   - 验收：点击只发出 `GET` 请求、页面不变时，结果不含 `actionNote`。
   - 验收：点击发出 `POST` 请求且页面有变化时，结果不含 `actionNote`。
   - 验收：页面在包装前安装的 `fetch` 封装对 `POST` 请求同步抛错、页面捕获异常且页面不变时，结果不含 `actionNote`。
   - 验收：前一次点击发出 `POST` 并出现提示，下一次点击不发请求、不出现提示时，下一次结果不含 `announcements` 与 `actionNote`。
   - 验收：前一次点击用某个 XHR 发出 `POST` 并完成，下一次点击未调用 `open` 就对它调用 `send`、页面捕获异常时，下一次结果不含 `actionNote`。
   - 验收：`responseMode` 为 `full` 时，点击发出 `POST` 并出现提示，结果含 `announcements`，不含 `actionNote`。

## 非功能要求

- 不新增公开 API、配置项或导出类型；`announcements`、`announcementsMore` 与 `actionNote` 与 `waitResult` 一样，是结果 JSON 的可选字段。
- `announcements` 最多 3 条，每条合并空白后最多 80 个字符（按 Unicode 码点计）；`actionNote` 最多列出 3 项，方法、地址与结果都相同的请求合并为一项，地址经 `displayUrl` 去掉查询串、hash 与用户信息，无法解析的地址显示为 `[无效地址]`（省略处的标记见 `REQ-20261215-display-url-omission`）。
- 不改变动作的等待时长。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md` 与 `skills/page-agent/SKILL.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
