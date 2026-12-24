# registerPageAgentTool

在浏览器环境中注册 `page-agent-tool` 工具。该工具供 AI Agent 自动读取当前页面状态（自动生成 ARIA 无障碍树并支持增量 Diff），以及在页面上执行自动点击、输入填单、下拉选择、滚动、剪切板读写和自定义 JS 执行等操作。

调用此方法会自动触发 `initializeBuiltinWebMCP()`。

**类型签名**

```typescript
import { PageAgentToolOptions, RegisteredPageAgentToolHandle } from '@opentiny/next-sdk'

export function registerPageAgentTool(options?: PageAgentToolOptions): RegisteredPageAgentToolHandle
```

## PageAgentToolOptions 配置项说明

| 属性名                    | 类型                                  | 默认值         | 说明                                                                       |
| :------------------------ | :------------------------------------ | :------------- | :------------------------------------------------------------------------- |
| `enableHighlight`         | `boolean`                             | `false`        | 是否在页面中高亮标注可交互的元素。                                         |
| `removeMaskAfterToolCall` | `boolean`                             | `true`         | 是否在每次工具调用后移除遮罩。宿主接管 Tab 期间通常设为 `false`。          |
| `cursorMode`              | `'actionOnly' \| 'always' \| 'never'` | `'actionOnly'` | 鼠标光标展示策略，见下文「遮罩与光标」。                                   |
| `a11yConfig`              | `A11yConfig`                          | -              | 统一无障碍配置，见下文「统一无障碍配置 `a11yConfig`」。                    |
| `enableExecuteJavascript` | `boolean`                             | `true`         | 是否允许 `executeJavascript` 动作；为 `false` 时工具说明末尾追加禁用提示。 |
| `promptMode`              | `'full' \| 'toolOnly'`                | `'full'`       | 工具说明的组成，只在注册时生效，见下文「工具说明」。                       |
| `description`             | `string \| (context) => string`       | -              | 覆盖或改写工具说明，只在注册时生效，见下文「工具说明」。                   |

除 `promptMode` 与 `description` 外，`PageAgentToolOptions` 中的配置项（含 `enableHighlight` 与 `a11yConfig`）都由同一个 `PageAgentToolConfig` 类型描述，只有唯一一套运行期读写 API：`getPageAgentToolConfig`/`setPageAgentToolConfig`。除了在 `registerPageAgentTool(options)` 时初始化一次，也可以在页面运行期随时读取/修改（例如路由切换后为新页面追加规则、临时关闭高亮）：

```typescript
import { registerPageAgentTool, getPageAgentToolConfig, setPageAgentToolConfig } from '@opentiny/next-sdk'

registerPageAgentTool({ enableHighlight: true, a11yConfig: { exposedAttributes: ['data-v-id'] } })

// 中途关闭高亮（例如进入某个不希望展示高亮框的页面/场景）
setPageAgentToolConfig({ enableHighlight: false })

// a11yConfig 会与当前生效配置按数组拼接合并（不丢已有规则），enableHighlight 则是覆盖式更新，两者互不影响
setPageAgentToolConfig({
  a11yConfig: { states: { selected: { selector: '.new-page .btn.is-checked' } } }
})

// 函数式更新：入参为当前生效配置，可用于按条件移除某条旧规则后再合并（不会因再次合并而复活）
setPageAgentToolConfig((current) => ({
  a11yConfig: { roles: current.a11yConfig.roles.filter((r) => r.role !== 'tab') }
}))

// 完全推倒重来：mode: 'replace' 不与当前配置合并，而是与默认配置重新合并
setPageAgentToolConfig({ a11yConfig: { roles: [{ role: 'tab', selector: '.v2-tabs .item' }] } }, { mode: 'replace' })

// 随时读取当前最终生效的合并结果，用于调试
getPageAgentToolConfig() // { enableHighlight: false, a11yConfig: { roles: [...], states: {...}, ... } }
```

---

## 工具说明

`page-agent-tool` 的说明由两段文本组成，均从 `@opentiny/next-sdk` 导出：

- `PAGE_AGENT_TOOL_GUIDE`：工具契约，包括动作、参数、页面状态格式、`#N` 与 Diff 语义、错误码。
- `PAGE_AGENT_AGENT_RULES`：自主 Agent 规则，包括人设、能力边界（如「只能处理单页应用」「不要点击 `target="_blank"` 链接」）、失败与结束条件、验证码与登录策略。只适用于以本工具为唯一能力、没有自己系统提示的 Agent。

`promptMode` 决定默认说明：`'full'`（默认）为两段拼接，`'toolOnly'` 只有工具契约。宿主有自己的系统提示、或具备多 Tab 等超出单页的能力时，使用 `'toolOnly'`，并在自己的系统提示里提供重复上限、结束条件等约束。

`description` 为字符串时整段替换默认说明；为函数时收到 `{ defaultDescription, toolGuide, agentRules }`（`defaultDescription` 随 `promptMode` 变化），返回值作为说明。函数形式在回调使用并保留传入默认说明时，可在上游更新工具契约后自动跟进。`enableExecuteJavascript` 为 `false` 时，无论是否覆盖，说明末尾都会追加禁用提示。

```typescript
import { registerPageAgentTool } from '@opentiny/next-sdk'

registerPageAgentTool({
  promptMode: 'toolOnly',
  description: ({ defaultDescription }) => `${defaultDescription}\n点击打开新标签页的链接后，由宿主的标签页工具切换到新页面。`
})
```

`promptMode` 与 `description` 只在注册时生效，`setPageAgentToolConfig` 类型未定义这两个选项且运行时不读取它们；运行期用 `setPageAgentToolConfig` 切换 `enableExecuteJavascript` 只影响执行，不会更新已注册的说明。说明在注册的第一步计算：`registerPageAgentTool` 省略参数或传入 `undefined` 时按默认 `{}` 处理，仅 `description === undefined` 回退默认说明；若显式传入 `null`/非对象或非函数值、`description` 为显式 `null`/非字符串、回调抛错或返回非字符串/纯空白时，`registerPageAgentTool` 直接抛出（带 `[next-sdk]` 前缀的 `TypeError` 或宿主回调原异常），已注册的工具与配置保持不变。重新调用 `registerPageAgentTool` 会同时重置页面快照缓存与 `#N` 分配，应在会话开始前确定说明。页面中多次正常注册成功时，最后一次注册的说明生效。`resolvePageAgentToolDescription(options, enableExecuteJavascript)` 返回给定选项下的最终说明（传入 `null`/`undefined` 或非对象/函数时同样抛出 `TypeError`），可用于预览。

---

## 支持的操作（action）

`page-agent-tool` 通过 `action` 字段分发到不同 handler。常用动作如下：

| action              | 说明                        | 关键参数                                 |
| :------------------ | :-------------------------- | :--------------------------------------- |
| `browserState`      | 获取页面无障碍树（YAML）    | `responseMode`: `full` / `diff` / `both` |
| `searchTree`        | 按关键词搜索无障碍树        | `query`、`contextLines`、`maxMatches`    |
| `click`             | 点击元素                    | `index`                                  |
| `fill`              | 填写 input / textarea / contenteditable 编辑宿主 | `index`、`text`                          |
| `select`            | 选择原生下拉框（`<select>`）的选项 | `index`、`text`（选项文字或 `value`） |
| `scroll`            | 滚动页面或容器              | `down` / `right`、`numPages` / `pixels`、`percent`  |
| `hover`             | 悬浮元素（触发 tooltip 等） | `index`                                  |
| `executeJavascript` | 在页面执行 JS               | `script`                                 |
| `clipboard`         | 读写系统剪切板              | `text`（见下文）                         |

需要 `#N` 的动作（`click`、`fill`、`select`、`hover`）及按索引滚动须传入有效 `#N`：当前上下文还没有该页面的 `#N` 时先调用 `browserState` 或 `searchTree`；操作动作（`click`、`fill`、`select`、`hover`、`scroll`）成功后工具会返回最新页面状态。`clipboard` 不依赖 `index`，也不展示 SimulatorMask。

`fill` / `select` 的编号指向容器时，写入容器内找到的第一个 `input` / `textarea` 或 `<select>`。写入目标是原生禁用（含 disabled `<fieldset>` 内的控件），或目标自身、祖先（含 shadow root 外的祖先）带 `aria-disabled="true"` 时，返回错误，不写入；第一个控件被禁用时不会改写容器内后面的控件。

`select` 按以下顺序匹配 `<option>`，某一轮只有一个选项匹配时选中它：选项文字（连续空白折叠为一个空格）、`value`、不区分大小写的选项文字。选项文字取 `label` 属性，没有时取文本内容。某一轮匹配到多个选项时，文字与 `value` 都相同的选项视为同一个；仍有多个时，若其中恰好一个的 `value` 等于传入文本则选中它，否则返回错误，列出这些选项的文字与 `value`；三轮都没有匹配时返回错误并列出可选项（最多 50 个）；敏感下拉框的这两种错误只列出打码后的选项文字，不列 `value`；匹配到的选项本身禁用或位于禁用的 `<optgroup>` 内时返回错误。出错时选中项不变。选中后派发冒泡的 `input` 与 `change` 事件，`input` 为 `composed`，`change` 只在下拉框位于 shadow DOM 内时为 `composed`。非原生的自定义下拉组件用 `click` 展开后再 `click` 选项。

`scroll` 的滚动目标：带 `index` 时滚动该元素；元素本身在该轴上不可滚动（`overflow` 不是 `auto` / `scroll` / `overlay`，或内容没有超出可视区域）时，滚动其最近的可滚动祖先（穿过 shadow root 与 slot）；祖先也不能滚动、文档也不能沿该方向滚动时，元素自身是 `overflow: hidden` 且内容超出的，滚动该元素。不带 `index` 时滚动文档，文档本身不能沿该方向滚动时（如 `body` 设为 `overflow: hidden`、内容在内部面板里滚动的后台布局），改为滚动视口中央所在的可滚动容器，找不到时取视口内可见面积最大的可滚动容器（包括 shadow root 内的容器，跳过 `visibility: hidden` 的容器）。滚动的不是文档或 `index` 元素本身时，结果文案注明容器（标签名、`id`、`aria-label`）。`numPages` 按实际滚动目标的可视高度换算。

`browserState` 快照为能原生滚动的元素（不含 `body` / `html`）分配 `#N`，并输出 `[scrollable="上方 x 屏，下方 y 屏"]`（只能水平滚动时为左侧 / 右侧；屏数按物理方向计算，RTL、`flex-direction: row-reverse` / `column-reverse`、`flex-wrap: wrap-reverse` 与纵向书写模式等滚动原点在底端或右端的容器同样适用）。没有名称的列表面板、侧栏也会出现在快照里，`scroll` 传它的编号即可滚动该区域。每个可滚动元素单独占一行、带自己的编号：嵌套的可滚动区域，以及外层只包着一个可滚动区域或可滚动区域只包着一个可点击元素时，都不合并为一行。

文档和容器都不能沿该方向原生滚动、位移为 0 时，`scroll` 会在目标元素（带 `index` 时为该元素，否则为视口中央最上层的页面元素）上派发一次合成 `wheel` 事件，供页面脚本自行处理滚轮的区域（自绘列表、时间线、地图）使用。距离为 `pixels`，或 `numPages` × 最近的 `overflow: hidden` 祖先的可视高度。派发后，工具会等待动作期间发起的请求完成和 DOM 稳定；这期间页面 DOM 有变化（含 open shadow root 内，不含 SDK 遮罩与高亮层）时，结果说明派发位置、距离和「页面内容有变化」。DOM 没有变化但事件被 `preventDefault` 时，结果提示该区域可能已到达边界；两者都没有时保留边界提示并说明页面没有变化。合成事件的 `isTrusted` 为 `false`，检查该属性的页面不会响应。

`scroll` 的 `percent`（0–100）把滚动目标的纵向位置直接设为可滚动范围的该比例处（0 为视觉顶部，100 为视觉底部，`column-reverse` 的聊天窗口同样如此），不需要 `down`、`numPages`、`pixels`，用于在很长的列表（如虚拟列表）中先跳到大致位置。跳转不播放平滑动画，不受页面 CSS `scroll-behavior` 影响。纵向滚动的结果在位置信息末尾附「位置 x%」；目标位置就是当前位置时，结果说明已在目标位置。页面和容器都没有纵向滚动范围时，结果说明没有可按百分比定位的滚动区域，不派发合成 `wheel` 事件。

`click`、`fill`、`select`、`scroll` 执行后，工具会等待动作期间页面发起的 `fetch` / `XMLHttpRequest` 请求完成，再等待 DOM 稳定，然后返回页面状态。具体行为如下：

- **等待方式与上限**：工具先等待动作期间发起的 `fetch` 和 `XMLHttpRequest` 请求完成（最多 2 秒），再等待 DOM 稳定。DOM 稳定后如果又有动作期间发起的请求，会在 2 秒上限内继续等待。`fetch` 等到响应体接收完毕，包括请求失败、被中止或页面取消响应体的情况，由浏览器产出的 Resource Timing 条目判断。以下 `fetch` 只等到响应头：`text/event-stream` 响应、没有 URL 的响应（页面封装合成的 `Response`、`no-cors` 的不透明响应）、`data:` / `blob:` 等非 http(s) 地址，以及不支持 Resource Timing 的环境。
- **计入范围**：工具按请求开始时间判断是否等待。动作开始前已在进行的请求（如轮询、长连接）不会等待；从动作开始到等待结束之间发起的 `fetch` / `XMLHttpRequest` 请求都会等待，包括与动作无关的轮询和埋点。WebSocket、`EventSource`、定时器延迟渲染的内容，以及 DOM 稳定之后才由定时器发出的请求（如超过约 150ms 的输入防抖）不会等待。
- **`scroll` 的等待顺序**：`scroll` 在滚动结束并派发合成 `wheel` 事件（如有）之后开始等待。滚动位移按等待前的位置计算，边界提示与当前位置按等待后的位置给出；加载出更多内容后，结果不会提示已到达底部。如果等待期间页面改变了滚动位置，结果会注明变化的像素数，派发合成 `wheel` 事件时同样注明。
- **超时与 `waitResult`**：到达 2 秒上限后，工具不再等待请求，只等待 DOM 稳定，然后返回页面状态。此时如果仍有动作期间发起的请求未完成，结果 JSON 中增加 `waitResult` 字段。该字段列出未完成请求总数，以及前 3 个请求的方法、地址与已耗时；页面上有可见的 `[aria-busy="true"]` 或 `[role="progressbar"]` 时一并注明。请求地址的格式见下文「发给模型的地址」。
- **整页跳转**：动作期间页面发起整页跳转（点击链接、提交表单、`location` 赋值）时，新文档的响应返回前旧页面照常显示。工具通过 Navigation API 得知跳转，在上述等待之后继续等到新页面替换当前页面，从开始等待算起最多 8 秒。新页面出现时，工具在旧页面离开前返回说明，例如「点击已执行，当前页面随后离开，跳转目标 /orders。期间发出的请求：POST /api/save（200）。新页面的内容未检查，原页面的 #N 编号在新页面中无效。」没有观察到的内容省略，不包含下一步建议；该结果是纯文本，不是页面状态 JSON，其他动作执行期间页面离开时也返回同类说明，并写明动作尚未执行、尚未完成或没有返回结果。「点击已执行」指鼠标按下、抬起等事件已派发，不表示页面处理了点击。页面离开后动作中止：用户后退、旧页面从往返缓存（bfcache）恢复时，未完成的点击、填写和滚动不会继续；`executeJavascript` 的脚本无法中止，尚未结束时可能继续运行。经 CDP 执行工具的调用方（如 CLI）收不到该结果，得到的是执行上下文已销毁的错误，需要自行处理。到达上限时返回当前页面的状态，并用 `waitResult` 说明目标地址与页面尚未切换。同文档跳转（`pushState`、hash、页面用 `intercept()` 接管的跳转）、带 `download` 属性的链接、`mailto:` 等外部协议、在新标签页打开的链接不等待。链接不带 `download` 属性、响应却是附件下载或 204 时，浏览器不向页面派发任何事件，与响应慢的跳转无法区分，动作会等到 8 秒上限。跳转进行中页面又发起下载，或发起被取消、被 `intercept()` 接管的跳转，以及路由守卫在 `navigate` 事件派发结束后（如等待接口结果之后）才调用 `preventDefault()`、跳转已不能取消时，工具可能在新页面出现前返回当前页面的状态。不支持 Navigation API 的浏览器不等待跳转。
- **动作期间的提示与 `announcements`**：从动作开始到等待结束，工具观察页面上新插入或文字变化的 `role="status"`、`role="alert"`、`aria-live="polite"` / `"assertive"` 节点，以及新插入的 `role="dialog"` / `"alertdialog"` 节点（如 TinyVue `Modal.message`），把它们的文字写入结果 JSON 的 `announcements` 字段，最多 3 条、每条最多 80 个字符（按 Unicode 码点计）；去掉重复的文字、以及文字已包含在外层提示中的内层提示后仍超过 3 条时，`announcementsMore` 字段给出未列出的条数；去重按截断前的完整文字比较。live region 的取值与屏幕阅读器的播报范围一致：带 `aria-atomic="true"`，或未声明 `aria-atomic` 的 `role="status"` / `"alert"` 区域取整个区域的文字；其他区域（如 Sonner 常驻的 `aria-live` 容器）只取新插入或文字变化的元素，变化的是区域的直接文本子节点时只取该段文字，区域里原有的提示不列出。屏幕阅读器不播报的变化同样不列出：显式设为 `aria-live="off"` 的 `role="status"` / `"alert"` 节点，以及设为 `aria-live="off"` 的区域内的变化（区域内另带 `role="status"`、`role="alert"` 或 `aria-live="polite"` / `"assertive"` 的子区域照常列出）。每条提示列出它在动作期间最近一次可见时的文字：提示文字与上一次相同（Diff 为 `# (no changes)`）、之后被隐藏、在返回前已经移除或文字已被清空时同样列出；插入时隐藏、之后才显示（自身、祖先或后代的 `hidden`、`aria-hidden`、`style` 或 `class` 变化）的提示列出显示后的文字；只因移除子节点而缩短的文字不替换之前列出的文字。同一任务内插入又移除、从未渲染的提示不列出。不列出带 `hidden`、`aria-hidden="true"`、`display: none` 或 `visibility: hidden` 的节点；提示内带这些属性或样式的后代（如 `aria-hidden` 的图标字体文字）与读取时的敏感表单控件的内容不进入文字。Shadow DOM 与 iframe 内的节点、`role="log"` 区域、等待结束后才出现的提示，以及已挂载弹窗只切换显示状态的情况不在观察范围内；不带上述角色与属性的提示组件（如 antd 5 的 `message`）也不会列出。
- **页面没有变化时的 `actionNote`**：`responseMode` 为 `diff`、结果为 `# (no changes)`，且动作期间发出过 `GET` / `HEAD` 以外的 `fetch` / `XMLHttpRequest` 请求时，结果 JSON 增加 `actionNote` 字段。该字段列出这些请求的方法、地址与结果（地址的处理方式与 `waitResult` 相同）；方法、地址与结果都相同的请求合并为一项，最多列出 3 项，其余注明未列出的项数。结果为 HTTP 状态码，或「未收到响应」（网络错误、中止、超时）、「状态不可读」（`no-cors` 的不透明响应）、「未完成」（等待结束时仍在进行）。该字段说明页面快照没有变化、页面可能在请求结束数秒后才显示结果、快照没有变化不代表操作没有生效。请求结束不代表业务完成，`actionNote` 只列出状态码，不判断业务是否成功；用 `POST` 查询或上报埋点的页面也会出现该字段。页面对未调用 `open` 的 `XMLHttpRequest` 调用 `send` 时，浏览器抛出 `InvalidStateError`、请求没有发出，不计入该字段。工具第一次执行动作之前就已调用 `open`、在动作期间才 `send` 的 `XMLHttpRequest`，工具无法得知其方法，不计入该字段。
- **对页面的影响**：工具会在第一次执行上述动作时包装页面的 `window.fetch` 与 `XMLHttpRequest.prototype.open` / `send`，只记录请求的开始、结束与状态码，不改变请求参数、返回值和异常，也不读取或复制 `fetch` 响应体，页面对响应体的读取与取消不受影响。动作之外的请求不计入等待，`fetch` 只保留最近一次调用的时刻与地址，用于识别与动作开始落在同一时钟精度区间内、在动作开始前发出的同地址请求。浏览器没有为某个 `fetch` 产出 Resource Timing 条目时（如页面先安装的封装不发网络请求、直接返回缓存的 `Response`），或条目无法与请求对应时（页面先安装的封装改写了请求地址，请求又发生重定向），该请求会等到 2 秒上限并出现在 `waitResult` 中。如果页面在首次动作之后整体替换 `window.fetch`，且新函数不经过包装后的 `fetch`，后续 `fetch` 请求不再计入等待，`XMLHttpRequest` 仍然计入。

`browserState` 产出的无障碍树会把**编辑宿主**（元素自身声明 `contenteditable="true"` / `""` / `"plaintext-only"`，不含仅从祖先继承的子孙）识别为可填写控件：隐式角色 `textbox`（显式 `role` 与 `a11yConfig.roles` 优先），分配 `#N` ref，并带 `[contenteditable]` token（`plaintext-only` 时为 `[contenteditable=plaintext-only]`）。有可见文本时还会输出 `value="…"`，便于 `fill` 前后做 Diff。`contenteditable="false"` 与 `aria-disabled` 的编辑区不分配 ref。`fill` 使用该 `#N` 即可写入富文本框，无需再为每个站点单独配 whitelist。

原生 `<select>` 总是单独输出一行（禁用的下拉框没有 `#N`，同样输出），选项逐行列在下拉框行的下一级，格式为 `- option "北京"`：选中项带 `[selected]`，选项本身禁用（`disabled` 属性、`aria-disabled="true"`，或命中 `a11yConfig.states.disabled` 规则）或位于禁用的 `<optgroup>` 内时带 `[disabled]`。选项本身或所在的 `<optgroup>` 隐藏（`hidden` 属性、`display: none`、`aria-hidden="true"` 等）时不列出，`select` 也不匹配这些选项。命中 `a11yConfig.blacklist` 的选项和 `<optgroup>` 只从列出的选项与名称中排除：下拉框的 `value` 仍是选中项的值，`select` 仍会匹配它们，匹配失败时列出的可选项也包含它们。选项行不带 `#N`，选择时用下拉框的编号执行 `select`。选项超过 30 个时只列出前 30 个和选中项，并追加一行 `- text "共 N 个选项，未列出 M 个；select 可按选项文字或 value 选择"`。敏感 `<select>`（判定见下文）的选项同样逐行列出，但选项文字中含数字（包括全角数字等 Unicode 十进制数字）的词，ASCII 字母和数字替换为 `#`（如 `05 - 五月` 显示为 `## - 五月`），不带 `[selected]`，超过 30 个时也不额外列出选中项。

自定义下拉和菜单展开后，`role="option"` 的元素，以及计算样式 `cursor` 为 `pointer`（含从祖先继承）且有名称的 `listitem`，分配 `#N`，可直接 `click`；禁用的不分配。普通正文列表的 `listitem` 不分配 `#N`。

没有可交互后代的子树会折叠为一行。该行名称没有包含某个静态子节点的文字时（如可点击卡片内的禁用按钮），该子节点在下一级单独输出。

快照会进入同源 iframe：iframe 输出为 `- iframe [src="…"] "<title>"`，其文档内容在下一级输出，元素编号与页面其他元素连续，`click`、`fill`、`select`、`hover` 可直接使用。`src` 的格式见「发给模型的地址」。iframe 行本身不带编号；iframe 的 `body` 隐藏时，iframe 行下没有内容。读不到文档的 iframe（跨源，或 `sandbox` 未允许同源）输出带 `cross-origin` 的 iframe 行，没有子内容。iframe 导航、移除或替换后，指向其旧文档元素的编号失效，动作返回 `REF_NOT_PRESENTED`，需要重新调用 `browserState`。iframe 内的敏感控件按下文规则脱敏。动作后的等待只覆盖当前文档：iframe 内页面发起的请求不计入等待，DOM 稳定检测也只观察当前文档，iframe 内的异步结果可能要再调用 `browserState` 才能看到。`dialogs` / `validationErrors` / `tooltips` 的检测，以及 `whitelist` / `blacklist` 选择器，只作用于当前文档。

`input` / `textarea` / `select` 有值时输出 `value="…"`，供 `fill` 前后做 Diff。原生密码框（`type="password"`）以及 `autocomplete` 按 ASCII 空白分隔（不区分大小写）包含 `current-password`、`new-password`、`one-time-code`、`cc-number`、`cc-csc`、`cc-exp`、`cc-exp-month`、`cc-exp-year` 的 `input` / `textarea` / `select`，有值时输出 `value="[已脱敏]"`，并跳过其 `aria-valuenow` / `aria-valuetext`、`exposedAttributes` 暴露值属性、兜底/Static-Lift 文本、名称计算中嵌入或引用的敏感控件取值（含 `aria-labelledby` / `aria-owns` 引用链、关联 `<label>` 与 `<slot>`）、`select` 的选项原文与选中态（选项打码后列出，见上文），以及 `dialogs` / `validationErrors` / `tooltips` 内嵌文本，避免把原值发给模型。页面上出现新的敏感控件（原有输入框转为敏感，或被框架替换为新的敏感输入框）且本次 Diff 含删除行时，返回 `full` 快照，避免删除行重复输出转敏感前的原值；转敏感前已经发出的原值无法撤回。注意：占位仅在**空 → 非空**时产生 Diff；若字段原本已有值（如浏览器自动填充或此前已填过），且其他可观察状态未变时，再次 `fill` 前后均为 `value="[已脱敏]"`，Diff 为 `# (no changes)`，不应据此误判为 `fill` 失败。普通静态文本、URL、标题、未声明敏感语义的普通文本框、`executeJavascript` 返回值及开发期 Inspect Assist 不在自动脱敏范围内。

**发给模型的地址**：`waitResult`、`actionNote` 中的请求地址与 iframe 的 `src` 只用于识别请求或来源。查询串、hash、用户信息与路径参数（路径段中 `;` 之后的部分，如 `;jsessionid=…`）常包含 token、签名或会话标识，因此不发给模型，并在删去的位置标出 `…`：不带用户信息的同源地址只写路径，其他地址写 origin 与路径；有查询串时末尾加 `?…`，有 hash 时加 `#…`，带用户信息时 origin 写为 `https://…@主机`，路径参数写为 `;…`。例如 `/api/export?id=7&access_token=…#top` 输出为 `/api/export?…#…`，`/p;jsessionid=…/list` 输出为 `/p;…/list`。路径的其他部分原样输出：路径中的 token（如 `/reset/<token>`）无法与业务 ID 区分，不会被省略。输出的路径（写 origin 时连同 origin）超过 80 个字符时截断为 79 个字符加 `…`，`?…` / `#…` 标记保留在截断之后。非 http(s) 的请求地址只输出协议加 `…`（如 `data:…`），非 http(s) 的 iframe 不输出 `src`；无法解析的地址输出 `[无效地址]`。工具说明告诉模型不要用这些地址发起请求或导航。

### 稳定元素编号、结构化增量 Diff 与会话重置

`page-agent-tool` 将 `#N` 引用编号稳定绑定到具体 DOM 元素实例（`ElementRefAllocator`）：

- **编号稳定不漂移**：同一会话中（宿主调用 `resetSession()` 之前），存活 DOM 元素的 `#N` 恒定不变；在页面顶部插入新元素只会分配新的递增编号，不会导致下方元素的 `#N` 连锁偏移；已移除元素的旧编号作废且不复用。
- **结构化增量 Diff 与三项熔断回退**：同父容器内同一 `#N` 的修改按 `- 旧行` / `+ 新行` 成对紧邻输出，跨父移动在旧父级与新父级各自位置分别输出 `-` 与 `+`，嵌套变更自动补充去重后的最小父级缩进锚点；当命中三项熔断条件之一——前置大窗口 O(N) 低重合预判或 Myers 编辑距离上限超限、变更行数超过整页一半（`> 50%`）、或 Diff 字符体积达到/超过整页树（`>= 100%`，防体积倒挂）——时，自动熔断回退返回完整无障碍树。
- **结构化快照元数据**：状态 JSON 包含 `kind`（`'full' | 'diff'`）、`url`、`title`、`rev`（单调递增版本号），且 `kind === 'diff'` 时附带 `baseRev` 标明基准版本（`responseMode: 'both'` 因已含完整页面树固定为 `kind: 'full'`、不带 `baseRev`），便于上层宿主整链保留或整链折叠历史快照。
- **过期编号与过期续体报错（`REF_NOT_PRESENTED` / `SESSION_RESET`）**：`click`、`fill`、`select`、`hover`、`scroll(带 index)` 收到不在最新页面快照中（或已脱离 DOM）的编号时，统一返回 `isError: true` 与 `errorCode: 'REF_NOT_PRESENTED'` 轻量错误（不塞整页树）；若异步操作等待期间触发了单轮结束或会话重置，旧续体返回 `errorCode: 'SESSION_RESET'` 并不再污染新状态（DOM 操作若已触发可能已生效，该次调用没有返回页面状态）。
- **结果文案只陈述事实**：上述错误、`waitResult`、`actionNote` 与 `searchTree` 的搜索结果只写工具观察到的内容和检查范围，不建议下一步操作。宿主需要约束 Agent 的重试或等待策略时，在系统提示词或 `description` 选项中说明。
- **单轮结束与会话重置**：派发 `PAGE_AGENT_CHAT_END_EVENT`（单轮流式回复结束）仅清空 Diff 缓存基线（下一轮首次返回 `kind: 'full'`），保持 `rev` 单调递增与 `#N` 跨轮不复用；新建或清空会话时由宿主显式调用句柄 `handle.resetSession()`（重复注册后旧句柄同样委托给当前生效实例），将快照缓存、`rev` 与元素 `#N` 映射完整归零，使新会话从 `#0` 和 `rev: 1 (full)` 干净起步。

---

## 遮罩与光标

`registerPageAgentTool` 返回 `{ showMask, hideMask, resetSession }`。遮罩（呼吸灯锁屏）与 AI 鼠标光标是两套视觉：

- **懒挂载**：注册本身不改动页面 DOM。遮罩样式、全屏遮罩节点与呼吸灯动效在**第一次** `showMask()`（或首次执行工具动作展示遮罩）时才插入页面；此后重复 show/hide 复用同一节点，`hideMask()` 只隐藏、不移除节点。
- **接管态**（宿主 `showMask()`、感知/滚动类 action）：默认只出呼吸灯，不出光标。
- **操作类**（`click` / `fill` / `select` / `hover`）：步骤期间出光标；结束后若遮罩仍开着且 `cursorMode !== 'always'`，则自动收起光标。

```typescript
const handle = registerPageAgentTool({ removeMaskAfterToolCall: false })

// 初始化 / 思考阶段：仅呼吸灯
await handle.showMask()
// 等价于 handle.showMask({ showCursor: false })

// 需要强制出光标时再显式传入
await handle.showMask({ showCursor: true })

await handle.hideMask()
```

运行期可用 `cursorMode` 覆盖默认策略：

| `cursorMode` | 含义 |
| --- | --- |
| `actionOnly`（默认） | 仅操作类步骤展示光标；结束后若遮罩仍开着则收起 |
| `always` | 未传 `showCursor` 时遮罩可见即展示光标；显式 `{ showCursor: false }` 仍可临时隐藏；操作结束后不自动收起 |
| `never` | 任何路径都不展示光标（含宿主显式 `showCursor: true`） |

```typescript
setPageAgentToolConfig({ cursorMode: 'never' })
```

---

## 统一无障碍配置 `a11yConfig`

许多站点的无障碍信息并不完整：自定义 Tab 组件没有 `role="tab"`，按钮组的选中态是通过特殊 class 名标记而非 `aria-selected`，报错文字用特定颜色而非 `role="alert"`……这些"隐藏的语义"如果不补齐，`page-agent-tool` 生成的无障碍树就会丢失大量信息，导致 AI 误判。

`a11yConfig` 就是为了解决这个问题：通过声明式规则（按角色 `roles`、按状态 `states`）+ 白名单/黑名单/自定义属性/弹窗选择器，把这些"隐藏语义"显式地告诉 `page-agent-tool`。所有规则与内置默认值（ARIA 标准 + 主流 UI 框架的错误/警告/选中态检测）按数组拼接合并，只需要写"新增的规则"，不会丢失内置行为。

### A11yConfig 类型

```typescript
interface A11yMatcher {
  /** CSS 选择器（优先使用；仅当选择器表达不了时再写 match）。
   *  - roles：用 matches 仅匹配自身（避免角色传染给子孙）
   *  - states：通用状态（如 selected）用 closest 匹配自身或祖先；例外：error / warning 默认用 matches 仅匹配自身，仅表单控件（含经 roles 推断出的 textbox/combobox 等）允许通过 closest 继承外层表单项容器的校验态，避免整树传染
   *  支持标签/属性/id/组合选择器，也支持字符串数组（任意一个命中即可） */
  selector?: string | string[]
  /** 自定义判断函数，优先级高于 selector，用于读取计算样式等选择器表达不了的场景 */
  match?: (el: Element) => boolean
}

interface A11yRoleRule extends A11yMatcher {
  /** 命中后赋予的 ARIA 角色，如 'tab' | 'tabpanel' | 'switch' | 'navigation' */
  role: string
  /** 为 true 时覆盖元素已有的显式 role 属性，默认 false */
  force?: boolean
  /**
   * 可选声明可访问名（不改 DOM，不写 aria-label）。
   * 适用于 landmark / 布局容器：页面本身无 aria-label，且子树多为交互节点时，
   * 若缺少声明名会被剪枝穿透；写上 name 后 YAML 会保留分区结构，例如：
   * `- navigation "侧边导航"`。
   */
  name?: string
}

interface A11yConfig {
  /** 角色推断规则：弥补页面缺失的语义 role */
  roles?: A11yRoleRule[]
  /** 状态推断规则：key 为状态名（checked/selected/pressed/current/expanded/disabled/
   *  readonly/required/invalid/busy/error/warning，也支持任意自定义状态名），
   *  value 为一条或多条规则（命中任意一条即成立），与标准 aria-* 检测结果取"或" */
  states?: Partial<Record<string, A11yMatcher | A11yMatcher[]>>
  /** 白名单：强制识别为可交互元素并纳入无障碍树。支持 Element 引用或 CSS 选择器字符串 */
  whitelist?: Array<Element | string>
  /** 黑名单：强制从无障碍树中排除，规则同上 */
  blacklist?: Array<Element | string>
  /** 额外暴露的自定义 DOM 属性（作为 token 输出，如 [data-testid="xxx"]） */
  exposedAttributes?: string[]
  /** 模态弹窗 CSS 选择器（用于检测阻塞交互的弹窗） */
  dialogSelectors?: string[]
}
```

> `whitelist`/`blacklist` 中的字符串选择器每次构建无障碍树时都会动态解析（而非在注册时固化 `Element[]`），因此天然适配 SPA 路由切换、列表重渲染等场景。
>
> 黑名单元素及其子树也不参与其他节点的名称计算：祖先与关联控件的名称、文字兜底都不包含黑名单元素的文字和 `title`，包括分配到黑名单元素内 `<slot>` 的子元素、位于黑名单元素内的下拉框选中项。例外：`aria-labelledby` 直接引用的元素即使自身或祖先在黑名单中，仍按无障碍规范计入名称。下列文字不受黑名单影响：SVG 中 `<title>` 的文字、直接分配到 `<slot>` 的文本节点、`role="textbox"` 等非原生输入框被引用时的文字，以及输入框、下拉框的 `value`。

### 使用示例：Tab、按钮组选中、报错文字颜色

```typescript
import { registerPageAgentTool, defineA11yConfig } from '@opentiny/next-sdk'

const a11yConfig = defineA11yConfig({
  roles: [
    { role: 'tab', selector: '.my-tabs .tab-item' }, // 自定义 Tab 组件没有 role=tab
    { role: 'tablist', selector: '.my-tabs__nav' },
    // 布局 landmark：补齐角色 + 声明分区名（不改 DOM）
    { role: 'navigation', selector: 'ti-app-layout-left', name: '侧边导航' },
    { role: 'main', selector: 'ti-app-layout-main', name: '主内容区' }
  ],
  states: {
    // 按钮组选中态：新旧版本混用了两套 class 命名，selector 传数组，命中任意一个即可，而非 aria-selected
    selected: { selector: ['.btn-group .btn.is-checked', '.btn-group .btn.is-active'] },
    current: { selector: '[data-step-status="current"]' }, // 向导当前步骤：属性选择器
    warning: { selector: '.form-tip--warn' },
    error: { match: (el) => getComputedStyle(el).color === 'rgb(245, 34, 45)' } // 通过文字颜色判断报错
  },
  whitelist: ['.custom-clickable-card'],
  blacklist: ['.tracking-pixel']
})

registerPageAgentTool({ a11yConfig })
```

无障碍树中会呈现为：

```yaml
- navigation "侧边导航":
    - link #1 "总览"
- main "主内容区":
    - button #2 "购买"
```

### 站点预设：云控制台（consoleCloud）

针对云控制台（Tiny3 + Angular）缺少 role/aria 的常见结构，SDK 导出了可直接使用的预设：

```typescript
import { registerPageAgentTool, consoleCloudPageAgentToolOptions, isConsoleCloudHost } from '@opentiny/next-sdk'

if (isConsoleCloudHost()) {
  registerPageAgentTool(consoleCloudPageAgentToolOptions)
} else {
  registerPageAgentTool()
}
```

预设会补齐：

- **布局 landmark**（`ti-app-layout-*` / `tp-layout-*`）：`navigation`（侧边导航）、`main`（主内容区）、`banner`（页面头部）、`region`（页面内容/正文）、`complementary`（右侧面板），均带 `name` 声明分区名
- Tab（`.ti3-tabs-text`）、下拉（`ti3-select-dominator`）、服务列表图标按钮、区域选项等角色/选中态
- 暴露 `cf-uba` / `data-qa-id` / `name` 等属性 token

`webmcp-cli` 注入时会按域名自动选用该预设。

### 底层解析函数：`resolveA11yInfo` / `resolveA11yRole` / `resolveA11yStates`

`page-agent-tool` 内部对每个 DOM 节点也是调用这些函数来计算角色和状态 token，它们同样导出给用户直接调用，可用于调试规则是否命中，或在业务代码（埋点、自定义面板等）中复用同一套判断逻辑：

```typescript
import { resolveA11yInfo } from '@opentiny/next-sdk'

resolveA11yInfo(document.querySelector('.tab-item')!, a11yConfig)
// { role: 'tab', tokens: ['selected'] }

resolveA11yInfo(document.querySelector('ti-app-layout-left')!, a11yConfig)
// { role: 'navigation', tokens: [...], name: '侧边导航' }
```

> 命中带 `name` 的 role 规则时，`resolveA11yInfo` 会多返回可选字段 `name`（与 YAML 中的声明可访问名一致）。
>
> `a11yConfig` 的运行期读写统一走上文「PageAgentToolOptions 配置项说明」中介绍的 `getPageAgentToolConfig`/`setPageAgentToolConfig`，不再有单独的 `getA11yConfig`/`setA11yConfig`。

### `window.__webmcpcli_beforeGetBrowserState` 钩子

`window.__webmcpcli_beforeGetBrowserState`（类型 `(() => void) | null`）会在每次获取浏览器状态前触发，是"中途动态修改配置"的天然接入点，可在其中根据当前路由/页面状态调用 `setPageAgentToolConfig`：

```typescript
import { registerPageAgentTool, setPageAgentToolConfig } from '@opentiny/next-sdk'

registerPageAgentTool({
  enableHighlight: true,
  a11yConfig: { exposedAttributes: ['data-v-id'] }
})

// 某些列表在每次渲染后 DOM 结构才能确定，可以在这里用选择器声明式地追加白名单，
// 而不需要手动收集 Element 引用（whitelist 支持的选择器字符串本身就是动态解析的）
window.__webmcpcli_beforeGetBrowserState = () => {
  setPageAgentToolConfig({ a11yConfig: { whitelist: ['.dynamic-list .row'] } })
}
```
