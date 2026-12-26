import { getExecutionCoordinator } from './utils/execution-coordinator'
import type { RefMap } from './a11y-tree'
import type { PageAgentToolErrorCode, PageAgentToolErrorResult } from './context'
import { type PageAgentToolInput, type PageAgentToolRawInput } from './schema'
import { PageController } from '@page-agent/page-controller'

export const PAGE_AGENT_TOOL_CALL_EVENT = 'page-agent-tool-call'
export const PAGE_AGENT_TOOL_RESULT_EVENT = 'page-agent-tool-result'
export const PAGE_AGENT_CHAT_END_EVENT = 'page-agent-chat-end'
export const PAGE_AGENT_USER_DO_ACTION_EVENT = 'page-agent-user-do-action' // 用户执行click 等操作事件

export type PageAgentToolCallEventDetail = {
  data?: PageAgentToolRawInput
  requestId: string
}

export type PageAgentToolResultEventDetail = {
  data: {
    success: boolean
    result?: unknown
    error?: string
    errorCode?: PageAgentToolErrorCode
  }
  requestId: string
}

export type PageAgentUserDoActionEventDetail = {
  /** 当前仅支持 'click'，预留其它用户操作类型 */
  action: 'click'
  /** refMap 中命中 ev.target 的根 DOM 元素 */
  dom: HTMLElement
}

type ExecutePageAgentTool = (data: PageAgentToolInput) => Promise<unknown>

function isPageAgentToolErrorResult(
  result: unknown
): result is Pick<PageAgentToolErrorResult, 'isError' | 'error' | 'errorCode'> {
  return (
    typeof result === 'object' &&
    result !== null &&
    'isError' in result &&
    result.isError === true &&
    'error' in result &&
    typeof result.error === 'string'
  )
}

declare global {
  interface Window {
    __nextSdkPageAgentToolEventCleanup?: () => void
  }
}

function dispatchPageAgentToolResult(detail: PageAgentToolResultEventDetail) {
  window.dispatchEvent(new CustomEvent(PAGE_AGENT_TOOL_RESULT_EVENT, { detail }))
}

export interface PageAgentEventBridgeHooks {
  getRefMap: () => RefMap
  endTurn: () => void
}

export function setupPageAgentToolEventBridge(
  executePageAgentTool: ExecutePageAgentTool,
  pageController: PageController,
  hooks: PageAgentEventBridgeHooks
) {
  window.__nextSdkPageAgentToolEventCleanup?.()

  const handleToolCall = async (event: Event) => {
    const detail = (event as CustomEvent<PageAgentToolCallEventDetail>).detail
    const requestId = detail?.requestId

    if (!requestId) {
      dispatchPageAgentToolResult({
        requestId: '',
        data: {
          success: false,
          error: '缺少 requestId'
        }
      })
      return
    }

    try {
      const data = detail.data as PageAgentToolInput
      // 同页脚本可能正在 await 该事件的回复，此时入队会等待自己持有的锁。
      if (data?.action !== 'clipboard' && getExecutionCoordinator().scriptRunning) {
        const error = 'executeJavascript 正在执行，事件调用未入队，请在脚本结束后重试'
        dispatchPageAgentToolResult({
          requestId,
          data: { success: false, error, result: { isError: true, error, content: [{ type: 'text', text: error }] } }
        })
        return
      }
      const result = await executePageAgentTool(data)
      if (isPageAgentToolErrorResult(result)) {
        dispatchPageAgentToolResult({
          requestId,
          data: {
            success: false,
            error: result.error,
            ...(result.errorCode ? { errorCode: result.errorCode } : {}),
            result
          }
        })
        return
      }
      dispatchPageAgentToolResult({
        requestId,
        data: {
          success: true,
          result
        }
      })
    } catch (error) {
      dispatchPageAgentToolResult({
        requestId,
        data: {
          success: false,
          error: error instanceof Error ? error.message : String(error)
        }
      })
    }
  }

  // 聊天单轮回复结束事件：仅清空 Diff 基线（下轮返回 full），保持 rev 递增与 #ref 跨轮不复用，并移除遮罩
  const handleChatEnd = async () => {
    hooks.endTurn()
    try {
      await pageController.hideMask()
    } catch (error) {}
  }

  const handleUserDoAction = async (ev: MouseEvent) => {
    // @ts-ignore
    if (ev.isTrusted && pageController.mask.shown) {
      // 通过ev.target找到 refMap 对应的元素
      const target = ev.target as HTMLElement
      const refMap = hooks.getRefMap()
      const targetParent = Array.from(refMap.values()).find((el) => el.contains(target)) as HTMLElement | undefined

      if (targetParent) {
        const detail: PageAgentUserDoActionEventDetail = {
          action: 'click',
          dom: targetParent
        }
        window.dispatchEvent(new CustomEvent(PAGE_AGENT_USER_DO_ACTION_EVENT, { detail }))
      }
    }
  }

  window.addEventListener(PAGE_AGENT_TOOL_CALL_EVENT, handleToolCall)
  window.addEventListener(PAGE_AGENT_CHAT_END_EVENT, handleChatEnd)
  window.addEventListener('click', handleUserDoAction, true)

  window.__nextSdkPageAgentToolEventCleanup = () => {
    window.removeEventListener(PAGE_AGENT_TOOL_CALL_EVENT, handleToolCall)
    window.removeEventListener(PAGE_AGENT_CHAT_END_EVENT, handleChatEnd)
    window.removeEventListener('click', handleUserDoAction, true)
    window.__nextSdkPageAgentToolEventCleanup = undefined
  }
}
