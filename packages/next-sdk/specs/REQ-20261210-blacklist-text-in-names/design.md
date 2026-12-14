# Design：黑名单元素的文字不进入其他节点的名称

## 方案概述

`buildA11yTree` 已把黑名单解析为元素集合 `blacklistSet`。本方案把这个集合作为可选参数 `excluded` 传到所有名称计算与文字收集入口，各入口跳过集合中的元素及其子树。

### 依赖库的名称计算

`computeAccessibleName(el, options)` 的步骤 2A 对未被引用、`display: none` 或 `visibility: hidden` 的节点返回空串，不再遍历其子树；样式通过 `options.getComputedStyle` 读取。`vnode.ts` 新增内部函数 `computeName(el, excluded)`：

- `excluded` 为空时直接调用 `computeAccessibleName(el)`，与改动前相同。
- 非空时传入自定义 `getComputedStyle`：`isExcludedFromName(node, el, excluded)` 为真的节点返回只实现 `getPropertyValue` 的对象，`display` 读到 `none`，其余属性读到空串；其他节点调用其所属窗口的 `getComputedStyle(node, pseudoElement)`。
- `isExcludedFromName` 的规则：
  - 根节点 `el` 自身不排除，由调用方决定是否以它为名称来源。
  - 节点在 `excluded` 中时排除。依赖库自上而下遍历，排除节点的子孙不会再经父子关系被访问，所以一般节点只检查自身。
  - 依赖库会经关联 `<label>`（步骤 2D）和 `aria-owns`（步骤 2F 把被引用元素接在子节点之后）跳到不在当前遍历路径上的元素，这两类元素自身或组合树祖先在 `excluded` 中时排除。祖先按 `getComposedParent` 查找，已分配到 slot 的节点先经过 `<slot>`。
  - `aria-labelledby` 的引用目标（步骤 2B）由依赖库以 `isReferenced` 进入，步骤 2A 忽略其隐藏判断，所以引用目标自身或祖先命中黑名单时仍计入；它的子孙按上面的规则判断。
- 同时传入 `computedStyleSupportsPseudoElements: false`。依赖库在调用方传入 `getComputedStyle` 时，把该选项默认为 `true` 并开始读取 `::before` / `::after` 的 `content`；显式关闭后，未命中黑名单的元素名称与不传样式函数时一致。

原先直接调用 `computeAccessibleName` 的 `computeSafeAccessibleName`、`getOwnDeclaredName`、`getTaintedDeclaredName`、`getSafeAssociatedLabelName` 都改用 `computeName`。

`getTaintedDeclaredName` 以每个安全的 `aria-labelledby` 目标为根计算名称。根节点不排除，引用目标自身命中黑名单时与普通分支一样计入其文字。`getSafeAssociatedLabelName` 先用 `isInExcludedSubtree` 去掉自身或组合树祖先在 `excluded` 中的 label，再计算剩余 label 的名称。

### 项目自己的文字收集

- `collectDescendantText(el, config?, { excluded? })`：#597 已支持 `options.excluded`，遍历时跳过其中元素的整棵子树。本方案在各调用点传入 `{ excluded }`，并让根节点 `el` 自身不按 `excluded` 检查，与根节点不做隐藏检查一致。调用方传入的根节点只有三类：VNode 元素（构树时已排除黑名单）、`aria-labelledby` 引用目标（按例外计入）、关联 label（调用前已过滤）。
- `isInExcludedSubtree(node, excluded?)`：节点自身或组合树祖先（含分配到的 `<slot>`）是否在 `excluded` 中。
- `collectTitleLabel(el, excluded?)`：查找子孙 `[title]` 时，跳过自身或某个祖先（到 `el` 为止）在 `excluded` 中的节点。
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
| `packages/next-sdk/page-tools/a11y/vnode.ts`   | `computeName`、`isExcludedFromName`；名称计算与序列化各入口传递 `excluded` |
| `packages/next-sdk/page-tools/a11y/utils.ts`   | `collectTitleLabel` 接受可选的排除元素集合；`isInExcludedSubtree`；`collectDescendantText` 根节点不按 `excluded` 检查 |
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
- `aria-labelledby` 直接引用黑名单元素时仍计入其文字；SVG `<title>` 不经过样式判断（见 `requirements.md` Out of Scope）。
- `isExcludedFromName` 只对 `<label>` 和带 `id` 的元素查找祖先；带 `id` 的元素位于黑名单子树内时，才扫描所在文档或 shadow root 中带 `aria-owns` 的元素。正常遍历不会进入黑名单子树，这一扫描只在依赖库跳转进入时发生。
- jsdom 不计算伪元素的 `content`，`computedStyleSupportsPseudoElements: false` 的作用无法在单元测试中区分；该选项的默认值依据依赖库源码确认。
