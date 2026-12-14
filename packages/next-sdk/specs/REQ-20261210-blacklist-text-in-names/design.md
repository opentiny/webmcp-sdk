# Design：黑名单元素的文字不进入其他节点的名称

## 方案概述

`buildA11yTree` 已把黑名单解析为元素集合 `blacklistSet`。本方案把这个集合作为可选参数 `excluded` 传到所有名称计算与文字收集入口，各入口跳过集合中的元素及其子树。

### 依赖库的名称计算

`computeAccessibleName(el, options)` 的步骤 2A 对未被引用、`display: none` 或 `visibility: hidden` 的节点返回空串，不再遍历其子树；样式通过 `options.getComputedStyle` 读取。`vnode.ts` 新增内部函数 `computeName(el, excluded)`：

- `excluded` 为空时直接调用 `computeAccessibleName(el)`，与改动前相同。
- 非空时传入自定义 `getComputedStyle`：`isExcludedFromName(node, el, excluded)` 为真的节点返回只实现 `getPropertyValue` 的对象，`display` 读到 `none`，其余属性读到空串；其他节点调用其所属窗口的 `getComputedStyle(node, pseudoElement)`。
- 依赖库访问节点时不一定经过它的父节点。下列访问会跳过中间祖先，节点的黑名单祖先不会经过样式判断：
  - 关联 `<label>`（步骤 2D）。
  - `aria-owns` 目标（步骤 2F 把被引用元素接在子节点之后）。
  - 下拉框的选中项（步骤 2E）：原生 `<select>` 取 `selectedOptions`，ARIA `combobox` / `listbox` 在自身及 `aria-owns` 引用的元素内查询 `[aria-selected="true"]`。
  - shadow 宿主的子节点：依赖库取 `childNodes`，不进入 shadow root，分配到 slot 的子元素不经过 slot 与 shadow 内的祖先。
- `getComputedStyle` 回调只收到节点，拿不到依赖库到达它的路径。`isExcludedFromName(node, el, excluded, getTargets)` 只按节点在组合树中的位置判断，祖先按 `getComposedParent` 查找，已分配到 slot 的节点先经过 `<slot>`：
  - 根节点 `el` 自身不排除，由调用方决定是否以它为名称来源。
  - 节点在 `excluded` 中时排除。
  - 关联 `<label>`、`aria-owns` 目标：自身或任一组合树祖先在 `excluded` 中时排除。
  - 其他节点：从组合树父节点向上到 `el` 为止，遇到 `excluded` 中的祖先时排除；途中（含该祖先）有 `aria-labelledby` 引用目标时不排除。依赖库沿父子关系遍历时不会进入排除节点，这条规则只对跳过中间祖先访问到的节点（slot 分配的子元素、步骤 2E 的选中项）改变结果。
- `aria-labelledby` 的引用目标（步骤 2B）由依赖库以 `isReferenced` 进入，步骤 2A 忽略其隐藏判断，所以引用目标自身或祖先命中黑名单时仍计入。上一条把引用目标作为向上查找的边界，引用目标的子孙在边界以下没有黑名单祖先时照常计入。
- 回调不知道依赖库这次是否经过某个引用，所以引用边界取页面上全部 `aria-labelledby` 目标。无关引用只会让查找提前停止、放行更多文字。关联 `<label>` 与 `aria-owns` 目标不使用引用边界：放行它们会让黑名单文字成为名称，抢占优先级更低的 `title` 等合法名称。
- `getTargets` 由 `computeName` 每次调用时创建，按节点的 `getRootNode()`（Document 或 ShadowRoot）懒构建引用目标：一次查询 `[aria-labelledby], [aria-owns]`，分别记录两类目标。只有节点有黑名单祖先、需要判断引用目标时才构建；调用结束即丢弃，不在两次构树之间复用。IDREF 按依赖库的方式解析（只按单个空格拆分、不去掉首尾空白），不用 `resolveIdRefs`：后者会去掉 id 中的 U+00A0，漏掉依赖库实际进入的引用目标，误删其子孙文字。
- 同时传入 `computedStyleSupportsPseudoElements: false`。依赖库在调用方传入 `getComputedStyle` 时，把该选项默认为 `true` 并开始读取 `::before` / `::after` 的 `content`；显式关闭后，未命中黑名单的元素名称与不传样式函数时一致。

原先直接调用 `computeAccessibleName` 的 `computeSafeAccessibleName`、`getOwnDeclaredName`、`getTaintedDeclaredName`、`getSafeAssociatedLabelName` 都改用 `computeName`。

`getTaintedDeclaredName` 以每个安全的 `aria-labelledby` 目标为根计算名称。根节点不排除，引用目标自身命中黑名单时与普通分支一样计入其文字。`getSafeAssociatedLabelName` 先用 `isInExcludedSubtree` 去掉自身或组合树祖先在 `excluded` 中的 label，再计算剩余 label 的名称。

### 项目自己的文字收集

- `collectDescendantText(el, config?, { excluded? })`：#597 已支持 `options.excluded`，遍历时跳过其中元素的整棵子树。本方案在各调用点传入 `{ excluded }`，并让根节点 `el` 自身不按 `excluded` 检查，与根节点不做隐藏检查一致。调用方传入的根节点只有三类：VNode 元素（构树时已排除黑名单）、`aria-labelledby` 引用目标（按例外计入）、关联 label（调用前已过滤）。不按 composed tree 遍历时，遍历沿 light DOM 进入已分配到 slot 的子元素，不经过 shadow 内部；子元素的 `assignedSlot` 到其 light DOM 父元素（宿主）之间有元素在 `excluded` 中时，跳过该子元素。根节点 `el` 自身不做这项检查。
- `isInExcludedSubtree(node, excluded?)`：节点自身或组合树祖先（含分配到的 `<slot>`）是否在 `excluded` 中。
- `collectTitleLabel(el, excluded?)`：查找子孙 `[title]` 时，跳过自身或某个组合树祖先（经 `getComposedParent`，到 `el` 为止）在 `excluded` 中的节点。
- `collectVisiblePlainText(el, excluded?)` 透传给 `collectDescendantText`。

### 参数传递

```text
buildA11yTree
  ├─ buildVNode(..., blacklistSet, ...)
  │    getOwnDeclaredName / computeSafeAccessibleName / collectDescendantText
  │    collectTitleLabel / collectVisiblePlainText            ← 传 blacklistSet
  └─ serializeVNode(vnode, 0, shapeOpts, emittedRefs, sensitiveCtx, blacklistSet)
       resolveDeclaredName / isEmptyLandmarkShell / getStaticDisplayText
       canOmitStaticChild / collectVisiblePlainText           ← 传 excluded
```

`serializeVNode` 新增可选的第 6 个参数 `excluded`，递归调用时透传。

## 涉及模块 / 文件

| 路径                                           | 职责                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| `packages/next-sdk/page-tools/a11y/vnode.ts`   | `computeName`、`isExcludedFromName`、`createIdRefTargetsLookup`；名称计算与序列化各入口传递 `excluded` |
| `packages/next-sdk/page-tools/a11y/utils.ts`   | `collectTitleLabel` 接受可选的排除元素集合并按组合树祖先判断；`isInExcludedSubtree`；`collectDescendantText` 根节点不按 `excluded` 检查，跳过分配到黑名单内 slot 的子元素 |
| `packages/next-sdk/page-tools/a11y/sensitive.ts` | 导出 `getComposedParent`                                          |
| `packages/next-sdk/page-tools/a11y/build.ts`   | 把 `blacklistSet` 传给 `serializeVNode`                             |
| `docs/webmcp-sdk/page-agent-tool.md`           | `blacklist` 字段说明                                                |
| `packages/next-sdk/skills/page-agent/SKILL.md` | 编码 Agent Skill                                                    |
| `packages/next-sdk/specs/README.md`            | Spec 索引                                                           |

## 依赖变更

无。

## API / 行为变更

| 符号或行为                                     | 变更类型 | 说明                                                          |
| ---------------------------------------------- | -------- | ------------------------------------------------------------- |
| `browserState` / `buildA11yTree` 快照          | 修改     | 配置黑名单时，黑名单元素的文字与 `title` 不进入其他节点的名称 |
| `serializeVNode`（模块内导出，未从包入口导出） | 修改     | 新增可选参数 `excluded`                                       |

## 风险与兼容

- 黑名单非空时，被排除元素在依赖库中按 `display: none` 处理，相邻文字之间的分隔符按块级元素计算；被排除元素本身贡献空串，对名称文字无影响。
- 高亮容器总被加入黑名单。页面存在高亮容器时，名称计算走传入样式函数的分支；伪元素读取已显式关闭，结果与改动前一致。
- `aria-labelledby` 直接引用黑名单元素时仍计入其文字；依赖库直接读取文字的来源（SVG `<title>`、slot 分配的文本节点、非原生 textbox 的 `textContent`）不经过样式判断（见 `requirements.md` Out of Scope）。
- 黑名单非空时，名称计算访问的每个元素都要沿组合树向上查找到根节点 `el` 或第一个黑名单祖先，开销与元素深度成正比。引用目标的扫描只在找到黑名单祖先后进行，每次名称计算对每个作用域最多一次。`aria-labelledby` 直接引用一个含大量带 `id` 子孙的黑名单容器时，不再随子孙数与页面 `aria-owns` 数的乘积增长。
- jsdom 不计算伪元素的 `content`，`computedStyleSupportsPseudoElements: false` 的作用无法在单元测试中区分；该选项的默认值依据依赖库源码确认。
