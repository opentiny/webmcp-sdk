# Design：子元素全部隐藏时保留行文字

## 方案概述

`buildVNode` 的末级文本兜底原先用 `getComposedChildren(el).length > 0` 判断「由子节点各自捕获文字」。改为只统计会生成 VNode 的子元素：

```typescript
const hasElementChildren = getComposedChildren(el).some((c) => !isHidden(c) && !blacklistSet.has(c))
```

`buildVNode` 对 `isHidden` 为真或命中黑名单的元素返回 `null`，判断条件与之一致。子元素全部被过滤时，兜底调用 `collectDescendantText` 并传入黑名单集合；它跳过隐藏元素和黑名单元素，所以名称只含会进入快照的文字。行获得名称后，序列化规则 1（子树无可交互节点）输出为一行，不再被穿透。

## 涉及模块 / 文件

| 路径                                           | 职责                                           |
| ---------------------------------------------- | ---------------------------------------------- |
| `packages/next-sdk/page-tools/a11y/vnode.ts`   | 末级文本兜底的子元素判断                       |
| `packages/next-sdk/page-tools/a11y/utils.ts`   | `collectDescendantText` 接受可选的排除元素集合 |
| `packages/next-sdk/skills/page-agent/SKILL.md` | 编码 Agent Skill                               |
| `packages/next-sdk/specs/README.md`            | Spec 索引                                      |

## 依赖变更

无。

## API / 行为变更

| 符号或行为          | 变更类型 | 说明                                                         |
| ------------------- | -------- | ------------------------------------------------------------ |
| `browserState` 快照 | 修改     | 子元素全部隐藏、自身无名称的元素输出其可见文字，不再整行丢失 |

## 风险与兼容

- 之前被丢弃的行现在出现在快照里，快照行数增加；增量 Diff 中这些行的出现和消失会显示为变更。
- 元素同时有直接文本和可见静态子元素时，直接文本仍会丢失（见 `requirements.md` Out of Scope）。
