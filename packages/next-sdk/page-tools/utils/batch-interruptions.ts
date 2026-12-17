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
  const observed = new WeakSet<ShadowRoot>()
  const scan = (baseline = false) => {
    if (reason) return reason
    // Collect nested open roots once per scan, regardless of the number of selectors.
    const roots: Array<Document | ShadowRoot> = [document]
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const shadow = (node as Element).shadowRoot
        if (!shadow) continue
        roots.push(shadow)
        if (!observed.has(shadow)) {
          observed.add(shadow)
          observer.observe(shadow, { childList: true, subtree: true, attributes: true })
        }
      }
    }
    const currentDialogs = new Set(detectPageDialogElements(roots).map((item) => item.el))
    if (!baseline && [...currentDialogs].some((el) => !dialogs.has(el))) reason = 'dialog_opened'
    dialogs = currentDialogs
    if (stopOnValidationError) {
      const currentErrors = new Set(detectValidationErrorElements(roots).map((item) => item.el))
      if (!baseline && [...currentErrors].some((el) => !errors.has(el))) reason ??= 'validation_error'
      errors = currentErrors
    }
    return reason
  }
  const observer = new MutationObserver((records) => {
    if (records.some((record) => !isSdkOverlayRecord(record))) scan()
  })
  observer.observe(document.body, { childList: true, subtree: true, attributes: true })
  scan(true)
  return {
    current: () => reason,
    check: () => {
      observer.takeRecords()
      return scan()
    },
    dispose: () => observer.disconnect()
  }
}
