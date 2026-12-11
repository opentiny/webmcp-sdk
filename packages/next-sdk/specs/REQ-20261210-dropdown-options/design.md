# Design：下拉选项进入快照，select 按文字或 value 匹配

## 方案概述

**原生选项**：`buildVNode` 遇到 `<select>` 不再递归 `<option>` / `<optgroup>` 子元素，改为用 `a11y/utils.ts` 的 `listSelectableOptions` 读取用户能看到的选项（从选项向上到 `<select>`，任一层被 `isHidden` 判为隐藏或命中黑名单就排除），把 `{ label, selected, disabled }` 写入 `VNode.selectOptions`；`disabled` 用 `a11y/config.ts` 的 `isDisabledState` 判断（原生 `disabled`、`aria-disabled="true"`、`states.disabled` 规则，与其他元素的 `[disabled]` 相同），另加所在 `<optgroup>` 的原生 `disabled`。敏感下拉框的选项文字经 `a11y/sensitive.ts` 的 `maskSensitiveText` 打码，`selected` 一律为 `false`，因此既不输出 `[selected]`，也不会因选中而越过 30 个的上限被列出。`serializeVNode` 先按原规则输出下拉框行，再在下一级插入选项行。选项行不分配 ref，`select` 动作仍用下拉框的编号。

**下拉框单独成行**：序列化里判断节点是否保留的地方（`hasValue`、`hasInteractiveDescendant`、`isStaticBranch`、`shouldPassThrough`、`isEmptyLandmarkShell`、单 ref 合并）统一用 `isKept`：有 ref，或 `selectOptions` 已定义（原生 `<select>`，含空列表）。禁用的下拉框没有 ref，也不会被当成空节点穿透、剪掉或并入父级。单 ref 合并不合并下拉框，否则合并后只剩一行，选项行丢失。选项行在「折叠为一行」和「保留结构」两个分支里紧接下拉框行输出。

选项文字由 `a11y/utils.ts` 的 `optionLabel` 计算（`label` 属性优先，空白折叠），快照和 `select` 匹配共用，Agent 照抄快照里的选项文字能匹配上。敏感下拉框例外：快照里是打码后的文字，照抄不能匹配，`select` 要传用户提供的原值（工具说明同样这样要求）。

**自定义选项**：`INTERACTIVE_ROLES` 加入 `option`。`listitem` 在未禁用、computed `cursor` 为 `pointer`（`isVisuallyClickable`，含继承）且有名称时分配 ref。`hasOwnPointerCursor` 排除了继承的手势，不能覆盖手势设在触发器上的下拉选项，所以单独为 `listitem` 放宽。

**规则 1 不丢字**：规则 1 输出折叠行后，再输出 `getStaticDisplayText` 非空且 `canOmitStaticChild` 判定未被行名称覆盖的子节点。名称覆盖全部子节点时输出不变。

**select 匹配**：`handlers/select.ts` 不再调用 `@page-agent/page-controller` 的 `selectOptionElement`，自行匹配并设置 `option.selected`，然后派发 `input`（`composed: true`）和 `change`（shadow DOM 内为 `composed`）。匹配范围是 `listSelectableOptions(select)`，只排除隐藏的选项，不传黑名单。三轮匹配依次为选项文字、`value`、不区分大小写的选项文字；快照里给出的是选项文字，所以文字优先。某一轮命中多个选项时，先把文字与 `value` 都相同的选项合并为一个；仍有多个时，若恰好一个的 `value` 等于输入就选中它，否则报歧义。敏感下拉框的错误信息只列出打码后的选项文字。

## 涉及模块 / 文件

| 路径                                                                  | 职责                                                                  |
| --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `packages/next-sdk/page-tools/a11y/types.ts`                          | `VNode.selectOptions`、`SelectOptionInfo`                             |
| `packages/next-sdk/page-tools/a11y/utils.ts`                          | `optionLabel`、`listSelectableOptions`                                |
| `packages/next-sdk/page-tools/a11y/sensitive.ts`                      | `maskSensitiveText`                                                   |
| `packages/next-sdk/page-tools/a11y/vnode.ts`                          | 收集与序列化选项、`option` / `listitem` 编号、规则 1 输出未覆盖子节点 |
| `packages/next-sdk/page-tools/handlers/select.ts`                     | 选项匹配、错误信息、事件派发                                          |
| `packages/next-sdk/page-tools/page-agent-prompt.md`、`schema.ts`      | 工具说明                                                              |
| `docs/webmcp-sdk/page-agent-tool.md`、`docs/webmcp-cli/webmcp-cli.md` | 用户文档                                                              |

## 依赖变更

无。`handlers/select.ts` 不再使用 `@page-agent/page-controller` 的 `selectOptionElement`，该包的其他导出照常使用。

## API / 行为变更

| 符号或行为            | 变更类型 | 说明                                                                                                             |
| --------------------- | -------- | ---------------------------------------------------------------------------------------------------------------- |
| `browserState` 快照   | 修改     | 原生下拉框下列出选项；`option` 与带手势的 `listitem` 分配编号；规则 1 折叠时输出未覆盖的静态子节点               |
| `select` 动作         | 修改     | 匹配顺序改为文字 → `value` → 不区分大小写的文字；歧义时按 `value` 收窄；失败时返回带候选的错误；禁用选项返回错误 |
| `VNode.selectOptions` | 新增     | 内部类型字段                                                                                                     |

## 风险与兼容

- 下拉框和自定义列表的快照行数、编号数增加，token 用量随选项数上升；原生选项最多列 30 个加选中项。
- 菜单、导航等带手势的 `listitem` 也会分配编号，与已有的 `hasClickableCursor` 规则相比编号更多。
- 下拉框选中项变化时，Diff 中对应的两行 `option` 会同时变化。
