# Spec：子元素全部隐藏时保留行文字

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无

## 背景

列表、文件列表、表格常把行内操作按钮放在只在 `:hover` 时显示的容器里，静止态为 `display: none`。这类行的结构通常是「文本节点 + 隐藏的按钮组」：

```html
<div class="row">
  季度报告.pdf<span class="actions"><button>下载</button><button>删除</button></span>
</div>
```

`buildVNode` 的末级文本兜底只在元素没有元素子节点时收集文本。隐藏的按钮组也算元素子节点，兜底不触发；行没有名称也没有编号，序列化时被穿透，隐藏的子节点又不生成 VNode，整行文字从快照中消失。Agent 看不到这些行，只能改用 `executeJavascript` 读取页面。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/a11y/vnode.ts`：`buildVNode` 末级文本兜底
- `packages/next-sdk/page-tools/a11y/visibility.ts`：`isHidden`
- Playwright `ariaSnapshot`、agent-browser 的页面内遍历器：文本节点作为父节点的子项输出，不受兄弟元素是否可见影响

## 范围

### In Scope

- 末级文本兜底判断「是否有元素子节点」时，只计入会生成 VNode 的子元素：`isHidden` 为真（含 `display: none`、`visibility: hidden`、`hidden` 属性、`aria-hidden="true"`、`opacity: 0`、宽或高为 0 且裁剪、非内容元素）或命中黑名单的子元素不计入。
- 兜底收集文本时沿用 `collectDescendantText`，隐藏子元素与命中黑名单的子元素内的文字不进入名称。
- 兜底按页面实际渲染的 composed tree 收集文本：元素有 shadow root 时读 shadow root 的内容，`<slot>` 换成分配给它的节点（没有分配时用 slot 自身的内容），嵌套 slot 逐层展开并逐层判断隐藏；没有分配到 slot 的 light DOM 文字不收集。

### Out of Scope

- 隐藏的按钮本身不进入快照，也不分配编号。要操作它们，需先让按钮显示（如悬停后由 Diff 返回新出现的按钮）。
- 元素同时有直接文本节点和可见的静态子元素（如 `<div>计费 <span>模式</span></div>`）且自身没有名称时，直接文本仍会丢失。这是穿透规则的另一个缺口，不在本 Spec 内。
- `visibility: hidden` 元素内 `visibility: visible` 的后代、`opacity: 0` 元素的可见性判定不变。

## 用户故事与验收标准

1. 作为 Agent，我在文件列表页面调用 `browserState`，希望看到每一行的文件名。
   - 验收：行内只有文件名文本和 `display: none` 的按钮组时，每行输出 `- generic "<文件名>"`，按钮文字不出现，不分配编号。
2. 子元素以 `hidden` 属性、`aria-hidden="true"`、`visibility: hidden` 隐藏时，行文字同样保留。
3. 元素还有可见子元素时，仍由子元素各自输出文字，隐藏子元素的文字不进入快照，文字不重复。
4. 行内唯一的子元素命中黑名单时，行保留自身文字，黑名单元素的文字不进入名称。
5. 元素带 shadow root 时，快照只输出页面上显示的文字。
   - 验收：shadow root 里只有隐藏元素、没有 slot 时，宿主 light DOM 中的文字不输出；有 slot 时输出分配到 slot 的文字；shadow root 里只有文本时输出该文本；嵌套 slot 的内层隐藏时，内层的默认内容不输出。

## 非功能要求

- 只在元素名称为空时多做一次子元素可见性判断，不增加其他遍历。
- 不新增公开 API 或配置项。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] `skills/page-agent/SKILL.md`、`specs/README.md` 已更新
- [x] `pnpm -F @opentiny/next-sdk test` 通过
