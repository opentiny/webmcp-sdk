import { beforeAll, describe, expect, it, vi } from 'vitest'
import { exportedSyncPageProxy, forceRefreshTools, setupLocalTools } from '../entrypoints/sidepanel/mcpServer'

vi.mock('../entrypoints/sidepanel/extraTools', () => ({ useExtraTools: vi.fn() }))
vi.mock('../entrypoints/sidepanel/utils/utils', () => ({ getCurrentTabId: vi.fn().mockResolvedValue(1) }))

const executeScript = vi.fn()

beforeAll(() => {
  vi.stubGlobal('browser', {
    tabs: {
      get: vi.fn().mockResolvedValue({ url: 'http://example.com' }),
      onActivated: { addListener: vi.fn() },
      onUpdated: { addListener: vi.fn() }
    },
    runtime: { sendMessage: vi.fn().mockResolvedValue(undefined), onMessage: { addListener: vi.fn() } },
    scripting: { executeScript }
  })
})

describe('页面工具执行期间页面跳转', () => {
  it('复现：点击触发整页跳转，执行中的脚本随旧页面销毁；步骤 调用页面工具；期望说明页面已跳转，不报错误', async () => {
    executeScript.mockResolvedValue([{ result: [{ name: 'page-agent-tool', description: '', inputSchema: {} }] }])
    setupLocalTools()
    await forceRefreshTools!(1)
    await exportedSyncPageProxy!(1)
    const ctx = (globalThis as any).modelContext
    const tool = (await ctx.getTools()).find((t: { name: string }) => t.name === 'page-agent-tool')

    // Chrome 实测：文档在脚本执行期间卸载时，executeScript 正常返回，result 为 null
    executeScript.mockResolvedValue([{ frameId: 0, result: null }])
    const res = await ctx.executeTool(tool, '{"action":"click","index":1}')
    expect(res.content[0].text).toContain('页面发生了跳转')
    expect(res.content[0].text).not.toContain('Error')
  })
})
