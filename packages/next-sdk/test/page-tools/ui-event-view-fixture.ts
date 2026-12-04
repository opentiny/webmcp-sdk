import { vi } from 'vitest'

/** Vitest's jsdom global proxy fails jsdom 29's Window brand check for UIEvent.view.
 * Keep the event payload intact in unit tests; browser E2E verifies native view semantics.
 */
export function shimUIEventView() {
  for (const name of ['PointerEvent', 'MouseEvent'] as const) {
    const Original = globalThis[name]
    vi.stubGlobal(
      name,
      class extends Original {
        constructor(type: string, init: PointerEventInit = {}) {
          const { view, ...rest } = init
          super(type, rest)
          if (view) Object.defineProperty(this, 'view', { value: view })
        }
      }
    )
  }
}
