import toolGuide from './page-agent-prompt.md?raw'
import agentRules from './page-agent-agent-rules.md?raw'

/** 工具契约：动作、参数、页面状态格式、`#N` 与 Diff 语义、错误码 */
export const PAGE_AGENT_TOOL_GUIDE: string = toolGuide

/** 自主 Agent 规则：人设、能力边界、失败与结束条件、验证码与登录策略；只适用于以本工具为唯一能力、没有自己系统提示的 Agent */
export const PAGE_AGENT_AGENT_RULES: string = agentRules

/** 默认说明的组成：`full` 为工具契约 + 自主 Agent 规则，`toolOnly` 只有工具契约 */
export type PageAgentPromptMode = 'full' | 'toolOnly'

/** 传给 `description` 自定义回调的上下文，包含按 `promptMode` 得到的默认说明与原始分段 */
export interface PageAgentToolDescriptionContext {
  /** 按 promptMode 得到的默认说明（不含禁用 executeJavascript 的提示） */
  defaultDescription: string
  /** 工具契约原文（即 {@link PAGE_AGENT_TOOL_GUIDE}） */
  toolGuide: string
  /** 自主 Agent 规则原文（即 {@link PAGE_AGENT_AGENT_RULES}） */
  agentRules: string
}

/** 字符串整段替换默认说明；函数基于默认说明改写，回调保留并使用传入的默认文本时可随上游更新工具契约 */
export type PageAgentToolDescription = string | ((context: PageAgentToolDescriptionContext) => string)

/** 只在 `registerPageAgentTool` 注册时生效的说明选项；变更后需重新调用 `registerPageAgentTool` 才能更新已注册说明 */
export interface PageAgentToolDescriptionOptions {
  /** 默认说明组成模式：`'full'`（默认，工具契约 + 自主 Agent 规则）或 `'toolOnly'`（仅工具契约） */
  promptMode?: PageAgentPromptMode
  /** 整段替换或基于上下文函数式改写默认说明 */
  description?: PageAgentToolDescription
}

const EXECUTE_JAVASCRIPT_DISABLED_PROMPT = '\n 当前环境已经禁用 executeJavascript 工具，请勿使用它。\n'

/**
 * 计算 `page-agent-tool` 的最终说明文本。
 * - `options` 不能为 `null` 或 `undefined`（需传入对象）；仅 `description === undefined` 时回退默认说明（显式 `null` 视为非法输入）。
 * - `description` 为函数时，回调内抛出的异常原样透传；若传入或回调返回非字符串或纯空白，抛出带 `[next-sdk]` 前缀的 `TypeError`。
 * - `enableExecuteJavascript` 为 `false` 时无论是否覆盖都在末尾追加禁用提示，保证说明与配置一致；`undefined` 按默认开启处理。
 */
export function resolvePageAgentToolDescription(
  options: PageAgentToolDescriptionOptions,
  enableExecuteJavascript: boolean | undefined
): string {
  if (options === null || options === undefined || (typeof options !== 'object' && typeof options !== 'function')) {
    throw new TypeError('[next-sdk] resolvePageAgentToolDescription 的 options 必须是对象')
  }
  const defaultDescription =
    options.promptMode === 'toolOnly' ? PAGE_AGENT_TOOL_GUIDE : PAGE_AGENT_TOOL_GUIDE + PAGE_AGENT_AGENT_RULES
  const { description } = options
  const body =
    typeof description === 'function'
      ? description({ defaultDescription, toolGuide: PAGE_AGENT_TOOL_GUIDE, agentRules: PAGE_AGENT_AGENT_RULES })
      : description === undefined
        ? defaultDescription
        : description
  if (typeof body !== 'string') {
    throw new TypeError('[next-sdk] page-agent-tool 的 description 计算结果必须是字符串')
  }
  if (!body.trim()) throw new TypeError('[next-sdk] page-agent-tool 的 description 不能为空')
  return enableExecuteJavascript === false ? body + EXECUTE_JAVASCRIPT_DISABLED_PROMPT : body
}
