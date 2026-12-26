import { inputTextElement } from '@page-agent/page-controller'
import { dispatchComposedEvents, isDisabledControl, isInShadowDom } from '../utils/dom'
import { beginAction, withSettleNote } from '../utils/network'
import { REF_ACTION_LABELS, type ActionContext } from '../context'

import { getPageAgentToolConfig } from '../tool-config'
import { fastFillElement } from '../utils/fast-actions'

// 按 tagName 判断：同源 iframe 内的元素属于另一个 realm，instanceof HTMLInputElement 为 false
const isInput = (el: Element): el is HTMLInputElement => el.tagName === 'INPUT'
const isTextArea = (el: Element): el is HTMLTextAreaElement => el.tagName === 'TEXTAREA'

export async function performFill(el: HTMLElement, args: any, signal?: AbortSignal) {
  let targetEl = el
  if (!isInput(targetEl) && !isTextArea(targetEl)) {
    // querySelector 不穿透 shadow boundary，对 shadow host 补查其 shadowRoot
    const innerInput =
      el.querySelector('input, textarea') ?? (el.shadowRoot?.querySelector('input, textarea') as HTMLElement | null)
    if (innerInput) {
      targetEl = innerInput as HTMLElement
    }
  }

  // 编号可能指向容器（如滚动面板），上面会解析到其中的输入框；底层写入函数不检查禁用状态
  if (isDisabledControl(targetEl)) {
    const subject = targetEl === el ? `元素 ${args.index} ` : `元素 ${args.index} 内的输入控件`
    throw new Error(`${REF_ACTION_LABELS.fill}结果: ${subject}已禁用，不能填写`)
  }

  signal?.throwIfAborted()
  if (getPageAgentToolConfig().executionMode === 'fast') {
    fastFillElement(targetEl, args.text)
    return
  }
  if (isInput(targetEl) && targetEl.readOnly) {
    targetEl.value = args.text
    // composed:true 确保事件穿透 shadow boundary，事件委托框架可捕获
    dispatchComposedEvents(targetEl, 'input', 'change', 'blur')
  } else {
    // 优先尝试标准方式（支持 contenteditable、普通 input/textarea）
    let fillSuccess = false
    const isTextField = isInput(targetEl) || isTextArea(targetEl)
    try {
      await inputTextElement(targetEl, args.text, { signal })
      signal?.throwIfAborted()
      fillSuccess = true
      if (isTextField) {
        // inputTextElement 对 input/textarea 只派发 input 并保持焦点。Knockout 的 value 绑定、Vue 的 v-model.lazy
        // 在 change 时才写回模型，失焦校验在 blur 时才执行；按用户输入后离开输入框的顺序补发 change 再失焦。
        // 该 input 不带 composed，shadow DOM 内先补发 composed 的 input，外层委托监听器才能按 input → change → blur 收到。
        dispatchComposedEvents(targetEl, ...(isInShadowDom(targetEl) ? ['input'] : []), 'change')
        targetEl.blur()
      }
    } catch (fillErr) {
      // 页面离开导致的中止不能进入下面的降级写值
      signal?.throwIfAborted()
      // inputTextElement 失败时（如 Angular/React 组件包装的密码框），
      // 降级使用原生 input value 描述符触发框架变更检测
      // 取元素所在 realm 的原生 HTMLInputElement / HTMLTextAreaElement 原型上的 setter：
      // 不用 instanceof（iframe 内是另一个 realm），也不取直接原型（继承原生输入框的自定义元素的原型上没有 value）
      const view = targetEl.ownerDocument.defaultView as (Window & typeof globalThis) | null
      const nativeCtor = isTextArea(targetEl) ? view?.HTMLTextAreaElement : view?.HTMLInputElement
      const nativeInputValueSetter =
        isTextField && nativeCtor ? Object.getOwnPropertyDescriptor(nativeCtor.prototype, 'value')?.set : undefined
      if (nativeInputValueSetter && isTextField) {
        nativeInputValueSetter.call(targetEl, args.text)
        // 发送完整事件序列，触发 Angular ngModel / React 合成事件的变更检测
        targetEl.dispatchEvent(new Event('focus', { bubbles: true, composed: true }))
        targetEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
        targetEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
        targetEl.dispatchEvent(new Event('blur', { bubbles: true, composed: true }))
        fillSuccess = true
      }
    }
    if (!fillSuccess) {
      throw new Error(
        `${REF_ACTION_LABELS.fill}结果: 无法填写元素 ${args.index}，元素不是 input、textarea 或 contenteditable`
      )
    }
    // shadow DOM 内的 contenteditable：inputTextElement 派发的合成事件 composed:false，
    // 补发 composed:true 事件确保事件委托框架（如 React）能收到。
    // input / textarea 在上方两条路径都已按 input → change → blur 派发 composed 事件，不再补发。
    if (!isTextField && isInShadowDom(targetEl)) {
      dispatchComposedEvents(targetEl, 'input', 'change')
    }
  }
}

export async function handleFill(args: any, ctx: ActionContext) {
  const mode = args.responseMode ?? 'diff'
  if (args.index === undefined || typeof args.text !== 'string')
    return ctx.actionError(`${REF_ACTION_LABELS.fill}结果: 缺少元素索引或文本内容`)
  const resolved = await ctx.resolveRefOrError('fill', args.index)
  if (!resolved.ok) return resolved.error
  const el = resolved.el
  ctx.signal.throwIfAborted()
  const action = (ctx.currentAction = beginAction({ isCancelled: () => ctx.signal.aborted }))
  try {
    await performFill(el, args, ctx.signal)
    ctx.signal.throwIfAborted()
    const settleNote = await action.settle()
    ctx.signal.throwIfAborted()
    return withSettleNote(await ctx.buildBrowserStateResponse(mode), settleNote)
  } catch (error) {
    return ctx.actionError(error instanceof Error ? error.message : 'fill failed')
  } finally {
    action.dispose()
  }
}
