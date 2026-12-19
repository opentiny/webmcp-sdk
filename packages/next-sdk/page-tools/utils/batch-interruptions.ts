import {
  composedParent,
  isSdkOverlayRecord,
  detectPageDialogElements,
  detectValidationErrorElements
} from './dom'

import { getFrameDocument } from '../a11y/frame'
import { isHidden } from '../a11y/visibility'

function activeRoot(root: Document | ShadowRoot, checkVisibility = true) {
  if (!root.isConnected) return false
  let doc: Document = root.ownerDocument ?? (root as Document)
  while (doc !== document) {
    const frame = doc.defaultView?.frameElement
    if (!frame?.isConnected || getFrameDocument(frame) !== doc) return false
    if (checkVisibility) {
      if (!doc.body || isHidden(doc.body)) return false
      for (let el: Element | null = frame; el && el !== frame.ownerDocument.body; el = composedParent(el)) {
        if (isHidden(el)) return false
      }
    }
    doc = frame.ownerDocument
  }
  return true
}

/** Observe node identities and visible-to-hidden transitions throughout async waits. */
export function observeBatchInterruptions(stopOnValidationError: boolean) {
  let dialogs = new Set<Element>()
  let errors = new Set<Element>()
  let reason: 'dialog_opened' | 'validation_error' | undefined
  const roots = new Set<Document | ShadowRoot>([document])
  const options = { childList: true, subtree: true, attributes: true, characterData: true }
  const discover = (node: Node) => {
    const visit = (el: Element) => {
      const nested = el.shadowRoot ?? getFrameDocument(el)
      if (!nested || roots.has(nested)) return
      roots.add(nested)
      observer.observe(nested, options)
      discover(nested)
    }
    if (node.nodeType === Node.ELEMENT_NODE) visit(node as Element)
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT)
    for (let el = walker.nextNode(); el; el = walker.nextNode()) visit(el as Element)
  }
  const scan = (baseline = false) => {
    if (reason) return reason
    // 导航或移除 iframe 后，旧 Document 自身仍可能 isConnected。
    // MutationObserver 不能单独取消一个根，只在根集合缩小时重置订阅。
    let removed = false
    for (const root of roots) {
      if (!activeRoot(root, false)) {
        roots.delete(root)
        removed = true
      }
    }
    if (removed) {
      observer.disconnect()
      for (const root of roots) observer.observe(root, options)
    }
    const active = [...roots].filter((root) => activeRoot(root))
    const currentDialogs = new Set(detectPageDialogElements(active).map((item) => item.el))
    if (!baseline && [...currentDialogs].some((el) => !dialogs.has(el))) reason = 'dialog_opened'
    dialogs = currentDialogs
    if (stopOnValidationError) {
      const currentErrors = new Set(detectValidationErrorElements(active).map((item) => item.el))
      if (!baseline && [...currentErrors].some((el) => !errors.has(el))) reason ??= 'validation_error'
      errors = currentErrors
    }
    return reason
  }
  let scheduled: ReturnType<typeof setTimeout> | undefined
  const cancelScan = () => {
    clearTimeout(scheduled)
    scheduled = undefined
  }
  const ingest = (records: MutationRecord[]) => {
    let changed = false
    for (const record of records) {
      if (isSdkOverlayRecord(record)) continue
      changed = true
      for (const node of Array.from(record.addedNodes)) {
        if (node.nodeType === Node.ELEMENT_NODE && node.isConnected) discover(node)
      }
    }
    return changed
  }
  const observer = new MutationObserver((records) => {
    if (reason || !ingest(records)) return
    // Preserve transient hide/show transitions without querying the entire page.
    if (dialogs.size || errors.size) {
      if (dialogs.size) dialogs = new Set(detectPageDialogElements([...dialogs]).map(({ el }) => el))
      if (errors.size) errors = new Set(detectValidationErrorElements([...errors]).map(({ el }) => el))
    }
    if (scheduled === undefined) {
      scheduled = setTimeout(() => {
        scheduled = undefined
        scan()
      }, 16)
    }
  })
  observer.observe(document, options)
  discover(document)
  scan(true)
  return {
    current: () => reason,
    check: () => {
      cancelScan()
      ingest(observer.takeRecords())
      // attachShadow on an existing host produces no childList record.
      // Only explicit boundaries need to look for such hosts.
      for (const root of roots) {
        if (!activeRoot(root)) continue
        for (const el of Array.from(root.querySelectorAll('*'))) {
          const nested = el.shadowRoot ?? getFrameDocument(el)
          if (nested && !roots.has(nested)) discover(el)
        }
      }
      return scan()
    },
    dispose: () => {
      cancelScan()
      observer.disconnect()
    }
  }
}
