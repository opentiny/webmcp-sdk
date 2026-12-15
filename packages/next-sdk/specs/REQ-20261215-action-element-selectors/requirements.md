# REQ-20261215-action-element-selectors

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无（用户直接需求）

## 背景

`page-agent-tool` 中依赖元素索引 `index`（`#N`）的动作（`click`、`fill`、`select`、`hover`、带 `index` 的 `scroll`）目前只返回操作后的页面状态（diff/full JSON），宿主与 Agent 拿不到被操作元素的可复用 CSS 定位信息。需要配合选择器生成库 `@medv/finder`，为这些动作的返回值统一增加 `actionElement: { mainSelector, secondSelector }`：

- **mainSelector（主选择器）**：从目标元素向上找稳定 ID、class、自定义属性等标识，保证最优最短；`is-active` / `is-hover` 等随交互变化的临时状态类不作为定位依据。
- **secondSelector（候补选择器）**：在主选择器的稳定标识基础上补充更详细的局部 DOM 层级（`:nth-of-type`、`:nth-child` 等），不要求从 `body` 建立全路径；在主选择器失效或歧义时仍能准确定位元素。
- **采集时机**：选择器在动作执行前、目标元素确定的当下立即生成快照（`resolveRefOrError` 成功 / `setActionElement` 覆盖时）；动作执行后 DOM 变化不影响已采集的选择器。

## 领域术语表

- **`#N` / ref**：`ElementRefAllocator` 分配的元素索引，经 `ctx.resolveRefOrError` 解析为 DOM 元素。
- **目标元素**：handler 对 ref 元素二次解析后的实际被操作元素（如 shadow host 内部的 button/input/select）；未发生二次解析时即 ref 元素本身。

## 目标用户 / 场景

- 宿主应用 / 上层 Agent：在动作执行后拿到被操作元素的稳定 CSS 选择器，用于回放、埋点、自动化脚本生成或跨快照重定位。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/schema.ts`（action 与 index 定义）
- `packages/next-sdk/page-tools/handlers/{click,fill,select,hover,scroll}.ts`
- `packages/next-sdk/page-tools/context.ts`（`REF_ACTION_LABELS`、`withStateFields`、`BrowserStateSnapshot`）
- `packages/next-sdk/page-tools/page-agent-tool.ts`（`executePageAgentTool` 统一出口）
- `@medv/finder` v4 API：`finder(input, options)`，options 含 `root`、`idName`、`className`、`tagName`、`attr`、`seedMinLength`、`optimizedMinLength`、`maxNumberOfPathChecks`、`timeoutMs`

## 范围

### In Scope

- 新增依赖 `@medv/finder`（catalog）。
- 新增 `page-tools/utils/selector.ts`：生成主/候补选择器；shadow DOM / iframe 场景降级。
- 在 `executePageAgentTool` 统一出口为 `click`、`fill`、`select`、`hover` 及带 `index` 的 `scroll` 的返回值（成功与错误，只要 index 解析到元素）合并 `actionElement` 字段。
- 更新工具契约 `page-agent-prompt.md`、用户文档 `docs/webmcp-sdk/page-agent-tool.md`、Skill 与 Spec 索引。
- `test/page-tools/` 自动化测试。

### Out of Scope

- `browserState` / `searchTree` / `executeJavascript` / `clipboard`（不依赖 index）不返回 `actionElement`。
- `scroll` 不带 index 时不返回 `actionElement`。
- 不提供关闭该字段的配置项（后续有需求再扩展）。
- 不改变 a11y 树、Diff、ref 分配语义。

## 用户故事与验收标准

1. 作为宿主 Agent，我执行 `click` / `fill` / `select` / `hover`（必须带 index）后，希望返回值 JSON 中含 `actionElement: { mainSelector, secondSelector }`，以便复用定位信息。
   - 验收：两个选择器在**动作时刻**的文档中 `querySelector` 均唯一命中实际被操作元素（非 shadow DOM 场景）；主选择器有稳定 id/class/自定义属性时不含 nth 结构链，也不含 `is-active` / `is-hover` 等临时状态类。
   - 验收（采集时机）：动作执行后目标元素的类名 / 结构发生变化（如点击后加 `is-active`、列表重排）时，返回的选择器仍是动作前采集的快照，不受动作后 DOM 变化影响。
2. 作为宿主 Agent，我执行带 index 的 `scroll` 后，同样得到指向 index 元素的 `actionElement`；不带 index 时没有该字段。
   - 验收：测试覆盖两种情况。
3. 作为宿主 Agent，动作失败（如 fill 禁用控件、select 无匹配选项）但 index 有效时，错误返回中同样含 `actionElement`。
   - 验收：错误路径测试。
4. shadow DOM 内目标元素：`querySelector` 无法穿透 shadow boundary。
   - 验收：`mainSelector` 降级为宿主元素（ref 元素）的选择器；`secondSelector` 为空字符串 `''`（不返回会误命中其他元素的选择器）。
5. 元素无任何 id/class/属性可用时，主选择器允许由 finder 退化为标签名/nth 组合（尽力而为）；候补选择器为「最近稳定锚点祖先（唯一命中的 `#id` / `.class`，排除临时状态类）+ 锚点到目标的 `>` 局部路径（`:nth-of-type`，混排其他标签时补 `:nth-child`）」，找不到稳定锚点时回落为从 `body` 起的完整结构路径。标签名取 `localName` 保留 SVG 驼峰大小写（如 `foreignObject`）。finder 无法为 SVG 驼峰标签生成可匹配选择器时，主选择器退化为候补结构路径。
6. 动作在解析出内部控件之前早退失败（如 `fill` 目标禁用、`select` 无匹配选项且编号指向容器）时，`actionElement` 回落为 index 元素本身的选择器（有意行为，非缺陷）。
7. 动作触发 iframe 导航后，旧文档元素即使仍 `isConnected` 也不生成选择器（省略 `actionElement`）。

## 非功能要求

- 生成过程有超时保护（finder `timeoutMs`），任何异常不得使动作结果失败：生成失败时省略 `actionElement`。
- 敏感字段：选择器中的属性值只取定位白名单（`id`、`data-*`、`role`、`name`、`aria-label`、`rel`、`type`、`for`、`placeholder`）；`value` 等取值属性与 `href`（纯路径片段可能携带 session/token）不在白名单内，ARIA 属性仅放行 `aria-label`。目标为敏感控件（密码 / 验证码 / 银行卡字段）时禁用全部属性候选；任何元素的 id / class / 属性值拷贝了文档内敏感控件原值的候选按值比对一律拒绝，生成结果再做整体防线比对，密码等原值不得进入选择器。
- 稳定性：`is-*` / `has-*` 前缀类与常见裸状态词（`active`、`hover`、`focus`、`selected`、`open`、`current`、`loading` 等）视为临时状态类，主选择器与候补锚点均不依赖；其余 class 名按 finder 默认启发式过滤动态类。
- 不改变既有返回字段（`scrollResult`、`waitResult`、diff 语义等）。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] 用户文档 / Skill / 工具契约已更新