# Spec：黑名单元素的文字不进入其他节点的名称

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：#601

## 背景

`A11yConfig.blacklist` 把元素从无障碍树中排除：`buildVNode` 遇到黑名单元素返回 `null`，不生成节点。但名称计算与文字收集各自遍历 DOM 子树，不知道黑名单，黑名单元素的文字会出现在祖先或关联控件的名称中：

```html
<button>保存<span class="track">埋点编号 X9</span></button>
```

`buildA11yTree(root, { blacklist: ['.track'] })` 输出 `- button #0 "保存埋点编号 X9"`，期望 `"保存"`。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/a11y/vnode.ts`：`buildVNode` 的名称计算与兜底、`serializeVNode` 的 Static-Lift 与整段折叠
- `packages/next-sdk/page-tools/a11y/utils.ts`：`collectDescendantText`、`collectTitleLabel`
- `dom-accessibility-api` 的 `computeAccessibleName`：可选参数 `getComputedStyle`、`computedStyleSupportsPseudoElements`
- accname 规范步骤 2A：未被引用的隐藏节点不计入名称
- [`REQ-20261210-hidden-child-row-text`](../REQ-20261210-hidden-child-row-text/)（上游 #597）：末级文本兜底排除隐藏子元素与黑名单子元素

## 范围

### In Scope

`buildA11yTree` 中下列名称来源跳过黑名单元素及其整棵子树：

- `computeAccessibleName` 的全部调用：元素自身名称（含关联 `<label>`）、`aria-label` / `aria-labelledby` 声明名、名称来源含敏感控件时对安全的 `aria-labelledby` 目标与关联 `<label>` 的计算
- 名称计算经关联 `<label>`、`aria-owns` 进入的元素：自身或组合树祖先（含分配到的 `<slot>`）命中黑名单时不计入名称
- `collectDescendantText`：交互元素的文字兜底、名称来源含敏感控件时的 `aria-labelledby` 目标与关联 `<label>` 文字收集
- `collectTitleLabel`：子元素 `title` 兜底
- `collectVisiblePlainText`：结构性交互角色（`tab` / `menuitem` / `option` / `treeitem` / `button`）的文字兜底、`serializeVNode` 静态分支的展示文字（Static-Lift）与规则 1 折叠行的名称

### Out of Scope

- `buildVNode` 末级文本兜底（元素无会生成 VNode 的子元素时）由 [`REQ-20261210-hidden-child-row-text`](../REQ-20261210-hidden-child-row-text/) 处理，本 Spec 不改该处调用。
- `aria-labelledby` 直接引用的元素自身或祖先命中黑名单时，该元素的文字仍计入名称：accname 规范把被引用的隐藏节点计入名称，依赖库对被引用的节点忽略隐藏判断。名称来源含敏感控件、逐个计算引用目标时同样计入。被引用元素的子孙命中黑名单时照常跳过。
- 关联 `<label>`、`aria-owns` 引用的元素自身或祖先命中黑名单时，即使位于某个 `aria-labelledby` 直接引用元素的子树内，也不计入名称。
- SVG `<title>` 的文字由依赖库直接读取 `textContent`，不经过样式判断；`<title>` 命中黑名单时，其文字仍计入所在 SVG 及祖先的名称。
- 名称来源含敏感控件时，以引用目标为根计算名称，会继续跟随引用目标自身的 `aria-labelledby`，结果与不含敏感控件时不同。这与黑名单无关，不在本 Spec 处理。
- `extractTooltipText`（`title`、`aria-describedby`、框架 tooltip 文字）输出的 `tooltip` token 不受黑名单影响。
- 不配置黑名单（且页面没有高亮容器）时，名称计算与改动前完全相同。

## 用户故事与验收标准

1. 作为接入方，我把埋点、调试信息等元素加入 `blacklist`，希望它们的文字不出现在 `browserState` 快照中。
   - 验收：`<button>保存<span class="track">埋点编号 X9</span></button>` 配置 `blacklist: ['.track']` 后输出 `- button #N "保存"`。
2. 关联 `<label>`、`aria-labelledby` 引用元素内的黑名单子元素不进入控件名称；label 内含密码框、改用文字收集取名时同样跳过。
   - 关联 `<label>` 自身或祖先命中黑名单时（含 label 分配到 shadow root 中黑名单元素内的 `<slot>`），输入框没有名称。
   - `aria-owns` 引用的元素位于黑名单元素内时（被引用元素在引用方之外或之内），其文字不进入名称。
   - `aria-labelledby` 同时引用黑名单元素与密码框时，名称与只引用该黑名单元素时相同。
3. 无名称的可点击容器按子树文字兜底取名时，不收入黑名单文字。
4. 按钮或 `tab` 的内容全部命中黑名单时，不以黑名单元素的文字或 `title` 作为名称，名称为空。
5. 序列化时，静态子节点上提到父节点的文字、规则 1 折叠行的名称不含黑名单文字。
6. 不配置黑名单时，名称照常包含全部子元素文字。

## 非功能要求

- 黑名单为空时直接调用 `computeAccessibleName(el)`，不增加开销；非空时只对黑名单元素，以及自身或祖先命中黑名单的关联 `<label>`、`aria-owns` 目标替换样式，其余元素读取真实计算样式。
- 不新增公开 API 或配置项。`collectDescendantText` 沿用 #597 的 `options.excluded`。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `docs/webmcp-sdk/page-agent-tool.md`、`skills/page-agent/SKILL.md`、`specs/README.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
