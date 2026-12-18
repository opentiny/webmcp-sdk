import { isInsideSensitiveControl, isSensitiveField } from '../a11y/sensitive'
import { isNonContentElement } from '../a11y/visibility'

// 屏幕阅读器在这些区域的内容变化时播报：新插入或文本变化都计入
const LIVE_REGION_SELECTOR = '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]'
// 以弹窗角色渲染的提示（如 TinyVue Modal.message）：只计新插入的节点，已有弹窗的内容变化由 dialogs 字段反映
const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]'
const INSERTED_SELECTOR = `${LIVE_REGION_SELECTOR}, ${DIALOG_SELECTOR}`
const MAX_ANNOUNCEMENTS = 3
const MAX_TEXT_LENGTH = 80
// 这些属性变化可能改变候选或其后代的可见性
const VISIBILITY_ATTRIBUTES = ['hidden', 'aria-hidden', 'style', 'class']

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

// 候选：提示元素，或非 atomic 区域的直接文本子节点
type Candidate = Element | Text

function isCandidateNode(node: Node): node is Candidate {
  return node instanceof Element || node instanceof Text
}

interface Entry {
  /** 最近一次可见时读到的非空文本，尚未可见时为空串 */
  shown: string
  /** 只因移除子节点而变成的文字，采样到它时不覆盖 shown */
  baseline?: string
}

// 文本节点的可见性取其父元素
function isShown(node: Candidate): boolean {
  const el = node instanceof Element ? node : node.parentElement
  return node.isConnected && !!el && !isHidden(el)
}

// 跳过当时的敏感控件；控件在读取之后才变成敏感字段时，已读到的文本照常保留
function textOf(node: Candidate): string {
  const el = node instanceof Element ? node : node.parentElement
  if (!el || isSensitiveField(el) || isInsideSensitiveControl(el)) return ''
  if (node instanceof Text && isNonContentElement(el)) return ''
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
  walk(node)
  return raw.replace(/\s+/g, ' ').trim()
}

// 按码点计数，截断时不拆开代理对
function truncate(text: string): string {
  const chars = Array.from(text)
  return chars.length > MAX_TEXT_LENGTH ? `${chars.slice(0, MAX_TEXT_LENGTH - 1).join('')}…` : text
}

// 合法的显式 aria-live 优先，否则取角色的隐含值；与 Chromium 一致，非法取值视为未声明
function liveValue(el: Element): string | undefined {
  const explicit = el.getAttribute('aria-live')?.trim().toLowerCase()
  if (explicit === 'off' || explicit === 'polite' || explicit === 'assertive') return explicit
  const role = el.getAttribute('role')
  return role === 'alert' ? 'assertive' : role === 'status' ? 'polite' : undefined
}

// 自身或最近一个有 live 值的祖先是 live region 的根；根为 off 时屏幕阅读器不播报其中的变化，返回 null
function liveRegionOf(el: Element): Element | null {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const value = liveValue(node)
    if (value) return value === 'off' ? null : node
  }
  return null
}

// 新插入的 live region 只在自身是根且不为 off 时登记
function isInsertedCandidate(el: Element): boolean {
  return el.matches(DIALOG_SELECTOR) || liveRegionOf(el) === el
}

// role="alert" / "status" 隐含 aria-atomic="true"，显式属性优先
function isAtomic(region: Element): boolean {
  const atomic = region.getAttribute('aria-atomic')
  if (atomic !== null) return atomic === 'true'
  const role = region.getAttribute('role')
  return role === 'alert' || role === 'status'
}

export interface CollectedAnnouncements {
  /** 最多 MAX_ANNOUNCEMENTS 条 */
  texts: string[]
  /** 未列出的不同提示文本数 */
  more: number
}

/**
 * 在动作窗口内观察提示节点，collect() 停止观察并返回提示文本。
 * 每个候选保存最近一次可见时读到的非空文本：之后被隐藏、清空或移除都不改写它；
 * 只因移除子节点而缩短的文字也不改写它
 */
export function observeAnnouncements(): { collect(): CollectedAnnouncements } {
  // Map 保持候选的发现顺序
  const candidates = new Map<Candidate, Entry>()
  const sample = (node: Candidate) => {
    const entry = candidates.get(node)!
    // 同一任务内插入又移除的节点在回调时已断开，不计入
    if (!isShown(node)) return
    const text = textOf(node)
    if (text && text !== entry.baseline) entry.shown = text
  }

  const handle = (records: MutationRecord[]) => {
    // 本批要采样的候选（每个只采样一次）：变化所在的候选、有可见新增或文字变化的候选、受属性变化影响的候选
    const pending = new Set<Candidate>()
    const visiblyChanged = new Set<Candidate>()
    const attributed = new Set<Candidate>()
    // 有子节点被移除的候选
    const removed = new Set<Candidate>()
    const note = (node: Candidate) => {
      if (!candidates.has(node)) candidates.set(node, { shown: '' })
      pending.add(node)
    }
    const registeredAncestors = (from: Node, out: Set<Candidate>) => {
      for (let p: Node | null = from; p; p = p.parentNode) if (candidates.has(p as Candidate)) out.add(p as Candidate)
    }
    // 与屏幕阅读器一致：atomic 区域记录整个区域，否则只记录变化所在的元素，区域里原有的旧提示不计入。
    // 文本节点记录其父元素；父元素就是非 atomic 区域时只记录该文本节点，不带上区域原有的文字。
    // 可见的变化还会让已登记的祖先候选（如新插入的弹窗、非 atomic 区域里新插入的提示）重新采样
    const noteChange = (node: Candidate, visible: boolean) => {
      const el = node instanceof Element ? node : node.parentElement
      const region = el && liveRegionOf(el)
      const target = region && (isAtomic(region) ? region : el === region && node instanceof Text ? node : el!)
      if (target) note(target)
      if (!visible) return
      if (target) visiblyChanged.add(target)
      registeredAncestors(node, visiblyChanged)
    }

    for (const record of records) {
      if (record.type === 'attributes') {
        // 候选自身或祖先的属性可能改变候选的可见性，后代的属性可能改变候选的可见文本
        const target = record.target
        for (const node of candidates.keys()) if (target.contains(node) || node.contains(target)) attributed.add(node)
        continue
      }
      if (record.type === 'characterData') {
        if (record.target instanceof Text) noteChange(record.target, isShown(record.target))
        continue
      }
      if (Array.from(record.removedNodes).some(isCandidateNode)) registeredAncestors(record.target, removed)
      for (const node of Array.from(record.addedNodes)) {
        if (!isCandidateNode(node)) continue
        noteChange(node, isShown(node) && textOf(node) !== '')
        if (!(node instanceof Element)) continue
        if (isInsertedCandidate(node)) note(node)
        node.querySelectorAll(INSERTED_SELECTOR).forEach((el) => isInsertedCandidate(el) && note(el))
      }
    }
    // 只因移除子节点造成的文字变化不更新记录（aria-relevant 默认不含 removals）：记下移除后的文字，
    // 之后采样到相同文字时不覆盖。同一批内另有可见变化或属性变化的候选不记，变化归于后者
    for (const node of removed) {
      if (!visiblyChanged.has(node) && !attributed.has(node)) candidates.get(node)!.baseline = textOf(node)
    }
    for (const node of visiblyChanged) delete candidates.get(node)!.baseline
    new Set([...pending, ...visiblyChanged, ...attributed]).forEach(sample)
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
      // 只补读从未可见过的候选（结束时才可见，或经样式表变为可见），不改写已记下的文本
      for (const [node, entry] of candidates) if (!entry.shown) sample(node)
      const shown = [...candidates]
        .filter(([, entry]) => entry.shown)
        .map(([node, entry]) => [node, entry.shown] as const)
      const shownTexts = new Map<Candidate, string>(shown)
      // 外层提示的文本已包含内层提示时不再单列内层；外层文本是之后才写入的其他内容时，内层显示过的提示仍保留
      const nested = (node: Candidate, text: string) => {
        for (let p = node.parentElement; p; p = p.parentElement) if (shownTexts.get(p)?.includes(text)) return true
        return false
      }
      const texts = new Set<string>()
      for (const [node, text] of shown) if (!nested(node, text)) texts.add(text)
      // 按完整文本去重后再截断：截断后相同的不同提示仍分别计数
      const all = [...texts]
      return { texts: all.slice(0, MAX_ANNOUNCEMENTS).map(truncate), more: Math.max(0, all.length - MAX_ANNOUNCEMENTS) }
    }
  }
}
