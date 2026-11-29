import toolGuide from './page-agent-prompt.md?raw'
import agentRules from './page-agent-agent-rules.md?raw'

/** 工具契约：动作、参数、页面状态格式、`#N` 与 Diff 语义、错误码 */
export const PAGE_AGENT_TOOL_GUIDE: string = toolGuide

/** 自主 Agent 规则：人设、能力边界、失败与结束条件、验证码与登录策略；只适用于以本工具为唯一能力、没有自己系统提示的 Agent */
export const PAGE_AGENT_AGENT_RULES: string = agentRules

/** 默认说明的组成：`full` 为工具契约 + 自主 Agent 规则，`toolOnly` 只有工具契约 */
export type PageAgentPromptMode = 'full' | 'toolOnly'

export interface PageAgentToolDescriptionContext {
  /** 按 promptMode 得到的默认说明（不含禁用 executeJavascript 的提示） */
  defaultDescription: string
  toolGuide: string
  agentRules: string
}

/** 字符串整段替换默认说明；函数基于默认说明改写，上游更新工具契约时宿主自动跟进 */
export type PageAgentToolDescription = string | ((context: PageAgentToolDescriptionContext) => string)

/** 只在 registerPageAgentTool 注册时生效；改说明需要重新注册 */
export interface PageAgentToolDescriptionOptions {
  promptMode?: PageAgentPromptMode
  description?: PageAgentToolDescription
}

const EXECUTE_JAVASCRIPT_DISABLED_PROMPT = '\n 当前环境已经禁用 executeJavascript 工具，请勿使用它。\n'

/**
 * 计算 page-agent-tool 的最终说明。enableExecuteJavascript 为 false 时无论是否覆盖都在末尾追加禁用提示，保证说明与配置一致；
 * undefined 按默认开启处理。说明正文为空时抛错（polyfill 拒绝空说明）。
 */
export function resolvePageAgentToolDescription(
  options: PageAgentToolDescriptionOptions,
  enableExecuteJavascript: boolean | undefined
): string {
  const defaultDescription =
    options.promptMode === 'toolOnly' ? PAGE_AGENT_TOOL_GUIDE : PAGE_AGENT_TOOL_GUIDE + PAGE_AGENT_AGENT_RULES
  const { description } = options
  const body =
    typeof description === 'function'
      ? description({ defaultDescription, toolGuide: PAGE_AGENT_TOOL_GUIDE, agentRules: PAGE_AGENT_AGENT_RULES })
      : (description ?? defaultDescription)
  if (!body.trim()) throw new TypeError('[next-sdk] page-agent-tool 的 description 不能为空')
  return enableExecuteJavascript === false ? body + EXECUTE_JAVASCRIPT_DISABLED_PROMPT : body
}
