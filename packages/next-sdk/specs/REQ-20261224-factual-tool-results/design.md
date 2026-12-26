# Design：工具结果只陈述已确认的事实

## 方案概述

直接修改生成文案的位置，不新增公共函数。每条结果文案按以下顺序组织，没有的部分省略：

1. 动作进度：已执行、未执行，或没有收到结果。
2. 观察到的内容：请求与状态码、跳转地址、匹配的选项。
3. 检查范围：没有检查或没有列出的部分。

不确定的内容写出具体原因（如「页面可能在请求结束数秒后才显示结果」），不使用「结果未知」之类的概括。

## 涉及模块 / 文件

| 路径 | 职责 |
| --- | --- |
| `packages/next-sdk/page-tools/context.ts` | `REF_NOT_PRESENTED`、`SESSION_RESET` 错误文案 |
| `packages/next-sdk/page-tools/utils/network.ts` | `actionNote` |
| `packages/next-sdk/page-tools/a11y/search.ts` | `searchTree` 结果文字；截断时计算未列出的命中行数 |
| `packages/next-sdk/page-tools/handlers/select.ts` | 匹配到多个选项时的错误 |
| `packages/next-sdk/page-tools/page-agent-prompt.md` | 上述字段与错误码，以及 `dialogs`、`validationErrors`、`waitResult` 的说明 |
| `packages/next-sdk/agent/AgentModelProvider.ts` | ReAct 模式的截图说明 |
| `packages/webmcp-cli/src/commands/run.ts`、`src/adapters/cdp-adapter.ts` | 执行期间页面跳转的结果 |

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
| --- | --- | --- |
| 上述结果文案 | 修改 | 错误码、字段名与返回结构不变 |

## 风险与兼容

- **Agent 可能重复提交**：`actionNote` 不再要求「不要重复执行」，保留「快照没有变化不代表操作没有生效」。该改动对真实模型行为的影响没有经过对照测试。宿主需要更强的约束时，在系统提示词或 `description` 选项中添加规则。
- **按文案匹配的调用方**：文字内容不是契约，应使用 `errorCode` 与字段判断。
- **CLI 的 `success: true`**：单步保留该字段以兼容现有调用方，它不表示工具的操作已成功。batch 导航时未拿到完整结果则返回 `success: false`、`navigatedMidBatch`，说明剩余步骤状态未知。

## 备选方案（未采用）

- **把建议移到单独字段**：建议仍会进入模型上下文，且工具不了解任务目标。
- **删去工具说明中的全部用法规则**：主动用法说明工具的能力与代价，与单次结果无关。
