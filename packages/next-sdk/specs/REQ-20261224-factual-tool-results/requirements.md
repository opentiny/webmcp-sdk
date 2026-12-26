# Spec：工具结果只陈述已确认的事实

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 协作包：`packages/webmcp-cli`
- 关联 Issue：无

## 背景

部分工具结果在陈述事实之后，还指定 Agent 的下一步，例如「先等待几秒再用 browserState 检查」「建议缩小搜索范围」。工具只了解本次调用观察到的内容，不了解任务目标，合适的下一步可能是查看页面，也可能是搜索元素、检查其他数据或结束任务。

`webmcp-cli` 在页面跳转导致执行上下文销毁时返回「执行完成」，但此时没有收到工具的返回结果，无法确认工具已执行完。

## 范围

### In Scope

工具单次调用返回给模型的文案，只写观察到的内容、检查范围和仍然不确定的部分，不建议下一步操作：

| 来源 | 修改后陈述的事实 |
| --- | --- |
| `REF_NOT_PRESENTED` 错误 | 动作未执行；编号不在最新页面快照中 |
| `SESSION_RESET` 错误 | 状态回写已忽略；DOM 操作可能已生效；没有返回页面状态 |
| `actionNote` | 期间的写请求及结果；快照没有变化；页面可能稍后才显示结果 |
| `searchTree` 结果 | 列出的分组数与未列出的命中行数 |
| `select` 匹配到多个选项 | 未选择；列出匹配的选项 |
| `AgentModelProvider` ReAct 模式的截图说明 | 附图是工具返回的截图 |
| `webmcp-cli` 执行期间页面跳转 | 跳转到的地址；没有收到工具的返回结果；新页面的内容未检查 |
| `webmcp-cli` 工具没有返回值 | 工具 execute 未返回结果 |

工具说明 `page-agent-prompt.md` 中解释上述字段与错误码的条目同样只说明含义；`dialogs`、`validationErrors` 与 `waitResult` 的说明也不再指定处理顺序或下一步操作。说明中的 `[校验提示]` 不存在于任何工具结果，改为实际字段 `validationErrors`。

### Out of Scope

- 工具说明与参数描述中的主动用法，如优先使用 `searchTree`、tooltip 使用 `hover`、不要用省略后的地址发起请求。
- 自主 Agent 规则 `page-agent-agent-rules.md`。
- 给使用者看的安装、连接与配置提示，以及扩展界面文案。
- 整页跳转相关的 `waitResult` 与页面离开说明，见 `REQ-20261223-action-navigation-wait`。
- 错误码、字段名与返回结构：保持不变，包括 CLI 单步跳转结果中的 `success: true` 与 `navigatedTo`。batch 未获得完整回执时遵循批处理契约，`success: false` / `navigatedMidBatch` 表示剩余步骤状态未知。

## 用户故事与验收标准

1. 作为 Agent，我希望从结果中得知工具确认了什么，自行决定下一步。
   - 验收：`click` / `fill` / `select` / `hover` / `scroll` 使用失效编号时，错误说明动作未执行、编号不在最新页面快照中及可能的原因，不含操作建议。
   - 验收：`responseMode` 为 `diff`，点击发出 `POST`、请求已返回状态码且页面不变时，`actionNote` 列出请求地址与状态码，说明页面可能在数秒后才显示结果，不含操作建议。
   - 验收：`searchTree` 命中 5 行且各自成为一个分组、上限为 2 个分组时，结果末尾说明另有 3 行命中未列出；全部列出时末尾没有附加说明。
   - 验收：`select` 匹配到多个选项、且其中不是恰好一个选项的 `value` 等于输入时，说明未选择并列出这些选项。
2. 作为 CLI 用户，页面跳转后我不希望看到未经确认的「执行完成」。
   - 验收：工具执行期间页面跳转时，`message` 说明没有收到工具的返回结果，`navigatedTo` 为新地址。

## 非功能要求

- 不新增公开 API、配置项或结果字段。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现
- [x] 用户文档、Skill 与相关 Spec 已更新
- [x] `tasks.md` 中的验收命令通过
