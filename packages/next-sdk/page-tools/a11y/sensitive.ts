/**
 * a11y/sensitive.ts
 *
 * 敏感表单字段判定与脱敏文本采集辅助（仅供 page-tools 内部模块引用，不从 a11y-tree.ts 或包入口导出）。
 */

import { isHidden } from './visibility'

export const REDACTED_VALUE = '[已脱敏]'

const ASCII_WHITESPACE_RE = /[\t\n\f\r ]+/
const SENSITIVE_CONTROL_SELECTOR = 'input, textarea, select'

/** WHATWG HTML 规范中密码、验证码、银行卡相关的 autofill 字段名 */
const SENSITIVE_AUTOCOMPLETE_TOKENS = new Set([
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'cc-csc',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year'
])

/** 会通过属性通道回显敏感原值的属性名（统一小写比对） */
export const SENSITIVE_EXPOSED_ATTRIBUTES = new Set(['value', 'aria-valuenow', 'aria-valuetext'])

export interface SensitiveTreeContext {
  sensitiveFields: Set<Element>
  sensitiveAncestors: Set<Element>
}

function hasSensitiveAutocomplete(el: Element): boolean {
  const autocomplete = el.getAttribute('autocomplete')
  if (!autocomplete) return false
  // WHATWG Autofill 规范要求按 ASCII 空白分隔并做 ASCII 大小写不敏感匹配
  return autocomplete
    .toLowerCase()
    .split(ASCII_WHITESPACE_RE)
    .some((token) => SENSITIVE_AUTOCOMPLETE_TOKENS.has(token))
}

/** 密码框，或 autocomplete 声明为密码、验证码、银行卡字段的原生表单控件 */
export function isSensitiveField(el: Element): boolean {
  const tag = el.tagName.toLowerCase()
  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return false
  if (tag === 'input') {
    const inputType = ((el as HTMLInputElement).type || el.getAttribute('type') || '').toLowerCase()
    if (inputType === 'password') return true
  }
  return hasSensitiveAutocomplete(el)
}

/**
 * 判断原生表单控件是否具有非空值；
 * 对敏感的多选 <select multiple>，只要任一选中项 value 非空即视为有值（防止首项为空时漏掉占位）。
 */
export function hasNonEmptyControlValue(el: Element, tag: string, sensitive: boolean): boolean {
  if (tag === 'select' && sensitive && (el as HTMLSelectElement).multiple) {
    const selected = (el as HTMLSelectElement).selectedOptions
    if (selected && selected.length > 0) {
      return Array.from(selected).some((opt) => opt.value !== '')
    }
  }
  const val = (el as HTMLInputElement).value
  return val !== undefined && val !== ''
}

function walkControlsDeep(root: Element | ShadowRoot, out: Element[]): void {
  out.push(...Array.from(root.querySelectorAll(SENSITIVE_CONTROL_SELECTOR)))
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  let cur: Node | null = walker.currentNode
  while (cur) {
    const sr = (cur as Element).shadowRoot
    if (sr) walkControlsDeep(sr, out)
    cur = walker.nextNode()
  }
}

function getShadowHostParent(node: Node): Element | null {
  const rootNode = node.getRootNode?.()
  return rootNode instanceof ShadowRoot ? rootNode.host : null
}

function getComposedParent(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot.parentElement ?? getShadowHostParent(el.assignedSlot)
  if (el.parentElement) return el.parentElement
  return getShadowHostParent(el)
}

function isComposedDescendant(ancestor: Element, node: Element): boolean {
  let cur: Element | null = getComposedParent(node)
  while (cur) {
    if (cur === ancestor) return true
    cur = getComposedParent(cur)
  }
  return false
}

/** 一次性扫描根节点内所有敏感表单控件并向上标记组合树祖先，供构建 VNode 时 O(1) 查询 */
export function buildSensitiveTreeContext(root: Element): SensitiveTreeContext {
  const sensitiveFields = new Set<Element>()
  const sensitiveAncestors = new Set<Element>()
  const controls: Element[] = []
  walkControlsDeep(root, controls)

  for (const ctrl of controls) {
    if (!isSensitiveField(ctrl)) continue
    sensitiveFields.add(ctrl)
    let cur: Element | null = getComposedParent(ctrl)
    while (cur) {
      if (sensitiveAncestors.has(cur)) break
      sensitiveAncestors.add(cur)
      if (cur === root) break
      cur = getComposedParent(cur)
    }
  }

  return { sensitiveFields, sensitiveAncestors }
}

/** 判断子树（含自身或跨 shadow/slot）是否命中敏感表单控件，可选排除指定节点 */
export function containsSensitiveField(root: Element, exclude?: Element, ctx?: SensitiveTreeContext): boolean {
  if (ctx) {
    if (ctx.sensitiveFields.size === 0) return false
    if (root !== exclude && ctx.sensitiveFields.has(root)) return true
    if (!exclude) return ctx.sensitiveAncestors.has(root)
    if (!ctx.sensitiveAncestors.has(root)) return false
    for (const field of ctx.sensitiveFields) {
      if (field !== exclude && isComposedDescendant(root, field)) return true
    }
    return false
  }

  if (root !== exclude && isSensitiveField(root)) return true
  const controls: Element[] = []
  walkControlsDeep(root, controls)
  return controls.some((ctrl) => ctrl !== exclude && isSensitiveField(ctrl))
}

/**
 * 收集元素 light DOM 的 textContent，仅跳过敏感表单控件子树。
 * 不按可见性或交互角色剪枝，以保留隐藏 aria-describedby 描述及弹窗按钮等既有 textContent 语义。
 */
export function collectTextExcludingSensitive(root: Element): string {
  if (isSensitiveField(root)) return ''
  // 快路径：light DOM 不含表单控件时，直接复用原生 textContent
  if (root.querySelector(SENSITIVE_CONTROL_SELECTOR) === null) {
    return root.textContent ?? ''
  }

  let text = ''
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent ?? ''
      return
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element
      if (el !== root && isSensitiveField(el)) return
      for (const child of Array.from(node.childNodes)) {
        walk(child)
      }
    }
  }
  walk(root)
  return text
}

/**
 * 提取编辑宿主的可见文本；无内嵌敏感控件时保持原有 `innerText ?? textContent` 语义，
 * 内嵌敏感控件时排除敏感子树与隐藏子节点，避免普通 contenteditable 宿主吸收子 <textarea> 初始文本。
 */
export function collectEditingHostText(el: HTMLElement): string {
  if (!containsSensitiveField(el)) {
    return (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim()
  }
  // 浏览器中仅有 display:none 子树时 innerText 为空串；保持不回退 textContent 的既有约定
  if (typeof el.innerText === 'string' && el.innerText.trim() === '') {
    return ''
  }
  let text = ''
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += (node.textContent ?? '') + ' '
      return
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const childEl = node as Element
      if (childEl !== el && (isHidden(childEl) || isSensitiveField(childEl))) return
      for (const child of Array.from(node.childNodes)) {
        walk(child)
      }
    }
  }
  walk(el)
  return text.replace(/\s+/g, ' ').trim()
}
