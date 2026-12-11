# Spec：browserState 不输出敏感输入框的值

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无

## 背景

`browserState` 把 `input` / `textarea` / `select` 的当前值写成 `value="…"` token，供 Agent 在 `fill` 之后从 Diff 确认写入结果。密码框、银行卡号、短信验证码的值也按原样写入，随无障碍树发给 LLM；同时 `aria-valuenow` / `aria-valuetext`、`exposedAttributes`、无障碍名称计算（fallback / Static-Lift / AccName Step 2E）、以及工具层附加的 `dialogs` / `validationErrors` / `tooltips` 均可能把敏感控件的当前值或初始文本带入返回内容。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/a11y/sensitive.ts`：敏感字段判定与脱敏文本采集辅助（内部模块）
- `packages/next-sdk/page-tools/a11y/config.ts`：`computeStates` 输出状态与属性 token
- `packages/next-sdk/page-tools/a11y/vnode.ts` / `utils.ts`：无障碍名称、兜底文本、Static-Lift、tooltip 提取
- `packages/next-sdk/page-tools/utils/dom.ts`：`detectPageDialog`、`detectValidationErrors`、`detectVisibleTooltips`
- `packages/next-sdk/page-tools/page-agent-tool.ts`：跨快照敏感状态切换时的全量回退
- WHATWG HTML 规范 autofill 字段名（ASCII 空白分隔、ASCII 大小写不敏感）：`current-password`、`new-password`、`one-time-code`、`cc-number`、`cc-csc`、`cc-exp`、`cc-exp-month`、`cc-exp-year`
- Claude in Chrome 的页面读取工具对敏感字段输出 `[value redacted]` 占位

## 范围

### In Scope

- 敏感原生表单控件（`input` / `textarea` / `select`）有值时，`value` token 输出占位 `[已脱敏]`，不输出原值；多选 `<select multiple>` 存在任一非空选中项时亦输出 `value="[已脱敏]"`。
- 敏感字段判定：`input[type=password]`（大小写不敏感），或 `autocomplete` 属性按 ASCII 空白分隔且忽略大小写匹配上述任一完整 token（不误匹配 `section-cc-number` 等子串）。
- 空值时与现状一致，不输出 `value` token；写入后出现占位。当字段原本已有值且其他可观察状态未变时，再次 `fill` 前后均为 `value="[已脱敏]"`，Diff 不会出现变化。
- 封堵其他无障碍树与页面状态返回旁路：
  - 敏感字段不输出 `aria-valuenow` / `aria-valuetext`，且 `exposedAttributes`（不区分属性名大小写，如 `value` / `VALUE`）跳过敏感控件的 `value`、`aria-valuenow`、`aria-valuetext`；
  - 敏感控件不通过兜底文本收集、`Static-Lift`、外层普通 `contenteditable` 编辑宿主、或 `aria-describedby` / 框架 tooltip 暴露文本；`aria-describedby` 引用目标位于敏感控件内部（如敏感 `<select>` 的 `<option>`）时不输出其文本；
  - 敏感 `<select>` 不展开 `<option>` 子节点；选项按 `REQ-20261210-dropdown-options` 逐行列出，但选项文字中含数字（包括全角数字等 Unicode 十进制数字）的词，ASCII 字母和数字替换为 `#`，不输出 `[selected]`，选项超过上限时也不额外列出选中项；`select` 动作的错误信息只列出打码后的选项文字，不列 `value`；
  - 计算 accessible name 时，不把敏感控件的值、选中项或内部节点文本算入名称。覆盖的名称来源：`aria-labelledby` / `aria-owns` 引用（含自身引用、多跳引用、引用局部构树根之外的元素、引用敏感控件内部节点）、关联 `<label>`（含多个 `<label>` 与包裹目标控件的 `<label>`）、Shadow DOM `<slot>` 的分配内容、空 `aria-label` 或无效 `aria-labelledby` 之后的内容汇总、表格单元格与按钮等容器，以及敏感 `input[type=button|submit|reset]` 自身的 `value`。名称来源可能触及敏感控件时只保留可确定安全的来源（`aria-label`、不触及敏感控件的引用目标与 `<label>`、自身非敏感文本），其余来源省略，仍保留可操作 `#N`；
  - 以敏感控件或其内部节点作为 `buildA11yTree` / `searchA11yTree` 的根时，不输出其内部选项；无名称节点的 `title` 兜底不读取敏感控件内部节点的 `title`；
  - `dialogs` / `validationErrors` / `tooltips` 文本采集跳过内部敏感表单控件子树；
  - 同一会话内，若页面上出现上一份快照基线中不是敏感控件的敏感控件（原有控件转为敏感，或框架替换出新的敏感控件元素，含无 `#N`、已隐藏的控件），且本次 Diff 含删除行，则返回 `full` 快照，避免 Diff 的 `-` 删除行再次输出旧明文；只有新增行时不因此回退 `full`，仍按体积熔断等已有规则决定返回 Diff 还是 `full`。

### Out of Scope

- 页面上以普通静态文本显示的卡号、手机号、页面 URL、标题，或站点主动复制到其他非值属性（如 `data-*`、`aria-label`）中的内容。
- 未声明 `type=password` 也未声明上述标准 `autocomplete` 的普通输入框（例如用普通文本框收密码，或显隐开关将 `type="password"` 改为无 `autocomplete` 的 `type="text"`）。
- 非原生控件（如 `div[contenteditable]` 自身声明 `autocomplete`）不纳入敏感字段判定，以保持现有 `contenteditable` 编辑宿主行为约定；但其内部嵌套敏感原生控件时会被排除吸收。
- `executeJavascript` 返回值、`fill` 的入参（入参来自 LLM 本身）、以及开发期 Inspect Assist（`packages/next-sdk/dom-inspect/metadata.ts`）。
- 新增配置项或公开导出符号（本 Spec 不提供关闭脱敏或自定义判定的开关）。
- 字段转为敏感前已经以明文发给模型的值：后续 `full` 快照只保证之后的响应不再重复该值，不能撤回已发送内容；控件在转为敏感的同一步内被移出 DOM 时，不再检测其敏感态。

## 用户故事与验收标准

1. 作为集成方，我希望密码、银行卡、验证码的值不出现在发给 LLM 的页面状态里（无论 `browserState`、`searchTree` 还是 `dialogs` / `validationErrors` / `tooltips`）。
   - 验收：上述字段有值时（含大小写混合 `autocomplete`、多 token 前缀 `section-pay shipping cc-number`、`<select>` / `<select multiple>`、`aria-valuenow`、`exposedAttributes: ['value'] / ['VALUE']`、无 label `<textarea>`、`Static-Lift`、AccName Step 2E 引用与容器场景、`aria-owns`、多跳与成环引用、空 `aria-label` / 无效 `aria-labelledby`、敏感按钮型 `input`、多个关联 `<label>`、`<slot>`、局部构树根外的引用、以敏感 `<select>` 为构树根、弹窗/校验错误/tooltip 内嵌场景），工具输出不含原值，敏感控件保留可访问名（存在安全来源时）与 `#N` 并含 `value="[已脱敏]"`。
2. 作为 Agent，我希望 `fill` 敏感字段后能从 Diff 判断由空变非空，且不会将敏感字段误判或反复填错。
   - 验收：空密码框不输出 `value`；经真实 `fill` 写入值后输出 `value="[已脱敏]"` 且 Diff 呈现新增变化；字段由非敏感切为敏感（含无 `#N` 或同时隐藏的控件）、或被替换为新的敏感控件元素时，若 Diff 含删除行则返回 `full` 快照，输出不含旧明文；新出现敏感控件且只有新增行时，未命中体积熔断等已有全量条件则返回 Diff。
3. 作为集成方，我希望普通输入框、`section-cc-number` 前缀字段、普通 `contenteditable` 编辑宿主与隐藏 `aria-describedby` 提示照常工作。
   - 验收：`autocomplete="name"`、`autocomplete="section-cc-number name"` 仍输出原值；普通 `contenteditable` 与隐藏 `aria-describedby` tooltip 行为不受破坏；页面不含敏感控件时，无障碍树输出与未加入脱敏逻辑时一致。

## 非功能要求

- 不新增公开 API、类型或配置项（辅助模块 `a11y/sensitive.ts` 不通过 `a11y-tree.ts` 或包入口导出）。
- 不修改在线 DOM 的 `.value`，也不 monkey-patch 原生 DOM 属性 getter。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/page-tools/page-agent-prompt.md` 与 `skills/page-agent/SKILL.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test`、`pnpm -F @opentiny/next-sdk build` 与本地 `pr-gate` 通过
