import {
  isSdkOverlayRecord,
  detectPageDialogElements,
  detectValidationErrorElements
} from './dom'

/** Observe node identities and visible-to-hidden transitions throughout async waits. */
export function observeBatchInterruptions(stopOnValidationError: boolean) {
  let dialogs = new Set<Element>()
  let errors = new Set<Element>()
  let reason: 'dialog_opened' | 'validation_error' | undefined
  const roots = new Set<Document | ShadowRoot>([document])
  const options = { childList: true, subtree: true, attributes: true }
  const discover = (node: Node) => {
    const visit = (el: Element) => {
      const shadow = el.shadowRoot
      if (!shadow || roots.has(shadow)) return
      roots.add(shadow)
      observer.observe(shadow, options)
      discover(shadow)
    }
    if (node instanceof Element) visit(node)
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT)
    for (let el = walker.nextNode(); el; el = walker.nextNode()) visit(el as Element)
  }
  const scan = (baseline = false) => {
    if (reason) return reason
    const active = [...roots].filter((root) => root === document || root.isConnected)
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
        if (node instanceof Element && node.isConnected) discover(node)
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
  observer.observe(document.body, options)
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
        if (!root.isConnected) continue
        for (const el of Array.from(root.querySelectorAll('*'))) {
          if (el.shadowRoot && !roots.has(el.shadowRoot)) discover(el)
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
