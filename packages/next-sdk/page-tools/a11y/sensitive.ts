/**
 * a11y/sensitive.ts
 *
 * 敏感表单字段判定与脱敏文本采集辅助（仅供 page-tools 内部模块引用，不从 a11y-tree.ts 或包入口导出）。
 */

import { isHidden } from './visibility'
import { getFrameDocument } from './frame'

export const REDACTED_VALUE = '[已脱敏]'

/**
 * 敏感下拉框选项文字的打码：含数字（任意 Unicode 十进制数字，含全角）的词（以空白分隔）中，ASCII 字母和数字替换为 `#`，其他字符保留。
 * 卡号尾号、有效期、验证码这类取值都含数字；打码后仍保留位数、分隔符和不含数字的说明文字。
 */
export function maskSensitiveText(text: string): string {
  return text.replace(/\S+/g, (word) => (/\p{Nd}/u.test(word) ? word.replace(/[A-Za-z\p{Nd}]/gu, '#') : word))
}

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
  /** 敏感控件的后代节点（如敏感 `<select>` 的 `<option>`） */
  sensitiveDescendants: Set<Element>
  /** `aria-labelledby` / `aria-owns` 引用链可达敏感内容的元素 */
  taintedReferrers: Set<Element>
  /** `sensitiveFields` 与 `taintedReferrers` 的组合树祖先（不含其自身） */
  taintedAncestors: Set<Element>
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

function walkDeep(root: Element | ShadowRoot, selector: string, out: Element[]): void {
  out.push(...Array.from(root.querySelectorAll(selector)))
  const doc = root.ownerDocument ?? document
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  let cur: Node | null = walker.currentNode
  while (cur) {
    const sr = (cur as Element).shadowRoot
    if (sr) walkDeep(sr, selector, out)
    // 同源 iframe 的内容也进入快照，其中的敏感控件同样要扫描
    const frameRoot = getFrameDocument(cur as Element)?.documentElement
    if (frameRoot) walkDeep(frameRoot, selector, out)
    cur = walker.nextNode()
  }
}

// 按节点特征识别 ShadowRoot，不用 instanceof：同源 iframe 内的节点属于另一个 realm
export function getShadowHostParent(node: Node): Element | null {
  const rootNode = node.getRootNode?.() as (Node & { host?: Element }) | undefined
  return rootNode && rootNode.nodeType === Node.DOCUMENT_FRAGMENT_NODE && rootNode.host ? rootNode.host : null
}

/** 组合树父节点：已分配节点的父节点是 `<slot>` 本身（依赖库按 slot 的分配内容计算名称） */
export function getComposedParent(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot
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

/** 节点的组合树祖先中是否有敏感控件（如敏感 `<select>` 内的 `<option>`） */
export function isInsideSensitiveControl(node: Element): boolean {
  let cur: Element | null = getComposedParent(node)
  while (cur) {
    if (isSensitiveField(cur)) return true
    cur = getComposedParent(cur)
  }
  return false
}

/** 扫描根节点内（含 open ShadowRoot）的全部敏感表单控件 */
export function collectSensitiveFields(root: Element): Set<Element> {
  const controls: Element[] = []
  walkDeep(root, SENSITIVE_CONTROL_SELECTOR, controls)
  return new Set(controls.filter(isSensitiveField))
}

/** 按 ASCII 空白拆分 IDREF 列表，在元素所在的 Document / ShadowRoot 内解析 */
export function resolveIdRefs(el: Element, attr: string): Element[] {
  const value = el.getAttribute(attr)
  if (!value) return []
  const rootNode = el.getRootNode?.() as Partial<Document> | undefined
  const scope = typeof rootNode?.getElementById === 'function' ? rootNode : el.ownerDocument
  if (!scope?.getElementById) return []
  return value
    .trim()
    .split(ASCII_WHITESPACE_RE)
    .filter(Boolean)
    .map((id) => scope.getElementById!(id))
    .filter((ref): ref is HTMLElement => ref !== null)
}

/**
 * 构树前扫描整个文档的敏感控件与受污染引用：
 * 名称计算的引用可以指向构树根之外的元素，所以已连接的根按其文档扫描。
 */
export function buildSensitiveTreeContext(root: Element): SensitiveTreeContext {
  const scope = root.isConnected ? (root.ownerDocument?.documentElement ?? root) : root
  const sensitiveFields = collectSensitiveFields(scope)
  const sensitiveDescendants = new Set<Element>()
  const taintedReferrers = new Set<Element>()
  const taintedAncestors = new Set<Element>()
  const ctx: SensitiveTreeContext = { sensitiveFields, sensitiveDescendants, taintedReferrers, taintedAncestors }
  if (sensitiveFields.size === 0) return ctx

  const markAncestors = (el: Element) => {
    let cur: Element | null = getComposedParent(el)
    while (cur && !taintedAncestors.has(cur)) {
      taintedAncestors.add(cur)
      cur = getComposedParent(cur)
    }
  }
  for (const field of sensitiveFields) {
    markAncestors(field)
    for (const d of Array.from(field.querySelectorAll('*'))) sensitiveDescendants.add(d)
  }

  const referrers: Element[] = []
  walkDeep(scope, '[aria-labelledby], [aria-owns]', referrers)
  const isTaintPoint = (t: Element) =>
    sensitiveFields.has(t) || sensitiveDescendants.has(t) || taintedReferrers.has(t) || taintedAncestors.has(t)
  // 引用目标的污染状态依赖其他引用节点，迭代到不再变化以覆盖多跳与成环引用
  let changed = true
  while (changed) {
    changed = false
    for (const el of referrers) {
      if (taintedReferrers.has(el)) continue
      const targets = [...resolveIdRefs(el, 'aria-labelledby'), ...resolveIdRefs(el, 'aria-owns')]
      if (targets.some(isTaintPoint)) {
        taintedReferrers.add(el)
        markAncestors(el)
        changed = true
      }
    }
  }
  return ctx
}

/**
 * 以 node 为根计算名称或收集文本时，是否可能读到敏感控件的值、选中项或内部节点。
 * exclude 用于计算控件自身名称：依赖库遍历时会跳过正在计算的控件，因此不把它算作污染来源。
 */
export function isNameSourceTainted(node: Element, ctx: SensitiveTreeContext, exclude?: Element): boolean {
  if (ctx.sensitiveFields.size === 0) return false
  if (ctx.sensitiveDescendants.has(node) || ctx.taintedReferrers.has(node)) return true
  if (node !== exclude && ctx.sensitiveFields.has(node)) return true
  if (!ctx.taintedAncestors.has(node)) return false
  if (!exclude) return true
  for (const referrer of ctx.taintedReferrers) {
    if (isComposedDescendant(node, referrer)) return true
  }
  for (const field of ctx.sensitiveFields) {
    if (field !== exclude && isComposedDescendant(node, field)) return true
  }
  return false
}

/** 判断子树（含自身或跨 shadow/slot）是否命中敏感表单控件，可选排除指定节点 */
function containsSensitiveField(root: Element, exclude?: Element): boolean {
  if (root !== exclude && isSensitiveField(root)) return true
  const controls: Element[] = []
  walkDeep(root, SENSITIVE_CONTROL_SELECTOR, controls)
  return controls.some((ctrl) => ctrl !== exclude && isSensitiveField(ctrl))
}

/**
 * 收集元素 light DOM 的 textContent，仅跳过敏感表单控件子树；根位于敏感控件内部时返回空串。
 * 不按可见性或交互角色剪枝，以保留隐藏 aria-describedby 描述及弹窗按钮等既有 textContent 语义。
 */
export function collectTextExcludingSensitive(root: Element): string {
  if (isSensitiveField(root) || isInsideSensitiveControl(root)) return ''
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
