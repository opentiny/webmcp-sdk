# Spec：下拉选项进入快照，select 按文字或 value 匹配

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无

## 背景

Agent 操作下拉框时需要知道有哪些选项、当前选中哪一项，也需要能点到自定义下拉展开后的选项。`browserState` 在这几处缺信息：

- 原生 `<select>` 用 `<label>` 包裹或名称来自内容时，选项被折叠进下拉框那一行，快照里只有 `value` token；带 `aria-label` 时选项会输出，但 `<optgroup>` 内的选项被折叠成一行，也没有选中标记。
- 自定义下拉、菜单展开后的选项常是没有 `tabindex`、手势继承自触发器的 `<li>`，不分配编号，文字被并进触发器那一行，Agent 无法点击。
- 没有可交互后代的子树折叠成一行时，名称由内容汇总得出，汇总在禁用按钮等元素处停止，后面的文字从快照中丢失。

`select` 动作只按传入文本查找选项，找不到时只报未找到，Agent 不知道有哪些可选项，只能再取一次快照或改用 `executeJavascript`。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/a11y/vnode.ts`：`buildVNode`、`serializeVNode` 规则 1
- `packages/next-sdk/page-tools/handlers/select.ts`
- Playwright `ariaSnapshot`：`combobox` 下逐行输出 `option`，选中项带 `[selected]`
- Playwright `selectOption`、browser-use：按 value 或 label 匹配选项，失败时在错误中返回全部可选项

## 范围

### In Scope

- 原生 `<select>` 的选项在下拉框行下逐行输出，带 `[selected]` / `[disabled]`，不分配编号；超过 30 个时只列前 30 个和选中项，并写出总数。
- `role="option"` 的元素，以及 computed `cursor` 为 `pointer` 且有名称的 `listitem`，分配编号；禁用的不分配。
- 规则 1 折叠时，未被行名称覆盖的静态子节点单独输出。
- `select` 按选项文字 → `value` → 不区分大小写的选项文字匹配；多个匹配、没有匹配、匹配项禁用时返回错误，前两种错误列出候选。

### Out of Scope

- 非原生的自定义下拉组件仍需 `click` 展开再 `click` 选项，`select` 不处理它们。
- 多选 `<select multiple>`：每次 `select` 把匹配的一个选项设为选中，不取消已选中的其他选项。
- 没有手势、没有 `role="option"` 的自定义选项不分配编号。

## 用户故事与验收标准

1. 作为 Agent，我在表单页调用 `browserState`，希望看到原生下拉框的所有选项和当前选中项。
   - 验收：`<label>` 包裹的 `<select>` 下逐行输出 `- option "…"`，选中项带 `[selected]`，选项不进 `refMap`。
   - 验收：`<optgroup>` 内的选项按顺序输出，禁用选项带 `[disabled]`，选项文字只出现一次。
   - 验收：50 个选项、选中第 41 个时，输出 31 行选项和一行总数说明。
2. 作为 Agent，我点开自定义下拉后，希望能直接点击某个选项。
   - 验收：继承触发器 `cursor: pointer` 的 `<li>` 输出为带 `#N` 的 `listitem`，`refMap` 包含这些元素。
   - 验收：普通正文列表的 `<li>` 不分配编号。
   - 验收：`role="option"` 的元素分配编号，`aria-disabled="true"` 的不分配。
3. 作为 Agent，我需要看到可点击卡片内所有文字。
   - 验收：`<div style="cursor: pointer">限量款 T 恤<button disabled>已售罄</button></div>` 输出卡片行和下一级的禁用按钮行。
   - 验收：名称已包含全部子节点文字时仍输出一行。
4. 作为 Agent，我调用 `select` 时可以传选项文字或 `value`，失败时能从错误中得知可选项。
   - 验收：文字中的多余空白不影响匹配；文字没有匹配时按 `value` 匹配；文字与另一选项的 `value` 相同时选中文字匹配的选项。
   - 验收：没有匹配时返回错误，列出可选项，选中项不变。
   - 验收：多个选项文字相同时返回错误，提示改用 `value`。
   - 验收：匹配到禁用选项时返回错误，选中项不变。
   - 验收：选中后派发一次 `input` 和一次 `change`，两者都冒泡。

## 非功能要求

- 不新增公开 API 或配置项。
- 敏感 `<select>` 仍不输出选项、选中态和选中项文字（`REQ-20261126-sensitive-value-redaction`）。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md`、`page-agent-prompt.md`、`schema.ts`、`skills/page-agent/SKILL.md`、`specs/README.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
