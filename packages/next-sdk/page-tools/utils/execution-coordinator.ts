interface PageAgentExecutionCoordinator {
  activeRegistrationId: number
  sessionSeq: number
  queueTail: Promise<void>
  scriptRunning?: boolean
}
const fallback: PageAgentExecutionCoordinator = { activeRegistrationId: 0, sessionSeq: 0, queueTail: Promise.resolve() }
declare global {
  interface Window {
    __pageAgentExecutionCoordinator?: PageAgentExecutionCoordinator
  }
}
export function getExecutionCoordinator(): PageAgentExecutionCoordinator {
  if (typeof window === 'undefined') return fallback
  return (window.__pageAgentExecutionCoordinator ??= {
    activeRegistrationId: 0,
    sessionSeq: 0,
    queueTail: Promise.resolve()
  })
}
export function newSessionId(): string {
  const seq = ++getExecutionCoordinator().sessionSeq
  return `s-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}-${seq}`
}
export function enqueuePageExecution<T>(run: () => Promise<T>): Promise<T> {
  const coordinator = getExecutionCoordinator()
  const result = coordinator.queueTail.then(run)
  coordinator.queueTail = result.then(
    () => {},
    () => {}
  )
  return result
}
