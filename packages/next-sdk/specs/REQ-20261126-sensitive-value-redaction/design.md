# Design：browserState 不输出敏感输入框的值

## 方案概述

将敏感字段判定与脱敏文本采集收敛在内部模块 `packages/next-sdk/page-tools/a11y/sensitive.ts`（不经 `a11y-tree.ts` 与 `index.ts` 导出），并在所有会把表单控件值带入 LLM 上下文的通道统一拦截：

1. **状态与属性 token（`a11y/config.ts`）**：`computeStates` 对敏感控件主值输出 `value="[已脱敏]"`（含 `<select multiple>` 非空选中项检测），省略敏感控件的 `aria-valuenow` / `aria-valuetext`，并在 `exposedAttributes` 中跳过敏感控件的 `value` / `aria-valuenow` / `aria-valuetext`（不区分大小写）；普通 `contenteditable` 编辑宿主采集可见文本时跳过内嵌敏感控件子树。
2. **无障碍名称、兜底文本、Static-Lift 与 `<option>`（`a11y/vnode.ts`、`a11y/utils.ts`）**：
   - 构树前 `buildSensitiveTreeContext` 扫描**整个文档**（含 open ShadowRoot，不限于构树根，覆盖局部根引用根外元素的情况），得到三个集合：敏感控件、敏感控件内部节点（如敏感 `<select>` 的 `<option>`）、受污染引用节点（`aria-labelledby` / `aria-owns` 的目标是敏感控件、位于敏感控件内部、或其组合树子树含敏感控件或其他受污染引用节点；迭代到不再变化，因此覆盖多跳与成环引用）。敏感控件与受污染引用节点的组合树祖先记为受污染祖先；已分配节点的组合树父节点是 `<slot>` 本身，所以引用 `<slot>` 的节点也会受污染。ShadowRoot 与 `<slot>` 按节点特征识别，不用 `instanceof`，以覆盖同源 iframe 的跨 realm 节点。
   - 名称计算只在来源未受污染时调用 `computeAccessibleName`（页面不含敏感控件时直接调用，输出与未加入脱敏逻辑时一致）。元素自身是敏感的 `input[type=button|submit|reset]`、位于敏感控件内部、是受污染引用节点、子树含除自身外的敏感控件或受污染引用节点、或关联 `<label>` 含除自身外的敏感内容时，视为受污染。受污染时只保留安全来源：不受污染的 `aria-labelledby` 目标、`aria-label`（`getRole` 属于依赖库禁止命名角色时不用）、不受污染的关联 `<label>`；含敏感内容的 `<label>` 改用跳过敏感控件的文本收集，不单独以 `<label>` 为根调用依赖库（否则依赖库会重新读取被包裹的目标控件）。`aria-owns` 引入的内容在受污染时整体省略。
   - `collectDescendantText`、`buildVNode` 兜底收集、`Static-Lift`（`getStaticDisplayText` / `collectDirectTextNodes`）均跳过敏感控件。
   - 敏感 `<select>` 不展开 `<option>` 子节点。选项由 `collectSelectOptions` 收集，文字经 `maskSensitiveText` 打码，不记录选中态；`handlers/select.ts` 的错误信息同样打码。构树根本身是敏感控件或位于敏感控件内部时不输出选项。
   - `collectTitleLabel` 跳过位于敏感控件内部的后代 `title`。
   - `extractTooltipText` 对 `aria-describedby` 与 `.tp-helptip-label` 改用 `collectTextExcludingSensitive`，在保留隐藏描述文本支持的同时过滤敏感控件子树；采集根位于敏感控件内部时返回空串。
   - `getComposedChildren` 按 `assignedElements` 方法识别 `<slot>`，不用 `instanceof HTMLSlotElement`，使同源 iframe 内 shadow host 的分配内容（含敏感控件，输出为 `[已脱敏]`）也进入无障碍树。
3. **独立工具字段与跨快照 Diff（`utils/dom.ts`、`page-agent-tool.ts`）**：
   - `detectPageDialog`、`detectValidationErrors`、`getVisibleTooltipElements` 改用 `collectTextExcludingSensitive`。
   - `registerPageAgentTool` 记录上一份 Diff 基线对应的敏感控件集合（`Set<Element>`，从 DOM 扫描，含无 `#N` 与隐藏控件；随 `stateCache.update` 一起提交，`searchTree` 不推进，`endTurn` / `resetSession` 清空）。本次扫描出现基线集合之外的敏感控件时，向 `stateCache.update` 传入 `forceFullOnRemoval: true`：Diff 含删除行则输出 `full`（`fullReason: 'forced'`）；只有新增行时不因此回退，仍按体积熔断判断，熔断命中时输出 `full`（`fullReason: 'diff_too_large'`），否则输出 Diff。`stateCache.update` 先判断体积熔断，再判断 `forceFullOnRemoval`。原有控件转敏感与框架替换出新敏感控件都表现为「集合中出现新元素」，因此用同一条件处理。

## 涉及模块 / 文件

| 路径                                                | 职责                                                                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/next-sdk/page-tools/a11y/sensitive.ts`    | `REDACTED_VALUE`、`isSensitiveField`、`collectSensitiveFields`、`buildSensitiveTreeContext`、`isNameSourceTainted`、`collectTextExcludingSensitive` 等 |
| `packages/next-sdk/page-tools/a11y/visibility.ts`   | 抽离 `isNonContentElement` / `isHidden`，供 `utils` 与 `sensitive` 共用并避免循环依赖                                                                  |
| `packages/next-sdk/page-tools/a11y/build.ts`        | 构建树时预扫描 `buildSensitiveTreeContext` 并透传给 `buildVNode` / `serializeVNode`；敏感构树根不展开                                                  |
| `packages/next-sdk/page-tools/a11y/config.ts`       | `computeStates` 主值占位、跳过敏感 `valuenow/valuetext` 与 `exposedAttributes`、编辑宿主安全取文本                                                     |
| `packages/next-sdk/page-tools/a11y/vnode.ts`        | `computeSafeAccessibleName` 拦截 Step 2E、跳过兜底收集 / Static-Lift、敏感 `<select>` 选项打码、不标选中项                                             |
| `packages/next-sdk/page-tools/a11y/utils.ts`        | `collectDescendantText` 跳过敏感节点；`collectTitleLabel` 跳过敏感控件内部 `title`；`extractTooltipText` 使用 `collectTextExcludingSensitive`          |
| `packages/next-sdk/page-tools/utils/dom.ts`         | `detectPageDialog` / `detectValidationErrors` / `getVisibleTooltipElements` 过滤敏感子树                                                               |
| `packages/next-sdk/page-tools/page-agent-tool.ts`   | 记录基线敏感控件集合，出现新敏感控件时传入 `forceFullOnRemoval`                                                                                        |
| `packages/next-sdk/page-tools/page-state-cache.ts`  | `forceFullOnRemoval`：Diff 含删除行时回退 `full`（`fullReason: 'forced'`）                                                                             |
| `packages/next-sdk/page-tools/page-agent-prompt.md` | 在工具契约的 `<browser_state>` 与 `<browser_rules>` 中说明 `value="[已脱敏]"` 语义与重复填写无 Diff 注意事项；`promptMode: 'toolOnly'` 时同样包含      |
| `docs/webmcp-sdk/page-agent-tool.md`                | 用户文档（含已有值再填不产生 Diff 的说明与覆盖边界）                                                                                                   |
| `packages/next-sdk/skills/page-agent/SKILL.md`      | 编码 Agent Skill                                                                                                                                       |

## 核心数据结构 / 类型定义

无新公开类型，也不在 `a11y-tree.ts` 暴露内部函数。核心匹配逻辑：

```typescript
export const REDACTED_VALUE = '[已脱敏]'

const ASCII_WHITESPACE_RE = /[\t\n\f\r ]+/

const SENSITIVE_AUTOCOMPLETE_TOKENS = new Set([
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'cc-csc',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year'
])

export function isSensitiveField(el: Element): boolean {
  const tag = el.tagName.toLowerCase()
  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return false
  if (tag === 'input') {
    const inputType = ((el as HTMLInputElement).type || el.getAttribute('type') || '').toLowerCase()
    if (inputType === 'password') return true
  }
  const autocomplete = el.getAttribute('autocomplete')
  if (!autocomplete) return false
  return autocomplete
    .toLowerCase()
    .split(ASCII_WHITESPACE_RE)
    .some((token) => SENSITIVE_AUTOCOMPLETE_TOKENS.has(token))
}
```

按 WHATWG HTML 规范使用 ASCII 空白分隔并做 ASCII 大小写不敏感的完整 token 匹配：`section-cc-number name` 拆分为 `['section-cc-number', 'name']` 不误命中；`section-pay shipping CC-NUMBER` 拆分为 `['section-pay', 'shipping', 'cc-number']` 正常命中。

## 依赖变更

无。

## API / 行为变更

| 符号或行为                                        | 变更类型 | 说明                                                                              |
| ------------------------------------------------- | -------- | --------------------------------------------------------------------------------- |
| `resolveA11yStates` / `buildA11yTree` 输出 token  | 修改     | 敏感控件输出 `value="[已脱敏]"`；跳过敏感 `valuenow` / `valuetext` 与相应暴露属性 |
| `buildA11yTree` 名称与 `<option>` 输出            | 修改     | 阻断 Step 2E / fallback / Static-Lift；`<select>` 选项打码、不标选中项            |
| `browserState` / `searchTree` 结构化文本字段      | 修改     | `dialogs` / `validationErrors` / `tooltips` 过滤敏感表单控件子树                  |
| `page-agent-tool` 跨快照敏感态切换                | 修改     | 出现基线外的敏感控件且 Diff 含删除行时回退 `full`                                 |
| `buildA11yTree` / `searchA11yTree` 以敏感控件为根 | 修改     | 不输出敏感控件内部选项                                                            |
| 公开包入口与 `a11y-tree.ts`                       | 无       | 不导出 `isSensitiveField` 等内部辅助函数                                          |

## 风险与兼容

- **已有值再次 `fill` 无 Diff**：空字段填值会从未输出 `value` 变为 `value="[已脱敏]"`，Diff 有一行变化；但若字段已被浏览器自动填充或此前已填过，在其他可观察状态不变时，再次 `fill` 前后均为 `value="[已脱敏]"`，Diff 为 `# (no changes)`，无法仅凭 Diff 判断是否写入成功或核对具体内容。
- **敏感 `<select>` 的选项打码列出**：有效期的月份、年份这类选项列表本身不含用户信息，列出后 Agent 能知道选项数量和格式，按用户提供的值选择。已保存的卡号尾号、候选验证码这类选项含数字，含数字的词打码后只保留位数与分隔符。不输出 `[selected]`，超过 30 个时也不额外列出选中项，防止通过选中标记或额外列出的选项得知当前选择。只含字母、不含数字的敏感取值不会被打码。
- **受污染名称来源的保守退化**：`aria-labelledby` / `aria-owns` 引用链、关联 `<label>` 或子树触及敏感控件时，不调用 `dom-accessibility-api`，只拼接可确定安全的来源；无安全来源时省略名称并保留 `#N`。受污染时 `aria-owns` 引入的安全文本也会省略。页面不含敏感控件时不进入该分支。
- **新敏感控件出现时的额外 `full`**：原有控件转敏感或被替换为新敏感控件、且 Diff 含删除行时多输出一次 `full`；只新增敏感控件（如打开登录弹层）且无删除行时不受影响。
- **范围边界**：普通页面文本、URL、标题、站点复制到无关属性的内容、未声明 `type=password` 或标准 `autocomplete` 的普通输入框（含密码显隐切换成无 `autocomplete` 的 `type="text"`）、`executeJavascript` 返回值、以及开发期 `dom-inspect` 不在自动脱敏范围内。字段转敏感前已发出的明文无法撤回，`full` 回退只保证之后的响应不再重复。

## 备选方案（未采用）

- **在 `exposedAttributes` 中对敏感 `value` 输出占位 `[已脱敏]`**：当实时 `.value === ''` 但 HTML `value="secret"` 属性仍残留时，会输出看似已填写的虚假占位；直接跳过敏感字段的 `value` / `aria-valuenow` / `aria-valuetext` 暴露属性语义更一致。
- **临时改写在线 DOM `.value` 或 monkey-patch 原生 getter 以屏蔽 Step 2E**：改写 DOM 会触发页面事件或干扰前端框架状态，且异常下难以保证恢复。
- **复用 `collectDescendantText` 过滤 `aria-describedby` / `dialogs`**：`collectDescendantText` 会跳过 `display:none` 节点和交互子元素，会破坏隐藏 `aria-describedby` 描述与弹窗按钮文本采集。
- **省略 `value` token**：Agent 无法从空到非空的 Diff 确认首次写入已完成。
- **按标签文本（「密码」「卡号」）判定**：依赖语言和文案，误判与漏判都难以控制。
- **跨快照只对「曾以明文输出值的元素」回退 `full`**：需要追踪最终 YAML 中每段明文的来源控件，而依赖库的名称计算只返回字符串，无法给出来源；且框架替换 DOM 时旧元素从未变成敏感控件，按元素追踪会漏掉。
- **任何 Diff 含删除行都回退 `full`**：会让普通页面更新失去增量输出，token 用量明显上升。
