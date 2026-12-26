import { afterEach, describe, expect, it, vi } from 'vitest'
const page = vi.hoisted(() => ({ url: vi.fn(), evaluate: vi.fn() }))
vi.mock('../src/browser.js', () => ({
  connectBrowser: vi.fn(async () => ({ disconnect: vi.fn() })),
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

it('复现：直接 run 遇到 batch 中途导航也不能宣称成功', async () => {
  const { runCommand } = await import('../src/commands/run')
  vi.useFakeTimers()
  page.url.mockReturnValueOnce('http://before/').mockReturnValue('http://after/')
  page.evaluate.mockRejectedValue(new Error('Execution context was destroyed'))
  const pending = runCommand({ toolName: 'page-agent-tool', argsJson: '{"action":"batch"}' })
  await vi.advanceTimersByTimeAsync(800)
  expect(await pending).toMatchObject({ success: false, navigatedMidBatch: true })
})

it.each([{ isError: true, content: [{ text: 'partial' }] }, { success: false, navigatedMidBatch: true }])(
  '复现：browser_tool_call 在 MCP 外层保留失败状态和完整回执',
  async (payload) => {
    const { registerCommonTools } = await import('../src/mcp/server')
    const registerTool = vi.fn()
    registerCommonTools({ registerTool } as any, { callTool: async () => payload } as any, false)
    const call = registerTool.mock.calls.find(([name]) => name === 'browser_tool_call')![2]
    const result = await call({ toolName: 'page-agent-tool', toolArgs: { action: 'batch' } })
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0].text)).toEqual(payload)
  }
)

it('复现：WXT 与 CDP 对 batch 失败回执使用相同的退出状态', async () => {
  const { isPageExecutionFailure } = await import('../src/commands/run')
  const failed = (result: unknown) => isPageExecutionFailure('page-agent-tool', 'batch', result)
  expect(failed({ isError: true })).toBe(true)
  expect(failed({ success: false })).toBe(true)
  expect(failed({ success: true })).toBe(false)
  // 复现：独立脚本超时也必须使 shell 停止后续操作。
  expect(isPageExecutionFailure('page-agent-tool', 'executeJavascript', { isError: true })).toBe(true)
  expect(isPageExecutionFailure('other', 'batch', { isError: true })).toBe(false)
})
