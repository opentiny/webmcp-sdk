import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { exportedSyncPageProxy, forceRefreshTools, setupLocalTools } from '../entrypoints/sidepanel/mcpServer'

vi.mock('../entrypoints/sidepanel/extraTools', () => ({ useExtraTools: vi.fn() }))
vi.mock('../entrypoints/sidepanel/utils/utils', () => ({ getCurrentTabId: vi.fn().mockResolvedValue(1) }))

const executeScript = vi.fn()

beforeAll(async () => {
  vi.stubGlobal('browser', {
    tabs: {
      get: vi.fn().mockResolvedValue({ url: 'http://example.com' }),
      onActivated: { addListener: vi.fn() },
      onUpdated: { addListener: vi.fn() }
    },
    runtime: { sendMessage: vi.fn().mockResolvedValue(undefined), onMessage: { addListener: vi.fn() } },
    scripting: { executeScript }
  })
  executeScript.mockResolvedValue([{ result: [{ name: 'page-agent-tool', description: '', inputSchema: {} }] }])
  setupLocalTools()
  await forceRefreshTools!(1)
  await exportedSyncPageProxy!(1)
})

beforeEach(() => {
  executeScript.mockReset()
})

async function click(): Promise<string> {
  const ctx = (globalThis as any).modelContext
  const tool = (await ctx.getTools()).find((t: { name: string }) => t.name === 'page-agent-tool')
  const res = await ctx.executeTool(tool, '{"action":"click","index":1}')
  return res.content[0].text
}

/** 在模拟的页面环境中执行注入函数 */
function runInPage(executeTool: () => Promise<unknown>) {
  const page = new EventTarget()
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', { modelContext: { getTools: async () => [{ name: 'page-agent-tool' }], executeTool } })
  executeScript.mockImplementation(async ({ func, args }) => [{ frameId: 0, result: await func(...args) }])
  return page
}

describe('页面工具执行期间页面跳转', () => {
  it('复现：点击触发整页跳转，执行中的脚本随旧页面销毁；步骤 调用页面工具；期望说明页面已离开，不报错误', async () => {
    // Chrome 实测：文档在脚本执行期间被销毁时，executeScript 正常返回，result 为 null
    executeScript.mockResolvedValue([{ frameId: 0, result: null }])
    const text = await click()
    expect(text).toContain('页面已离开')
    expect(text).not.toContain('Error')
  })

  it('复现：旧页面从往返缓存中移除时 executeScript 抛错；步骤 调用页面工具；期望说明页面已离开，不报错误', async () => {
    executeScript.mockRejectedValue(new Error('Frame with ID 0 was removed.'))
    const text = await click()
    expect(text).toContain('页面已离开')
    expect(text).not.toContain('Error')
  })

  it('复现：旧页面被冻结，工具一直没有返回；步骤 调用页面工具后页面离开；期望立即说明页面已离开', async () => {
    const page = runInPage(() => {
      setTimeout(() => page.dispatchEvent(new Event('pagehide')))
      return new Promise(() => {})
    })
    expect(await click()).toContain('页面已离开')
  })

  it('工具以空值拒绝时报告错误，不当作页面跳转', async () => {
    runInPage(() => Promise.reject(null))
    const text = await click()
    expect(text).toContain('Error')
    expect(text).not.toContain('页面已离开')
  })

  it('其他执行错误原样报告', async () => {
    executeScript.mockRejectedValue(new Error('Cannot access contents of the page'))
    expect(await click()).toBe('Error: Cannot access contents of the page')
  })
})

it('复现：batch 回放时 pagehide 丢失完整回执，代理不得当成成功', async () => {
  executeScript.mockResolvedValue([{ frameId: 0, result: null }])
  const ctx = (globalThis as any).modelContext
  const tool = (await ctx.getTools()).find((t: { name: string }) => t.name === 'page-agent-tool')
  const res = await ctx.executeTool(tool, '{"action":"batch","steps":[]}')
  expect(res.isError).toBe(true)
  const result = JSON.parse(res.content[0].text)
  expect(result).toMatchObject({ errorCode: 'BATCH_INTERRUPTED', navigatedMidBatch: true })
  expect(result.error).toContain('剩余步骤执行状态未知')
})
