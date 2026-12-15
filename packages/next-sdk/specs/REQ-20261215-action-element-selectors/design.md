# REQ-20261215-action-element-selectors — design

## 方案概述

1. `page-tools/utils/selector.ts` 提供 `buildActionElement(el: Element): ActionElementSelectors | undefined`：
   - **mainSelector**：`@medv/finder` 的 `finder()`，自定义 `attr` 白名单（`id` 由 `idName` 处理；属性允许 `data-*`、`aria-*` 及 `role`、`name`、`rel`、`href`、`type`、`for`、`placeholder`，且须通过 finder 默认 `attr` 的 word-like 启发式，其余拒绝，避免输出 `value` 等敏感值），`seedMinLength: 1` 保证最优最短；finder 默认惩罚 nth 类候选，天然偏好 ID/class/属性。`root` 为元素所属文档的 `body`（iframe 内元素在其自身文档内生成）；finder 依赖全局 `CSS.escape`，缺失环境（jsdom 单测等）由 `ensureCssEscape` 补最小实现。
   - **secondSelector**：自研结构路径 `buildStructuralSelector(el)`：从元素向上走到 `body`（含）为止，每级 `tagName.toLowerCase()`；同标签兄弟不唯一时加 `:nth-of-type(k)`（同级同标签内唯一）；兄弟中混排其他标签（整体子序号与同标签序号不一致）时再叠加 `:nth-child(m)` 强化结构定位。级间用 `>` 连接，前缀 `body`。shadow DOM 内元素见下方降级。
   - **shadow DOM**：目标元素位于 shadow tree（`getRootNode()` 为 ShadowRoot）时，document 级选择器无法命中它：`mainSelector` 改为对 shadow host（ref 解析出的宿主元素，向上取最近连接文档的 host）生成 finder 选择器，`secondSelector` 返回 `''`。iframe 内元素正常在其 `ownerDocument` 中生成（document 级选择器在该 iframe 文档内有效）。
   - 全程 try/catch + finder `timeoutMs: 1000`；失败返回 `undefined`。
2. **统一合并点**：`page-agent-tool.ts` 的 `executePageAgentTool`。`createInvocationContext` 内以局部变量记录本次调用解析出的目标元素：`resolveRefOrError` 成功时记为 ref 元素，经 `ActionContext.getActionElement()` 读取；handler 返回后（含指针/输入类异常兜底的 `actionError` 返回），统一交给 `withActionElement(ret, ctx.getActionElement())`：未解析过 ref（scroll 不带 index、参数缺失早退、REF_NOT_PRESENTED / SESSION_RESET）时原样返回；否则对 `content[0].text` 尝试 `JSON.parse`，为 JSON 对象时用 `withStateFields` 平铺合并 `actionElement`，非 JSON 文本（如 errContent 纯文本）跳过，不破坏原返回。不依赖 index 的动作不会解析 ref，天然不附带该字段。
   - 目标元素选取：click/hover 的 shadow host 二次解析、fill/select 的容器内控件解析发生在 handler 内部；统一出口用 ref 元素生成会指向宿主。为让 `actionElement` 指向**实际被操作元素**，各 handler 在解析出 `targetEl` 后调用 `ctx.setActionElement(targetEl)` 覆盖；未覆盖时用 ref 元素（scroll、错误早退路径）。
3. `context.ts`：新增导出类型 `ActionElementSelectors { mainSelector: string; secondSelector: string }`（经 `index.ts` 对外导出）；`BrowserStateSnapshot` 增加可选字段 `actionElement?: ActionElementSelectors`；`ActionContext` 增加 `setActionElement(el: Element): void` 与 `getActionElement(): Element | undefined`（`resolveRefOrError` 成功时默认记为 ref 元素）。
4. `page-agent-prompt.md` 的 `<browser_state>` 字段列表补 `actionElement` 说明；`schema.ts` 的 action describe 不改动语义（返回字段不属于入参）。

## 涉及模块 / 文件

- 新增 `packages/next-sdk/page-tools/utils/selector.ts`
- 修改 `packages/next-sdk/page-tools/context.ts`
- 修改 `packages/next-sdk/page-tools/page-agent-tool.ts`
- 修改 `packages/next-sdk/page-tools/handlers/{click,fill,select,hover}.ts`（setActionElement 覆盖）
- 修改 `packages/next-sdk/page-tools/page-agent-prompt.md`
- 修改 `pnpm-workspace.yaml`（catalog）、`packages/next-sdk/package.json`（dependencies）
- 新增 `packages/next-sdk/test/page-tools/action-element-selectors.test.ts`
- 文档：`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`

## 核心数据结构 / 类型定义

```typescript
export interface ActionElementSelectors {
  /** 最优最短主选择器：优先 ID / class / 自定义属性 */
  mainSelector: string
  /** 候补结构选择器：body 起的 > + :nth-of-type / :nth-child 完整路径；shadow DOM 内为 '' */
  secondSelector: string
}

// ActionContext 新增
setActionElement: (el: Element) => void
getActionElement: () => Element | undefined
```

返回值 JSON 平铺新增字段（与 `scrollResult` / `waitResult` 同层）：

```json
{ "kind": "diff", "...": "...", "actionElement": { "mainSelector": "#submit", "secondSelector": "body > form:nth-of-type(1) > button:nth-of-type(2)" } }
```

## 依赖变更

- 新增 `@medv/finder@^4.0.2`（pnpm catalog + next-sdk dependencies）。零依赖、MIT。

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
|---|---|---|
| `ActionElementSelectors` | 新增 | 导出类型（经 context.ts，随 index.ts 既有导出面暴露则同步） |
| `ActionContext.setActionElement` / `getActionElement` | 新增 | 内部上下文字段，供 handler 覆盖实际目标元素 |
| click/fill/select/hover/scroll(带 index) 返回值 | 修改 | JSON 平铺新增 `actionElement`（成功与含状态 JSON 的错误返回） |
| scroll(不带 index) / browserState / searchTree / executeJavascript / clipboard | 不变 | 不返回 `actionElement` |

## 数据流 / 时序

```mermaid
flowchart LR
  A[executePageAgentTool] --> B[resolveRefOrError 记录 ref 元素]
  B --> C[handler 解析 targetEl → setActionElement]
  C --> D[handler 返回状态 JSON]
  D --> E[统一出口 buildActionElement + withStateFields 合并 actionElement]
```

## 风险与兼容

- 生成选择器有额外 DOM 遍历成本：finder 有 `timeoutMs` 与 `threshold` 保护，结构路径深度有限（到 body），单次动作一次，可接受。
- 旧宿主按已知字段反序列化，多余字段被忽略，向后兼容。
- 动作导致页面跳转/DOM 重建后元素脱离文档：生成前检查 `isConnected`，脱离时省略 `actionElement`（不阻塞返回）。
- 敏感信息：attr 白名单排除 `value`；不读取控件值。

## 备选方案

- 在各 handler 内分别合并 `actionElement`：重复代码多、错误路径易漏，弃用。
- 候补选择器也用 finder（调低 seedMinLength、禁用 id/class）：finder 不支持强制结构模式，自研 nth 路径更可控，弃用。