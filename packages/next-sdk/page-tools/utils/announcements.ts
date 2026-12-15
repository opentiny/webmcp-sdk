import { isInsideSensitiveControl, isSensitiveField } from '../a11y/sensitive'
import { isNonContentElement } from '../a11y/visibility'

// 屏幕阅读器在这些区域的内容变化时播报：新插入或文本变化都计入
const LIVE_REGION_SELECTOR = '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]'
// 以弹窗角色渲染的提示（如 TinyVue Modal.message）：只计新插入的节点，已有弹窗的内容变化由 dialogs 字段反映
const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]'
const INSERTED_SELECTOR = `${LIVE_REGION_SELECTOR}, ${DIALOG_SELECTOR}`
const MAX_ANNOUNCEMENTS = 3
const MAX_TEXT_LENGTH = 80
// 这些属性变化可能让已记下但不可见的候选显示出来
const VISIBILITY_ATTRIBUTES = ['hidden', 'aria-hidden', 'style', 'class']

interface Observed {
  text: string
  visible: boolean
  /** 读取文本时跳过了敏感控件 */
  redacted: boolean
}

function isHidden(el: Element): boolean {
  if (el.closest('[hidden], [aria-hidden="true"]')) return true
  if (window.getComputedStyle(el).visibility === 'hidden') return true
  for (let node: Element | null = el; node; node = node.parentElement)
    if (window.getComputedStyle(node).display === 'none') return true
  return false
}

// 后代只看自身：祖先已在遍历中检查过。不计 opacity，toast 常以 opacity: 0 插入再淡入
function isSelfHidden(el: Element): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true
  const style = window.getComputedStyle(el)
  return style.display === 'none' || style.visibility === 'hidden'
}

// 根节点自身隐藏时仍取文本：组件常先隐藏插入再显示，节点在 collect() 前被移除时要用插入时记下的文本
function textOf(el: Element): { text: string; redacted: boolean } {
  if (isSensitiveField(el) || isInsideSensitiveControl(el)) return { text: '', redacted: true }
  let raw = ''
  let redacted = false
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      raw += node.textContent ?? ''
      return
    }
    if (!(node instanceof Element)) return
    if (node !== el) {
      if (isSensitiveField(node)) {
        redacted = true
        return
      }
      if (isNonContentElement(node) || isSelfHidden(node)) return
    }
    node.childNodes.forEach(walk)
  }
  walk(el)
  return { text: raw.replace(/\s+/g, ' ').trim(), redacted }
}

// 按码点计数，截断时不拆开代理对
function truncate(text: string): string {
  const chars = Array.from(text)
  return chars.length > MAX_TEXT_LENGTH ? `${chars.slice(0, MAX_TEXT_LENGTH - 1).join('')}…` : text
}

// role="alert" / "status" 隐含 aria-atomic="true"，显式属性优先
function isAtomic(region: Element): boolean {
  const atomic = region.getAttribute('aria-atomic')
  if (atomic !== null) return atomic === 'true'
  const role = region.getAttribute('role')
  return role === 'alert' || role === 'status'
}

function observe(el: Element): Observed {
  return { ...textOf(el), visible: !isHidden(el) }
}

/**
 * 候选重新读取后的记录。文字被清空（如文本节点的 data 改为空）时保留之前记下的文本；
 * 当前读取跳过了敏感控件时不保留，之前的文本可能来自后来才变成敏感字段的控件
 */
function update(seen: Observed | undefined, now: Observed): Observed {
  if (now.text || now.redacted || !seen) return now
  return { ...seen, visible: seen.visible || now.visible }
}

export interface CollectedAnnouncements {
  /** 最多 MAX_ANNOUNCEMENTS 条 */
  texts: string[]
  /** 未列出的不同提示文本数 */
  more: number
}

/**
 * 在动作窗口内观察提示节点，collect() 停止观察并返回提示文本。
 * 仍在文档中的节点重新读取，覆盖插入后才填充文本或才显示的组件；节点已被移除或文字已被清空时使用之前记下的文本
 */
export function observeAnnouncements(): { collect(): CollectedAnnouncements } {
  // Map 保持候选的发现顺序
  const candidates = new Map<Element, Observed>()
  const note = (el: Element) => candidates.set(el, update(candidates.get(el), observe(el)))
  // 与屏幕阅读器一致：atomic 区域记录整个区域，否则只记录变化所在的元素，区域里原有的旧提示不计入
  const noteChange = (changed: Node) => {
    const el = changed instanceof Element ? changed : changed.parentElement
    const region = el?.closest(LIVE_REGION_SELECTOR)
    if (region) note(isAtomic(region) ? region : el!)
  }

  const handle = (records: MutationRecord[]) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        // 候选插入时隐藏、之后显示：记下显示时的状态，候选在 collect() 前被移除时仍可报告
        for (const [el, seen] of candidates) if (!seen.visible && record.target.contains(el)) note(el)
        continue
      }
      if (record.type === 'characterData') {
        noteChange(record.target)
        continue
      }
      for (const node of Array.from(record.addedNodes)) {
        noteChange(node)
        if (!(node instanceof Element)) continue
        if (node.matches(INSERTED_SELECTOR)) note(node)
        node.querySelectorAll(INSERTED_SELECTOR).forEach(note)
      }
    }
  }
  const observer = new MutationObserver(handle)
  observer.observe(document, {
    childList: true,
    subtree: true,
    characterData: true,
    attributeFilter: VISIBILITY_ATTRIBUTES
  })

  return {
    collect() {
      // 尚未交给回调的记录
      handle(observer.takeRecords())
      observer.disconnect()
      const visible: Array<[Element, string]> = []
      for (const [el, seen] of candidates) {
        const now = el.isConnected ? update(seen, observe(el)) : seen
        if (now.text && (seen.visible || now.visible)) visible.push([el, now.text])
      }
      const visibleTexts = new Map(visible)
      // 外层提示的文本已包含内层提示时不再单列内层；外层文本是之后才写入的其他内容时，内层显示过的提示仍保留
      const nested = (el: Element, text: string) => {
        for (let p = el.parentElement; p; p = p.parentElement) if (visibleTexts.get(p)?.includes(text)) return true
        return false
      }
      const texts = new Set<string>()
      for (const [el, text] of visible) if (!nested(el, text)) texts.add(text)
      // 按完整文本去重后再截断：截断后相同的不同提示仍分别计数
      const all = [...texts]
      return { texts: all.slice(0, MAX_ANNOUNCEMENTS).map(truncate), more: Math.max(0, all.length - MAX_ANNOUNCEMENTS) }
    }
  }
}
