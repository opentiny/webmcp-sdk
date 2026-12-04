import { afterEach, describe, expect, it, vi } from 'vitest'
const page = vi.hoisted(() => ({ url: vi.fn(), evaluate: vi.fn() }))
vi.mock('../src/browser.js', () => ({
  connectBrowser: vi.fn(async () => ({})),
  getTargetPage: vi.fn(async () => page),
  injectIntoPage: vi.fn(),
  getPageTargetId: vi.fn(),
  activateTabById: vi.fn(),
  setLastActiveTabId: vi.fn()
}))
import { CdpBrowserAdapter } from '../src/adapters/cdp-adapter'
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})
describe('batch 中途导航', () => {
  it.each(['batch', 'click'])('上下文销毁时 %s 返回明确状态', async (action) => {
    vi.useFakeTimers()
    page.url.mockReturnValueOnce('http://before/').mockReturnValue('http://after/')
    page.evaluate.mockRejectedValue(new Error('Execution context was destroyed'))
    const pending = new CdpBrowserAdapter().callTool('page-agent-tool', { action })
    await vi.advanceTimersByTimeAsync(800)
    const result: any = await pending
    if (action === 'batch')
      expect(result).toMatchObject({ success: false, navigatedMidBatch: true, navigatedTo: 'http://after/' })
    else expect(result).toMatchObject({ success: true, navigatedTo: 'http://after/' })
  })
})
