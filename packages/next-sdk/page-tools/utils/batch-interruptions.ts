import {
  isSdkOverlayRecord,
  deepQuerySelectorAll,
  detectPageDialogElements,
  detectValidationErrorElements
} from './dom'

/** Observe node identities and visible-to-hidden transitions throughout async waits. */
export function observeBatchInterruptions(stopOnValidationError: boolean) {
  let dialogs = new Set(detectPageDialogElements(true).map((item) => item.el))
  let errors = new Set(detectValidationErrorElements(true).map((item) => item.el))
  let reason: 'dialog_opened' | 'validation_error' | undefined
  const roots = new WeakSet<Node>()
  const discover = () => {
    for (const el of deepQuerySelectorAll('*')) {
      if (el.shadowRoot && !roots.has(el.shadowRoot)) {
        roots.add(el.shadowRoot)
        observer.observe(el.shadowRoot, { childList: true, subtree: true, attributes: true })
      }
    }
  }
  const scan = () => {
    discover()
    const currentDialogs = new Set(detectPageDialogElements(true).map((item) => item.el))
    const currentErrors = new Set(detectValidationErrorElements(true).map((item) => item.el))
    if ([...currentDialogs].some((el) => !dialogs.has(el))) reason ??= 'dialog_opened'
    if (stopOnValidationError && [...currentErrors].some((el) => !errors.has(el))) reason ??= 'validation_error'
    dialogs = currentDialogs
    errors = currentErrors
    return reason
  }
  const observer = new MutationObserver((records) => {
    if (records.some((record) => !isSdkOverlayRecord(record))) scan()
  })
  observer.observe(document.body, { childList: true, subtree: true, attributes: true })
  discover()
  return {
    check: () => {
      observer.takeRecords()
      return scan()
    },
    dispose: () => observer.disconnect()
  }
}
