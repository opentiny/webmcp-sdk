# Design：browserState 不输出敏感输入框的值

## 方案概述

将敏感字段判定与脱敏文本采集收敛在内部模块 `packages/next-sdk/page-tools/a11y/sensitive.ts`（不经 `a11y-tree.ts` 与 `index.ts` 导出），并在所有会把表单控件值带入 LLM 上下文的通道统一拦截：

1. **状态与属性 token（`a11y/config.ts`）**：`computeStates` 对敏感控件主值输出 `value="[已脱敏]"`（含 `<select multiple>` 非空选中项检测），省略敏感控件的 `aria-valuenow` / `aria-valuetext`，并在 `exposedAttributes` 中跳过敏感控件的 `value` / `aria-valuenow` / `aria-valuetext`（不区分大小写）；普通 `contenteditable` 编辑宿主采集可见文本时跳过内嵌敏感控件子树。
2. **无障碍名称、兜底文本、Static-Lift 与 `<option>`（`a11y/vnode.ts`、`a11y/utils.ts`）**：
   - `computeSafeAccessibleName` 在调用 `computeAccessibleName` 前检查 `aria-labelledby` 引用目标、关联 `<label>` 及元素后代是否含敏感控件，规避 W3C AccName Step 2E 直接读取 `.value` / 选中项；安全来源（如 `aria-label`、干净的 `aria-labelledby` 目标与 `<label>`、容器自身的非敏感文本）照常保留，受污染来源保守省略以保全 `#ref` 而不漏值。
   - `collectDescendantText`、`buildVNode` 兜底收集、`Static-Lift`（`getStaticDisplayText` / `collectDirectTextNodes`）均跳过敏感控件。
   - 敏感 `<select>` 不展开 `<option>` 子节点（与 `<label for>` 场景折叠行为保持一致）。
   - `extractTooltipText` 对 `aria-describedby` 与 `.tp-helptip-label` 改用 `collectTextExcludingSensitive`，在保留隐藏描述文本支持的同时过滤敏感控件子树。
3. **独立工具字段与跨快照 Diff（`utils/dom.ts`、`page-agent-tool.ts`）**：
   - `detectPageDialog`、`detectValidationErrors`、`getVisibleTooltipElements` 改用 `collectTextExcludingSensitive`。
   - `registerPageAgentTool` 在会话内记录上一版快照中已以明文输出值的元素（`WeakSet<Element>`）；若同一元素在下一次快照变为敏感控件，向 `stateCache.update` 传入 `forceFull: true`，使当轮输出 `full` 而不在 Diff `-` 行重放旧明文。

## 涉及模块 / 文件

| 路径                                                | 职责                                                                                                |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `packages/next-sdk/page-tools/a11y/sensitive.ts`    | `REDACTED_VALUE`、`isSensitiveField`、`hasNonEmptyControlValue`、`collectTextExcludingSensitive` 等 |
| `packages/next-sdk/page-tools/a11y/visibility.ts`   | 抽离 `isNonContentElement` / `isHidden`，供 `utils` 与 `sensitive` 共用并避免循环依赖               |
| `packages/next-sdk/page-tools/a11y/build.ts`        | 构建树时预扫描 `buildSensitiveTreeContext` 并透传给 `buildVNode` / `serializeVNode`                 |
| `packages/next-sdk/page-tools/a11y/config.ts`       | `computeStates` 主值占位、跳过敏感 `valuenow/valuetext` 与 `exposedAttributes`、编辑宿主安全取文本  |
| `packages/next-sdk/page-tools/a11y/vnode.ts`        | `computeSafeAccessibleName` 拦截 Step 2E、跳过兜底收集 / Static-Lift、敏感 `<select>` 不展开子节点  |
| `packages/next-sdk/page-tools/a11y/utils.ts`        | `collectDescendantText` 跳过敏感节点；`extractTooltipText` 使用 `collectTextExcludingSensitive`     |
| `packages/next-sdk/page-tools/utils/dom.ts`         | `detectPageDialog` / `detectValidationErrors` / `getVisibleTooltipElements` 过滤敏感子树            |
| `packages/next-sdk/page-tools/page-agent-tool.ts`   | `exposedPlainValueElements` 检测敏感态切换并触发 `forceFull`                                        |
| `packages/next-sdk/page-tools/page-agent-prompt.md` | 说明 `value="[已脱敏]"` 语义与重复填写无 Diff 注意事项                                              |
| `docs/webmcp-sdk/page-agent-tool.md`                | 用户文档（含已有值再填不产生 Diff 的说明与覆盖边界）                                                |
| `packages/next-sdk/skills/page-agent/SKILL.md`      | 编码 Agent Skill                                                                                    |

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

| 符号或行为                                       | 变更类型 | 说明                                                                              |
| ------------------------------------------------ | -------- | --------------------------------------------------------------------------------- |
| `resolveA11yStates` / `buildA11yTree` 输出 token | 修改     | 敏感控件输出 `value="[已脱敏]"`；跳过敏感 `valuenow` / `valuetext` 与相应暴露属性 |
| `buildA11yTree` 名称与 `<option>` 输出           | 修改     | 阻断 Step 2E / fallback / Static-Lift / `<select>` 选项泄漏                       |
| `browserState` / `searchTree` 结构化文本字段     | 修改     | `dialogs` / `validationErrors` / `tooltips` 过滤敏感表单控件子树                  |
| `page-agent-tool` 跨快照敏感态切换               | 修改     | 曾以明文输出的 ref 变为敏感控件时回退 `full`                                      |
| 公开包入口与 `a11y-tree.ts`                      | 无       | 不导出 `isSensitiveField` 等内部辅助函数                                          |

## 风险与兼容

- **已有值再次 `fill` 无 Diff**：空字段填值会从未输出 `value` 变为 `value="[已脱敏]"`，Diff 有一行变化；但若字段已被浏览器自动填充或此前已填过，在其他可观察状态不变时，再次 `fill` 前后均为 `value="[已脱敏]"`，Diff 为 `# (no changes)`，无法仅凭 Diff 判断是否写入成功或核对具体内容。
- **敏感 `<select>` 不展开 `<option>`**：当 `<select autocomplete="cc-exp-month">` 声明 `aria-label` 或 `preserveRoles` 时，不再输出其 `<option>` 子节点，防止通过选中值或排除法泄漏当前选择；调用 `select` 动作仍可直接对 `<select>` 的 `#N` 传入目标文本。
- **受污染 `aria-labelledby` 的保守退化**：当 `aria-labelledby` 指向包含敏感控件的容器且无其它安全命名来源时，宁可省略该名称并保留 `#N`，也不冒险调用 `dom-accessibility-api` 导致 `.value` 泄漏。
- **范围边界**：普通页面文本、URL、标题、站点复制到无关属性的内容、未声明 `type=password` 或标准 `autocomplete` 的普通输入框（含密码显隐切换成无 `autocomplete` 的 `type="text"`）、`executeJavascript` 返回值、以及开发期 `dom-inspect` 不在自动脱敏范围内；静态无 `ref` 节点若在前一快照曾以普通文本存在、下一轮才获得敏感 `autocomplete`，旧快照本身已发出该值且无 `ref` 追踪。

## 备选方案（未采用）

- **在 `exposedAttributes` 中对敏感 `value` 输出占位 `[已脱敏]`**：当实时 `.value === ''` 但 HTML `value="secret"` 属性仍残留时，会输出看似已填写的虚假占位；直接跳过敏感字段的 `value` / `aria-valuenow` / `aria-valuetext` 暴露属性语义更一致。
- **临时改写在线 DOM `.value` 或 monkey-patch 原生 getter 以屏蔽 Step 2E**：改写 DOM 会触发页面事件或干扰前端框架状态，且异常下难以保证恢复。
- **复用 `collectDescendantText` 过滤 `aria-describedby` / `dialogs`**：`collectDescendantText` 会跳过 `display:none` 节点和交互子元素，会破坏隐藏 `aria-describedby` 描述与弹窗按钮文本采集。
- **省略 `value` token**：Agent 无法从空到非空的 Diff 确认首次写入已完成。
- **按标签文本（「密码」「卡号」）判定**：依赖语言和文案，误判与漏判都难以控制。
