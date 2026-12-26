import { isDisabledControl, isInShadowDom } from '../utils/dom'
import { listSelectableOptions, optionLabel } from '../a11y/utils'
import { isSensitiveField, maskSensitiveText } from '../a11y/sensitive'
import { beginAction, withSettleNote } from '../utils/network'
import { REF_ACTION_LABELS, type ActionContext } from '../context'

import { getPageAgentToolConfig } from '../tool-config'
import { fastSelectOptionElement } from '../utils/fast-actions'

export async function performSelect(el: HTMLElement, args: any, signal?: AbortSignal) {
  // 若 ref 指向 shadow host，解析其内部真正的 <select>（与 fill 一致）
  let targetSelect: HTMLSelectElement | null = null
  // 按 tagName 判断：同源 iframe 内的元素属于另一个 realm，instanceof HTMLSelectElement 为 false
  if (el.tagName === 'SELECT') {
    targetSelect = el as HTMLSelectElement
  } else {
    const innerSelect =
      el.querySelector('select') ?? (el.shadowRoot?.querySelector('select') as HTMLSelectElement | null)
    if (innerSelect) {
      targetSelect = innerSelect
    }
  }

  if (!targetSelect) {
    throw new Error(`${REF_ACTION_LABELS.select}结果: 无法选择元素 ${args.index}，未找到对应的 <select> 元素`)
  }

  if (isDisabledControl(targetSelect)) {
    const subject = targetSelect === el ? `元素 ${args.index}` : `元素 ${args.index} 内的 <select>`
    throw new Error(`${REF_ACTION_LABELS.select}结果: ${subject} 已禁用，不能选择`)
  }

  const sensitive = isSensitiveField(targetSelect)
  const match = matchOption(targetSelect, args.text, sensitive)
  if ('error' in match) {
    throw new Error(`${REF_ACTION_LABELS.select}结果: 元素 ${args.index} ${match.error}`)
  }
  if (match.option.disabled || match.option.parentElement?.matches('optgroup[disabled]')) {
    const label = sensitive ? maskSensitiveText(optionLabel(match.option)) : optionLabel(match.option)
    throw new Error(`${REF_ACTION_LABELS.select}结果: 元素 ${args.index} 的选项「${label}」已禁用，不能选择`)
  }

  signal?.throwIfAborted()
  if (getPageAgentToolConfig().executionMode === 'fast') {
    fastSelectOptionElement(targetSelect, match.option)
    return
  }
  match.option.selected = true
  // 与用户操作一致：input 为 composed，change 只在 shadow DOM 内需要穿透到宿主外的监听者时设为 composed
  targetSelect.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  targetSelect.dispatchEvent(new Event('change', { bubbles: true, composed: isInShadowDom(targetSelect) }))
}

export async function handleSelect(args: any, ctx: ActionContext) {
  const mode = args.responseMode ?? 'diff'
  if (args.index === undefined || typeof args.text !== 'string')
    return ctx.actionError(`${REF_ACTION_LABELS.select}结果: 缺少元素索引或文本内容`)
  const resolved = await ctx.resolveRefOrError('select', args.index)
  if (!resolved.ok) return resolved.error
  const el = resolved.el
  ctx.signal.throwIfAborted()
  const action = (ctx.currentAction = beginAction({ isCancelled: () => ctx.signal.aborted }))
  try {
    await performSelect(el, args, ctx.signal)
    ctx.signal.throwIfAborted()
    const settleNote = await action.settle()
    ctx.signal.throwIfAborted()
    return withSettleNote(await ctx.buildBrowserStateResponse(mode), settleNote)
  } catch (error) {
    return ctx.actionError(error instanceof Error ? error.message : 'select failed')
  } finally {
    action.dispose()
  }
}

const MAX_LISTED_OPTIONS = 50

/** 敏感下拉框只列出打码后的选项文字，不列 value */
function describeOptions(options: HTMLOptionElement[], sensitive: boolean): string {
  const shown = options.slice(0, MAX_LISTED_OPTIONS).map((o) => {
    const label = optionLabel(o)
    if (sensitive) return maskSensitiveText(label)
    return o.value === label ? label : `${label}（value=${o.value}）`
  })
  const more = options.length > MAX_LISTED_OPTIONS ? `…共 ${options.length} 个` : ''
  return shown.join('、') + more
}

/** 文字与 value 都相同的选项只保留第一个 */
function distinctOptions(options: HTMLOptionElement[]): HTMLOptionElement[] {
  const seen = new Set<string>()
  return options.filter((o) => {
    const key = `${optionLabel(o)}\u0000${o.value}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * 按选项文字（空白折叠）→ value → 不区分大小写的选项文字依次匹配。
 * 快照列出的是选项文字，所以文字优先；文字与另一个选项的 value 相同时不会误选。
 * 某一轮命中多个选项时，若其中恰好一个的 value 等于输入，选中它。
 */
function matchOption(
  select: HTMLSelectElement,
  text: string,
  sensitive: boolean
): { option: HTMLOptionElement } | { error: string } {
  const options = listSelectableOptions(select)
  const wanted = text.replace(/\s+/g, ' ').trim()
  const passes: Array<(o: HTMLOptionElement) => boolean> = [
    (o) => optionLabel(o) === wanted,
    (o) => o.value === text,
    (o) => optionLabel(o).toLowerCase() === wanted.toLowerCase()
  ]
  const masked = sensitive ? '（含数字的部分已打码）' : ''
  for (const pass of passes) {
    const matched = distinctOptions(options.filter(pass))
    if (matched.length === 1) return { option: matched[0] }
    if (matched.length > 1) {
      const byValue = matched.filter((o) => o.value === text)
      if (byValue.length === 1) return { option: byValue[0] }
      return {
        error: `中有 ${matched.length} 个选项与「${text}」匹配，未选择${masked}：${describeOptions(matched, sensitive)}`
      }
    }
  }
  return { error: `中没有与「${text}」匹配的选项。可选项${masked}：${describeOptions(options, sensitive)}` }
}
