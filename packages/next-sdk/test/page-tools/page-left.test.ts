import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@page-agent/page-controller', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@page-agent/page-controller')>()),
  PageController: class PageController {
    maskReady = Promise.resolve()
    async showMask() {}
    async hideMask() {}
  }
}))

vi.mock('../../page-tools/page-agent-mask/SimulatorMask', () => ({
  SimulatorMask: class SimulatorMask {
    show() {}
    hide() {}
    dispose() {}
    removeBorderElement() {}
    borderElement() {}
    setCursorPosition() {}
  }
}))

import { registerPageAgentTool } from '../../page-tools/page-agent-tool'
import { initializeBuiltinWebMCP } from '../../page-tools/initialize-builtin-WebMCP'

// 请求记录在首次动作时包装 window.fetch，须在此之前替换
window.fetch = async () => new Response('ok')

let navigation: EventTarget & { transition: null }

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}
  document.elementFromPoint = () => null
  navigation = Object.assign(new EventTarget(), { transition: null })
  Object.defineProperty(window, 'navigation', { configurable: true, value: navigation })
  document.body.innerHTML = '<button>保存</button><input aria-label="姓名" />'
  initializeBuiltinWebMCP()
  registerPageAgentTool()
})

afterEach(() => {
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'navigation')
})

async function call(args: Record<string, unknown>): Promise<string> {
  const ctx = (document as any).modelContext
  const tool = (await ctx.getTools()).find((t: { name: string }) => t.name === 'page-agent-tool')
  const raw = await ctx.executeTool(tool, JSON.stringify(args))
  return (typeof raw === 'string' ? JSON.parse(raw) : raw).content[0].text
}

async function refOf(role: string): Promise<number> {
  const state = JSON.parse(await call({ action: 'browserState' }))
  return Number(new RegExp(`${role} #(\\d+)`).exec(state.content)![1])
}

const leave = () => window.dispatchEvent(new Event('pagehide'))

/** 当前页面发起整页跳转：浏览器派发 navigate，之后到页面卸载没有其他事件 */
function navigate(url: string) {
  navigation.dispatchEvent(
    Object.assign(new Event('navigate'), {
      destination: { url: new URL(url, location.href).href, sameDocument: false },
      downloadRequest: null,
      signal: new AbortController().signal
    })
  )
}

describe('page-agent-tool - 执行期间页面离开', () => {
  it('点击后离开：说明点击已执行、跳转目标与期间的写请求结果', async () => {
    const index = await refOf('button')
    document.querySelector('button')!.addEventListener('click', async () => {
      await window.fetch('/api/save?token=abc', { method: 'POST' })
      navigate('/orders?token=abc')
      setTimeout(leave, 20)
    })
    expect(await call({ action: 'click', index })).toBe(
      '点击已执行，当前页面随后离开，跳转目标 /orders?…。期间发出的请求：POST /api/save?…（200）。' +
        '新页面的内容未检查，原页面的 #N 编号在新页面中无效。'
    )
  })

  it('没有观察到跳转和写请求时，省略对应的内容', async () => {
    const index = await refOf('button')
    document.querySelector('button')!.addEventListener('click', () => setTimeout(leave, 20))
    expect(await call({ action: 'click', index })).toBe(
      '点击已执行，当前页面随后离开。新页面的内容未检查，原页面的 #N 编号在新页面中无效。'
    )
  })

  it('点击事件派发前离开：说明点击尚未执行', async () => {
    const index = await refOf('button')
    const onClick = vi.fn()
    document.querySelector('button')!.addEventListener('click', onClick)
    const result = call({ action: 'click', index })
    setTimeout(leave, 20)
    expect(await result).toMatch(/^点击尚未执行，当前页面已离开。/)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('复现：页面在捕获阶段拦截 click 并跳转；步骤 click；期望说明点击已执行，不说尚未执行', async () => {
    const index = await refOf('button')
    const onClick = vi.fn((e: Event) => {
      e.stopImmediatePropagation()
      setTimeout(leave, 20)
    })
    document.addEventListener('click', onClick, { capture: true, once: true })
    expect(await call({ action: 'click', index })).toMatch(/^点击已执行，当前页面随后离开/)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('填写过程中离开：说明填写尚未完成', async () => {
    const index = await refOf('textbox')
    const result = call({ action: 'fill', index, text: '张三' })
    setTimeout(leave, 20)
    expect(await result).toMatch(/^填写已开始，尚未完成，当前页面已离开。/)
  })

  it('脚本执行期间离开：说明没有等到返回值', async () => {
    const result = call({ action: 'executeJavascript', script: 'new Promise(() => {})' })
    setTimeout(leave, 20)
    expect(await result).toMatch(/^脚本已开始执行，返回结果前当前页面已离开。/)
  })
})
