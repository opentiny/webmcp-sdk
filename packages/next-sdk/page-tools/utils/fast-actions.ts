import { isEditingHost } from '../a11y/config'
import { composedParent, dispatchComposedEvents, isDisabledControl } from './dom'
import { pageElementFromPoint } from './scroll'

export function assertActionable(el: HTMLElement): void {
  if (!el.isConnected) throw new Error('目标元素已移除')
  if (isDisabledControl(el)) throw new Error('目标元素已禁用')
}

function indicate(el: HTMLElement) {
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  const rect = el.getBoundingClientRect()
  const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  window.dispatchEvent(new CustomEvent('PageAgent::MovePointerTo', { detail: point }))
  return point
}

export function fastClickElement(el: HTMLElement): void {
  assertActionable(el)
  const { x, y } = indicate(el)
  let hit =
    typeof document.elementsFromPoint === 'function'
      ? pageElementFromPoint(x, y)
      : (document.elementFromPoint?.(x, y) ?? null)
  // elementsFromPoint on a ShadowRoot resolves the actual internal click target.
  for (
    let next = hit?.shadowRoot?.elementFromPoint?.(x, y);
    next && next !== hit;
    next = hit?.shadowRoot?.elementFromPoint?.(x, y)
  )
    hit = next
  const path: HTMLElement[] = []
  for (let cur: Element | null = hit; cur; cur = composedParent(cur)) {
    if (cur instanceof HTMLElement) path.push(cur)
    if (cur === el) break
  }
  const inside = path.includes(el)
  const target = inside && hit instanceof HTMLElement ? hit : el
  const focusPath = inside ? path : [el]
  const enterPath: HTMLElement[] = []
  for (let cur: Element | null = target; cur; cur = composedParent(cur)) {
    if (cur instanceof HTMLElement) enterPath.unshift(cur)
  }
  assertActionable(target)
  const opts = {
    view: el.ownerDocument.defaultView!,
    clientX: x,
    clientY: y,
    composed: true,
    bubbles: true,
    cancelable: true
  }
  const pointer = (node: HTMLElement, type: string, extra = {}) =>
    node.dispatchEvent(
      new (typeof PointerEvent === 'function' ? PointerEvent : MouseEvent)(type, { ...opts, ...extra })
    )
  const mouse = (node: HTMLElement, type: string, extra = {}) =>
    node.dispatchEvent(new MouseEvent(type, { ...opts, ...extra }))
  pointer(target, 'pointerover')
  for (const node of enterPath) pointer(node, 'pointerenter', { bubbles: false, cancelable: false, composed: false })
  mouse(target, 'mouseover')
  for (const node of enterPath) mouse(node, 'mouseenter', { bubbles: false, cancelable: false, composed: false })
  pointer(target, 'pointerdown', { button: 0, buttons: 1 })
  const focusAllowed = mouse(target, 'mousedown', { button: 0, buttons: 1 })
  const focusTarget = focusPath.find(
    (node) => node.matches('button, a[href], input, select, textarea, [contenteditable="true"]') || node.tabIndex >= 0
  )
  if (focusAllowed && focusTarget?.isConnected && !isDisabledControl(focusTarget))
    focusTarget.focus({ preventScroll: true })
  pointer(target, 'pointerup', { button: 0, buttons: 0 })
  mouse(target, 'mouseup', { button: 0, buttons: 0 })
  assertActionable(target)
  window.dispatchEvent(new CustomEvent('PageAgent::ClickPointer'))
  target.click()
}

export function fastFillElement(el: HTMLElement, text: string): void {
  assertActionable(el)
  indicate(el)
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    // Preserve the SDK's existing readonly write contract (including readonly textarea).
    if (el.readOnly) {
      el.value = text
      dispatchComposedEvents(el, 'input', 'change', 'blur')
      return
    }
    el.focus({ preventScroll: true })
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text)
    const event =
      typeof InputEvent === 'function'
        ? new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text })
        : new Event('input', { bubbles: true, composed: true })
    el.dispatchEvent(event)
  } else if (isEditingHost(el)) {
    el.focus({ preventScroll: true })
    const selection = el.ownerDocument.getSelection()
    selection?.selectAllChildren(el)
    let composedInput = false
    const onInput = (event: Event) => {
      composedInput ||= event.composed
    }
    el.addEventListener('input', onInput)
    let inserted = false
    try {
      inserted = el.ownerDocument.execCommand?.('insertText', false, text) ?? false
    } catch {
      /* Unsupported editing commands fall back to plain text replacement. */
    } finally {
      el.removeEventListener('input', onInput)
    }
    if (!inserted) el.textContent = text
    if (!composedInput) dispatchComposedEvents(el, 'input')
  } else {
    throw new Error('元素不是 input、textarea 或 contenteditable')
  }
  dispatchComposedEvents(el, 'change')
  el.blur()
}

export function fastSelectOptionElement(el: HTMLSelectElement, text: string): void {
  assertActionable(el)
  const options = Array.from(el.options).filter((option) => !option.disabled && !option.closest('optgroup[disabled]'))
  const option =
    options.find((o) => o.text === text) ??
    options.find((o) => o.text.trim() === text.trim()) ??
    options.find((o) => o.value === text)
  if (!option) throw new Error('未找到可用的选项')
  indicate(el)
  el.focus({ preventScroll: true })
  el.value = option.value
  option.selected = true
  dispatchComposedEvents(el, 'input', 'change')
  el.blur()
}
