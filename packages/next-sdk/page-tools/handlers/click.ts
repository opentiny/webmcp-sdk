import { clickElement } from '@page-agent/page-controller'
import { beginAction, withSettleNote } from '../utils/network'
import { REF_ACTION_LABELS, type ActionContext } from '../context'

import { getPageAgentToolConfig } from '../tool-config'
import { fastClickElement } from '../utils/fast-actions'

export async function performClick(el: HTMLElement) {
  // 若 ref 指向 shadow host，解析其内部真正的可点击元素
  let targetEl = el as HTMLElement
  if (el.shadowRoot && !(el instanceof HTMLButtonElement) && !(el instanceof HTMLAnchorElement)) {
    const innerClickable = el.shadowRoot.querySelector(
      'button, a, [role="button"], [role="link"]'
    ) as HTMLElement | null
    if (innerClickable) {
      targetEl = innerClickable
    }
  }
  if (getPageAgentToolConfig().executionMode === 'fast') fastClickElement(targetEl)
  else await clickElement(targetEl)
}

export async function handleClick(args: any, ctx: ActionContext) {
  const mode = args.responseMode ?? 'diff'
  if (args.index === undefined) return ctx.actionError(`${REF_ACTION_LABELS.click}结果: 缺少元素索引`)
  const resolved = await ctx.resolveRefOrError('click', args.index)
  if (!resolved.ok) return resolved.error
  const el = resolved.el
  const action = beginAction()
  try {
    await performClick(el)
    const settleNote = await action.settle()
    return withSettleNote(await ctx.buildBrowserStateResponse(mode), settleNote)
  } catch (error) {
    return ctx.actionError(error instanceof Error ? error.message : 'click failed')
  } finally {
    action.dispose()
  }
}
