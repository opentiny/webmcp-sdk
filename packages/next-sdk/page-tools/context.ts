import type { PageController } from '@page-agent/page-controller'
import type { SnapshotKind } from './page-state-cache'
import type { RefMap, RefAllocator } from './a11y-tree'
import type { BatchStepAction } from './schema'
import type { DetectedDialog } from './utils/dom'
import type { beginAction } from './utils/network'

export const REF_NOT_PRESENTED_ERROR_CODE = 'REF_NOT_PRESENTED' as const
export const SESSION_RESET_ERROR_CODE = 'SESSION_RESET' as const

export const INVALID_BATCH_INPUT_ERROR_CODE = 'INVALID_BATCH_INPUT' as const
export const STALE_BATCH_CONTEXT_ERROR_CODE = 'STALE_BATCH_CONTEXT' as const
export const STEP_EXPECTATION_MISMATCH_ERROR_CODE = 'STEP_EXPECTATION_MISMATCH' as const
export const BATCH_INTERRUPTED_ERROR_CODE = 'BATCH_INTERRUPTED' as const
export const BATCH_TIMEOUT_ERROR_CODE = 'BATCH_TIMEOUT' as const

export type PageAgentToolErrorCode =
  | typeof REF_NOT_PRESENTED_ERROR_CODE
  | typeof SESSION_RESET_ERROR_CODE
  | typeof INVALID_BATCH_INPUT_ERROR_CODE
  | typeof STALE_BATCH_CONTEXT_ERROR_CODE
  | typeof STEP_EXPECTATION_MISMATCH_ERROR_CODE
  | typeof BATCH_INTERRUPTED_ERROR_CODE
  | typeof BATCH_TIMEOUT_ERROR_CODE

export type BrowserStateResponseMode = 'full' | 'diff' | 'both'

/** 依赖 #ref 索引的交互动作中文名称映射（统一供失效编号报错与异常兜底复用） */
export const REF_ACTION_LABELS = {
  click: '点击',
  fill: '填写',
  select: '选择',
  hover: '悬浮',
  scroll: '滚动'
} as const

export type RefActionName = keyof typeof REF_ACTION_LABELS

/** 指针/输入类 DOM 交互动作集合（执行抛错时附带最新整页状态恢复上下文；由 REF_ACTION_LABELS 派生，排除 scroll） */
export type PointerInputActionName = Exclude<RefActionName, 'scroll'>

const POINTER_INPUT_ACTIONS = new Set<string>(Object.keys(REF_ACTION_LABELS).filter((k) => k !== 'scroll'))

export function isPointerInputAction(action: string): action is PointerInputActionName {
  return POINTER_INPUT_ACTIONS.has(action)
}

export type ResolvedRefElement = { ok: true; el: HTMLElement } | { ok: false; error: PageAgentToolErrorResult }

export type PageAgentToolContentResult = {
  content: Array<{ type: 'text'; text: string }>
}

export type PageAgentToolErrorResult = PageAgentToolContentResult & {
  isError: true
  error: string
  errorCode?: PageAgentToolErrorCode
}

/** browserState / 交互动作返回的状态 JSON 结构（供宿主上下文管理与工具层反序列化使用） */
export interface BrowserStateSnapshot {
  kind: SnapshotKind
  url: string
  title: string
  rev: number
  baseRev?: number
  content: string
  sessionId?: string
  /** Latest bounded settle still has pending requests or visible loading indicators. */
  waitResult?: string
  batch?: BatchExecutionSummary
  dialogs?: DetectedDialog[]
  validationErrors?: string[]
  tooltips?: string[]
}

/** 将额外字段合并进 browserState JSON，保持整段可反序列化 */
export function withStateFields(stateText: string, extra: Record<string, unknown>): string {
  try {
    const state = JSON.parse(stateText) as Record<string, unknown>
    return JSON.stringify({ ...state, ...extra })
  } catch {
    return JSON.stringify({ ...extra, raw: stateText })
  }
}

/** 按错误码构建统一的轻量结构化错误响应（不附带整页树） */
export function createCodedErrorResult(
  errorCode: PageAgentToolErrorCode,
  message: string,
  extraPayload: Record<string, unknown> = {}
): PageAgentToolErrorResult {
  return {
    isError: true,
    errorCode,
    error: message,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          errorCode,
          error: message,
          ...extraPayload
        })
      }
    ]
  }
}

/** 构建统一的过期/不存在 #ref 错误响应（不自动附带整页树，交由调用方按需拉取 full） */
export function createStaleRefErrorResult(
  action: RefActionName,
  index: number,
  url: string,
  rev: number
): PageAgentToolErrorResult {
  const actionLabel = REF_ACTION_LABELS[action]
  const message = `${actionLabel}未执行 [${REF_NOT_PRESENTED_ERROR_CODE}]: ref 索引 #${index} 不在最新页面快照中（元素可能已移除，或尚未获取快照）`
  return createCodedErrorResult(REF_NOT_PRESENTED_ERROR_CODE, message, { index, url, rev })
}

/** 构建单轮结束/会话重置拦截过期续体的错误响应 */
export function createSessionResetErrorResult(url: string): PageAgentToolErrorResult {
  const message = `当前对话轮次已结束或会话已重置 [${SESSION_RESET_ERROR_CODE}]: 前序未完成操作的状态回写已忽略（若 DOM 操作已触发可能已生效），本次没有返回页面状态`
  return createCodedErrorResult(SESSION_RESET_ERROR_CODE, message, { url })
}

export async function createActionErrorResult(
  message: string,
  buildBrowserStateResponse: ActionContext['buildBrowserStateResponse']
): Promise<PageAgentToolErrorResult> {
  try {
    const browserState = await buildBrowserStateResponse('full')
    return {
      isError: true,
      error: message,
      content: [{ type: 'text', text: withStateFields(browserState.content[0].text, { error: message }) }]
    }
  } catch (error) {
    return {
      isError: true,
      error: message,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: message,
            stateError: error instanceof Error ? error.message : String(error)
          })
        }
      ]
    }
  }
}

export interface ActionContext {
  presentationSources?: WeakMap<Element, Element>
  indicateTarget?: (el: HTMLElement) => void
  isStale?: () => boolean
  getSessionId?: () => string
  getCurrentRev?: () => number
  getRef?: (index: number) => HTMLElement | undefined
  /** 页面离开时中止。旧页面从往返缓存（bfcache）恢复后会继续执行，每次等待之后、操作页面之前都要检查 */
  signal: AbortSignal
  /** 本次调用登记的动作，由 handler 在 beginAction() 时写入；页面离开时据此说明动作进度 */
  currentAction?: ReturnType<typeof beginAction>
  pageController: PageController
  refAllocator: RefAllocator
  setRefMap: (map: RefMap) => void
  buildBrowserStateResponse: (
    mode?: BrowserStateResponseMode
  ) => Promise<{ content: Array<{ type: 'text'; text: string }> }>
  /** 解析活跃目标元素，若编号不在最新快照或元素已脱离文档则统一返回 REF_NOT_PRESENTED 错误 */
  resolveRefOrError: (action: RefActionName, index: number) => Promise<ResolvedRefElement>
  errContent: (msg: string) => Promise<{ content: Array<{ type: 'text'; text: string }> }>
  actionError: (msg: string) => Promise<PageAgentToolErrorResult>
}

export type BatchStatus = 'completed' | 'partial' | 'cancelled' | 'timeout'
export type BatchStepStatus = 'succeeded' | 'failed' | 'interrupted' | 'skipped'
export interface BatchStepReport {
  id: string
  action: BatchStepAction
  index?: number
  status: BatchStepStatus
  elapsedMs: number
  errorCode?: string
  message?: string
  waitResult?: string
  scrollResult?: string
}
export interface BatchExecutionSummary {
  batchId: string
  status: BatchStatus
  totalSteps: number
  completedCount: number
  elapsedMs: number
  interruptedReason?:
    | 'dialog_opened'
    | 'validation_error'
    | 'url_changed'
    | 'navigation_pending'
    | 'session_reset'
    | 'timeout'
    | 'step_failed'
  failedStep?: BatchStepReport
  steps: BatchStepReport[]
  remainingStepIds: string[]
}

/** Keep the snapshot and batch on errors, including event-bridge failures. */
export function createBatchOutcomeResult(
  state: PageAgentToolContentResult,
  batch: BatchExecutionSummary,
  errorCode?: PageAgentToolErrorCode
) {
  const error = `批量操作${batch.status}（${batch.completedCount}/${batch.totalSteps}）`
  state.content[0].text = withStateFields(state.content[0].text, {
    batch,
    ...(batch.status !== 'completed' ? { error, ...(errorCode ? { errorCode } : {}) } : {})
  })
  return batch.status === 'completed'
    ? state
    : { ...state, isError: true as const, error, ...(errorCode ? { errorCode } : {}) }
}
