import {
  createBatchOutcomeResult,
  createCodedErrorResult,
  type ActionContext,
  type BatchExecutionSummary,
  type BatchStepReport,
  type PageAgentToolErrorCode
} from '../context'
import type { PageAgentToolInput } from '../schema'
import { getPageAgentToolConfig } from '../tool-config'
import { inspectPresentedRefSemantics } from '../a11y/vnode'
import { buildSensitiveTreeContext } from '../a11y/sensitive'
import { resolveElementList } from '../a11y/build'
import { assertActionable } from '../utils/fast-actions'
import { beginAction, withSettleNote } from '../utils/network'
import { displayUrl } from '../utils/url'
import { observeBatchInterruptions } from '../utils/batch-interruptions'
import { performClick } from './click'
import { performFill } from './fill'
import { performSelect } from './select'
import { performHover } from './hover'
import { performScroll } from './scroll'

export function batchDeadline(args: PageAgentToolInput, startedAt: number) {
  return Math.min(startedAt + (args.timeoutMs ?? 20_000), args.dispatchDeadlineMs ?? Infinity)
}

/** Called inside the page lock, before masks, observers, tracking or other DOM work. */
export function validateBatchContext(args: PageAgentToolInput, ctx: ActionContext, startedAt: number) {
  const steps = args.steps!
  const deadlineMs = batchDeadline(args, startedAt)
  const preError = (code: PageAgentToolErrorCode, error: string) =>
    createCodedErrorResult(code, error, {
      url: location.href,
      rev: ctx.getCurrentRev!(),
      sessionId: ctx.getSessionId!()
    })
  if (steps.length > getPageAgentToolConfig().maxStepsPerBatch)
    return preError('INVALID_BATCH_INPUT', '批次超过当前步骤限额')
  if (
    (args.sessionId !== undefined && args.sessionId !== ctx.getSessionId!()) ||
    (args.expectedRev !== undefined && args.expectedRev !== ctx.getCurrentRev!())
  )
    return preError('STALE_BATCH_CONTEXT', '批次会话或版本已过期，未执行')
  if (Date.now() >= deadlineMs) return preError('BATCH_TIMEOUT', '批次排队已超时')

  return undefined
}

export async function handleBatch(args: PageAgentToolInput, ctx: ActionContext, startedAt: number) {
  const steps = args.steps!
  const deadlineMs = batchDeadline(args, startedAt)
  const ids = steps.map((step, i) => step.id ?? `s${i + 1}`)
  const summary: BatchExecutionSummary = {
    batchId: args.batchId ?? `batch-${startedAt}`,
    status: 'completed',
    totalSteps: steps.length,
    completedCount: 0,
    elapsedMs: 0,
    steps: [],
    remainingStepIds: []
  }
  const startUrl = location.href
  const monitor = observeBatchInterruptions(args.stopOnValidationError !== false)
  let errorCode: PageAgentToolErrorCode | undefined
  let pendingNavigation = () => false
  const checkpoint = (poll = false): BatchExecutionSummary['interruptedReason'] => {
    if (ctx.isStale!()) return 'session_reset'
    if (Date.now() >= deadlineMs) return 'timeout'
    if (location.href !== startUrl) return 'url_changed'
    if (pendingNavigation()) return 'navigation_pending'
    return poll ? monitor.current() : monitor.check()
  }
  const interrupt = (reason: NonNullable<BatchExecutionSummary['interruptedReason']>) => {
    // Preserve the first terminal outcome. Session cancellation always supersedes it,
    // because publishing into a new session is forbidden even after an earlier failure.
    if (summary.status !== 'completed' && reason !== 'session_reset') return
    summary.interruptedReason = reason
    summary.status = reason === 'session_reset' ? 'cancelled' : reason === 'timeout' ? 'timeout' : 'partial'
    errorCode =
      reason === 'session_reset' ? 'SESSION_RESET' : reason === 'timeout' ? 'BATCH_TIMEOUT' : 'BATCH_INTERRUPTED'
  }
  const scopeOptions = {
    deadlineMs,
    waitForNavigation: false,
    abandonMs: Math.max(10_000, deadlineMs - Date.now() + 5000),
    isCancelled: () => Boolean(checkpoint(true))
  }
  // Root scope spans the entire batch so endOnly never loses earlier requests.
  const rootScope = (ctx.currentAction = beginAction(scopeOptions))
  pendingNavigation = () => Boolean(rootScope.observed().leavingTo)
  let lastWasFullSettle = false
  let waitResult: string | undefined
  try {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]
      const before = checkpoint()
      if (before) {
        interrupt(before)
        break
      }
      const began = Date.now()
      const report: BatchStepReport = {
        id: ids[i],
        action: step.action,
        ...(step.index !== undefined ? { index: step.index } : {}),
        status: 'succeeded',
        elapsedMs: 0
      }
      let dispatched = false
      const markDispatched = () => {
        if (!dispatched) {
          dispatched = true
          summary.completedCount++
        }
      }
      try {
        const el = step.index === undefined ? undefined : ctx.getRef!(step.index)
        if (step.index !== undefined && (!el || !el.isConnected)) {
          errorCode = 'REF_NOT_PRESENTED'
          throw new Error('目标失效')
        }
        if (el) {
          if (step.action !== 'hover' && step.action !== 'scroll') assertActionable(el)
          if (step.expect) {
            const config = getPageAgentToolConfig().a11yConfig
            const whitelistSet = resolveElementList(config.whitelist, document.body)
            const semantics = inspectPresentedRefSemantics(
              el,
              {
                config,
                whitelistSet,
                sensitiveCtx: buildSensitiveTreeContext(document.documentElement)
              },
              ctx.presentationSources?.get(el)
            )
            if (
              (step.expect.role && step.expect.role.toLowerCase() !== semantics.role.toLowerCase()) ||
              (step.expect.name && !semantics.name.toLowerCase().includes(step.expect.name.trim().toLowerCase()))
            ) {
              errorCode = 'STEP_EXPECTATION_MISMATCH'
              throw new Error('角色或名称与预期不符')
            }
          }
          ctx.indicateTarget?.(el)
        }
        // These primitives never publish a snapshot or advance rev.
        switch (step.action) {
          case 'fill':
            await performFill(el!, step, ctx.signal)
            break
          case 'click':
            await performClick(el!, ctx.signal, markDispatched)
            break
          case 'select':
            await performSelect(el!, step, ctx.signal)
            break
          case 'hover':
            ctx.signal?.throwIfAborted()
            await performHover(el!)
            break
          case 'scroll': {
            const result = await performScroll(
              step,
              ctx,
              async () => undefined,
              deadlineMs,
              () => {
                const reason = checkpoint(true)
                if (reason) {
                  interrupt(reason)
                  throw new Error('批次中断')
                }
              },
              markDispatched
            )
            if ('content' in result) throw new Error('滚动失败')
            // Container descriptions may contain page text; batch receipts use a fixed summary.
            report.scrollResult = '已执行滚动'
            break
          }
        }
        // DOM dispatch has completed, even if its ensuing wait is interrupted.
        markDispatched()
        let reason = summary.interruptedReason ?? checkpoint()
        if (reason) interrupt(reason)
        if (!reason) {
          const ready = step.settle === 'ready'
          const full = ready || step.settle === 'after' || (step.settle !== 'none' && args.settlePolicy === 'each')
          const light =
            step.settle !== 'none' && !full && (args.settlePolicy ?? 'smart') === 'smart' && step.action !== 'fill'
          lastWasFullSettle = full
          if (full || light) {
            waitResult = await rootScope.wait(ready ? { waitForReady: true } : light ? { settleTime: 60 } : {})
            if (waitResult) report.waitResult = waitResult
          } else await new Promise<void>((resolve) => setTimeout(resolve, 0))
          reason = checkpoint()
          if (reason) interrupt(reason)
          // A dependency barrier must never continue if waiting produced a pending-activity note.
          else if (ready && waitResult) interrupt('step_failed')
        }
        if (summary.status !== 'completed') report.status = 'interrupted'
      } catch {
        // Do not echo exception text: component handlers may include input secrets.
        const reason = checkpoint()
        if (reason && (reason === 'session_reset' || (!errorCode && summary.status === 'completed'))) interrupt(reason)
        if (summary.status === 'completed') {
          summary.status = 'partial'
          summary.interruptedReason = 'step_failed'
        }
        report.status = dispatched ? 'interrupted' : 'failed'
        report.message = errorCode === 'STEP_EXPECTATION_MISMATCH' ? '角色或名称与预期不符' : '步骤执行失败'
        report.errorCode = errorCode
        if (!dispatched) summary.failedStep = report
      } finally {
        report.elapsedMs = Date.now() - began
        summary.steps.push(report)
      }
      if (summary.status !== 'completed') break
    }
    if (summary.status === 'completed' && !lastWasFullSettle) {
      try {
        waitResult = await rootScope.wait()
      } catch {
        // 页面可能在末步后卸载 body。已派发的动作仍须返回逐步回执。
        interrupt(checkpoint() ?? 'step_failed')
      }
    }
    // Final guard is synchronous with snapshot publication; cancellation never touches a new cache.
    const reason = checkpoint()
    if (reason) interrupt(reason)
    summary.remainingStepIds = ids.slice(summary.steps.length)
    summary.elapsedMs = Date.now() - startedAt
    if (summary.status === 'cancelled') {
      return createCodedErrorResult('SESSION_RESET', '批次因会话重置或轮次结束而取消', {
        url: location.href,
        batch: summary
      })
    }
    if (summary.interruptedReason === 'navigation_pending') {
      const target = rootScope.observed().leavingTo
      waitResult = target
        ? `期间页面发起了到 ${displayUrl(target)} 的整页跳转或下载，页面尚未切换；未执行剩余步骤`
        : '期间观察到整页跳转；未执行剩余步骤'
    }
    const feedback = rootScope.feedback(waitResult)
    let state
    try {
      state = await ctx.buildBrowserStateResponse(summary.status === 'completed' ? args.responseMode : 'full')
    } catch {
      if (ctx.isStale!()) interrupt('session_reset')
      if (summary.status === 'completed') summary.status = 'partial'
      return createCodedErrorResult(errorCode ?? 'BATCH_INTERRUPTED', '批末快照不可用', {
        url: location.href,
        snapshotUnavailable: true,
        batch: summary
      })
    }
    // Also guard the continuation after the asynchronous state wrapper.
    if (ctx.isStale!()) {
      interrupt('session_reset')
      return createCodedErrorResult('SESSION_RESET', '批次因会话重置或轮次结束而取消', {
        url: location.href,
        batch: summary
      })
    }
    return createBatchOutcomeResult(withSettleNote(state, feedback), summary, errorCode)
  } finally {
    monitor.dispose()
    rootScope.dispose()
  }
}
