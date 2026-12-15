import { isInsideSensitiveControl, isSensitiveField } from '../a11y/sensitive'
import { isNonContentElement } from '../a11y/visibility'

// 屏幕阅读器在这些区域的内容变化时播报：新插入或文本变化都计入
const LIVE_REGION_SELECTOR = '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]'
// 以弹窗角色渲染的提示（如 TinyVue Modal.message）：只计新插入的节点，已有弹窗的内容变化由 dialogs 字段反映
const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]'
const INSERTED_SELECTOR = `${LIVE_REGION_SELECTOR}, ${DIALOG_SELECTOR}`
const MAX_ANNOUNCEMENTS = 3
const MAX_TEXT_LENGTH = 80

interface Observed {
  text: string
  visible: boolean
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
function textOf(el: Element): string {
  if (isSensitiveField(el) || isInsideSensitiveControl(el)) return ''
  let raw = ''
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      raw += node.textContent ?? ''
      return
    }
    if (!(node instanceof Element)) return
    if (node !== el && (isNonContentElement(node) || isSensitiveField(node) || isSelfHidden(node))) return
    node.childNodes.forEach(walk)
  }
  walk(el)
  const text = raw.replace(/\s+/g, ' ').trim()
  // 按码点计数，截断时不拆开代理对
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
  return { text: textOf(el), visible: !isHidden(el) }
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
  // 文字被清空（如文本节点的 data 改为空）时保留之前记下的提示
  const note = (el: Element) => {
    const now = observe(el)
    const seen = candidates.get(el)
    candidates.set(el, now.text || !seen ? now : seen)
  }
  // 与屏幕阅读器一致：atomic 区域记录整个区域，否则只记录变化所在的元素，区域里原有的旧提示不计入
  const noteChange = (changed: Node) => {
    const el = changed instanceof Element ? changed : changed.parentElement
    const region = el?.closest(LIVE_REGION_SELECTOR)
    if (region) note(isAtomic(region) ? region : el!)
  }

  const handle = (records: MutationRecord[]) => {
    for (const record of records) {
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
  observer.observe(document, { childList: true, subtree: true, characterData: true })

  return {
    collect() {
      // 尚未交给回调的记录
      handle(observer.takeRecords())
      observer.disconnect()
      const visible: Array<[Element, string]> = []
      for (const [el, seen] of candidates) {
        const now = el.isConnected ? observe(el) : undefined
        const text = now?.text || seen.text
        if (text && (seen.visible || now?.visible)) visible.push([el, text])
      }
      const visibleEls = new Set(visible.map(([el]) => el))
      const nested = (el: Element) => {
        for (let p = el.parentElement; p; p = p.parentElement) if (visibleEls.has(p)) return true
        return false
      }
      const texts = new Set<string>()
      // 外层提示已包含内层提示的文本
      for (const [el, text] of visible) if (!nested(el)) texts.add(text)
      const all = [...texts]
      return { texts: all.slice(0, MAX_ANNOUNCEMENTS), more: Math.max(0, all.length - MAX_ANNOUNCEMENTS) }
    }
  }
}
