import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { registerPageAgentTool } from '../../page-tools/page-agent-tool'

/**
 * 页面离开后旧页面可能冻结在往返缓存（bfcache）中，后退时从冻结处继续执行。
 * 这里派发 pagehide 后继续推进定时器，相当于恢复旧页面；遮罩与 page-controller 都是真实实现。
 */
const leave = () => window.dispatchEvent(new Event('pagehide'))
/** 超过 click 的 0.6 秒、scroll 的 2 秒与遮罩 0.8 秒淡出 */
const RESTORED_MS = 12_000

let handle: ReturnType<typeof registerPageAgentTool>

beforeEach(() => {
  vi.useFakeTimers()
  Element.prototype.scrollIntoView = () => {}
  document.elementFromPoint = () => document.querySelector('main')
  document.elementsFromPoint = () => [document.querySelector('main')!]
  window.scrollBy = () => {}
  document.body.innerHTML = '<main><button>保存</button><input aria-label="姓名" /></main>'
  handle = registerPageAgentTool()
})

afterEach(() => {
  window.__nextSdkPageAgentToolEventCleanup?.()
  window.__pageAgentSimulatorMask?.dispose()
  delete window.__pageAgentSimulatorMask
  delete window.__webmcpcli_toolConfig
  document.body.innerHTML = ''
  vi.useRealTimers()
})

async function call(args: Record<string, unknown>): Promise<string> {
  const ctx = (document as any).modelContext
  const tool = (await ctx.getTools()).find((t: { name: string }) => t.name === 'page-agent-tool')
  const raw = await ctx.executeTool(tool, JSON.stringify(args))
  return (typeof raw === 'string' ? JSON.parse(raw) : raw).content[0].text
}

async function refOf(role: string): Promise<number> {
  const pending = call({ action: 'browserState', responseMode: 'full' })
  await vi.advanceTimersByTimeAsync(2000)
  return Number(new RegExp(`${role} #(\\d+)`).exec(JSON.parse(await pending).content)![1])
}

/** 执行动作，ms 毫秒后页面离开；返回工具结果 */
async function leaveAfter(ms: number, args: Record<string, unknown>): Promise<string> {
  const pending = call(args)
  await vi.advanceTimersByTimeAsync(ms)
  leave()
  return pending
}

function record(...types: string[]): string[] {
  const events: string[] = []
  for (const type of types) document.querySelector('main')!.addEventListener(type, () => events.push(type), true)
  return events
}

const mask = () => window.__pageAgentSimulatorMask!

describe('page-agent-tool - 页面离开后停止旧动作', () => {
  it.each([
    ['移动指针', 100],
    ['派发事件前的等待', 350]
  ])('复现：%s期间离开后恢复旧页面；步骤 click；期望不再点击', async (_name, ms) => {
    const index = await refOf('button')
    const events = record('pointerdown', 'mousedown', 'click')
    expect(await leaveAfter(ms, { action: 'click', index })).toMatch(/^点击尚未执行/)
    await vi.advanceTimersByTimeAsync(RESTORED_MS)
    expect(events).toEqual([])
  })

  it.each([
    ['点击输入框之前', 100],
    ['点击输入框之后、写值之前', 500]
  ])('复现：%s离开后恢复旧页面；步骤 fill；期望不再写值', async (_name, ms) => {
    const index = await refOf('textbox')
    const events = record('input', 'change')
    expect(await leaveAfter(ms, { action: 'fill', index, text: '张三' })).toMatch(/^填写已开始，尚未完成/)
    await vi.advanceTimersByTimeAsync(RESTORED_MS)
    expect(document.querySelector('input')!.value).toBe('')
    expect(events).toEqual([])
  })

  it('复现：写值之后离开再恢复旧页面；步骤 fill；期望不补发 change、不失焦', async () => {
    const index = await refOf('textbox')
    const events = record('input', 'change', 'blur')
    await leaveAfter(650, { action: 'fill', index, text: '张三' })
    expect(events).toEqual(['input'])
    await vi.advanceTimersByTimeAsync(RESTORED_MS)
    expect(events).toEqual(['input'])
  })

  it('复现：等待滚动结束期间离开后恢复旧页面；步骤 scroll；期望不再派发 wheel', async () => {
    const events = record('wheel')
    await leaveAfter(100, { action: 'scroll', down: true })
    await vi.advanceTimersByTimeAsync(RESTORED_MS)
    expect(events).toEqual([])
  })

  it('页面没有离开时，同一位置的滚动会派发 wheel', async () => {
    const events = record('wheel')
    const pending = call({ action: 'scroll', down: true })
    await vi.advanceTimersByTimeAsync(RESTORED_MS)
    await pending
    expect(events).toEqual(['wheel'])
  })
})

describe('page-agent-tool - 页面离开时的遮罩', () => {
  it('复现：脚本永不结束，离开后恢复旧页面；步骤 executeJavascript；期望遮罩消失', async () => {
    await leaveAfter(100, { action: 'executeJavascript', script: 'new Promise(() => {})' })
    await vi.advanceTimersByTimeAsync(RESTORED_MS)
    expect(mask().wrapper.classList.contains('visible')).toBe(false)
  })

  it('复现：恢复旧页面后开始新调用；步骤 click 中途离开，再执行脚本；期望旧动作不改变新调用的遮罩', async () => {
    const index = await refOf('button')
    await leaveAfter(100, { action: 'click', index })
    const pending = call({ action: 'executeJavascript', script: 'new Promise((r) => setTimeout(() => r(1), 10000))' })
    await vi.advanceTimersByTimeAsync(9000)
    expect(mask().shown).toBe(true)
    expect(mask().wrapper.style.pointerEvents).not.toBe('none')
    await vi.advanceTimersByTimeAsync(2000)
    await pending
    expect(mask().shown).toBe(false)
  })

  it('removeMaskAfterToolCall 为 false 时，离开后保留遮罩', async () => {
    handle = registerPageAgentTool({ removeMaskAfterToolCall: false })
    await leaveAfter(100, { action: 'executeJavascript', script: 'new Promise(() => {})' })
    await vi.advanceTimersByTimeAsync(RESTORED_MS)
    expect(mask().shown).toBe(true)
  })

  it('clipboard 不使用遮罩，离开时不关闭宿主显示的遮罩', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: () => new Promise(() => {}), writeText: () => new Promise(() => {}) }
    })
    await handle.showMask()
    await leaveAfter(100, { action: 'clipboard' })
    await vi.advanceTimersByTimeAsync(RESTORED_MS)
    expect(mask().shown).toBe(true)
    Reflect.deleteProperty(navigator, 'clipboard')
  })
})
