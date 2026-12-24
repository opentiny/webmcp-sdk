import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ActionContext } from '../../page-tools/context'
import { handleClick } from '../../page-tools/handlers/click'

/**
 * jsdom 没有 Navigation API。按 Chrome 实测的事件顺序模拟：
 * 整页跳转只派发 navigate，被取消时中止 signal；intercept() 接管的跳转在处理期间 transition 非空，完成后派发 navigatesuccess；
 * 跳转期间发生同文档跳转时，先中止前一次的 signal，再派发自己的 navigate，而原来的整页跳转仍会完成
 */
class FakeNavigation extends EventTarget {
  transition: object | null = null
  private ongoing?: AbortController

  navigate(url: string, options: { sameDocument?: boolean; downloadRequest?: string } = {}) {
    this.ongoing?.abort()
    const controller = (this.ongoing = new AbortController())
    const event = Object.assign(new Event('navigate', { cancelable: true }), {
      destination: { url: new URL(url, location.href).href, sameDocument: options.sameDocument ?? false },
      downloadRequest: options.downloadRequest ?? null,
      signal: controller.signal
    })
    this.dispatchEvent(event)
    return { cancel: () => controller.abort() }
  }
}

let navigation: FakeNavigation

// jsdom 没有实现 scrollIntoView 和 elementFromPoint，page-controller 的 clickElement 依赖这两个方法
beforeEach(() => {
  vi.useFakeTimers()
  Element.prototype.scrollIntoView = () => {}
  document.elementFromPoint = () => document.querySelector('button')
  navigation = new FakeNavigation()
  Object.defineProperty(window, 'navigation', { configurable: true, value: navigation })
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'navigation')
})

const clickWith = async (onClick: () => void) => {
  document.body.innerHTML = '<button>打开</button>'
  const button = document.querySelector('button')!
  button.addEventListener('click', onClick)
  const ctx = {
    resolveRefOrError: async () => ({ ok: true, el: button }),
    buildBrowserStateResponse: async () => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ kind: 'diff', content: '# (no changes)' }) }]
    })
  } as unknown as ActionContext
  const started = Date.now()
  let elapsed = NaN
  const pending = handleClick({ index: 1 }, ctx).finally(() => (elapsed = Date.now() - started))
  await vi.advanceTimersByTimeAsync(20_000)
  const res = await pending
  return { elapsed, state: JSON.parse(res.content[0].text) as { waitResult?: string } }
}

describe('handleClick - 点击触发整页跳转', () => {
  it('复现：点击链接后新页面迟迟未返回；步骤 click；期望不提前返回旧页面，超过上限后说明正在跳转', async () => {
    const { elapsed, state } = await clickWith(() => navigation.navigate('/orders?token=abc'))
    expect(elapsed).toBeGreaterThanOrEqual(8000)
    expect(state.waitResult).toContain('/orders?…')
    expect(state.waitResult).toContain('不要重复操作')
    expect(state.waitResult).not.toContain('abc')
  })

  it('跳转在等待期间被取消时停止等待，按原流程返回', async () => {
    const { elapsed, state } = await clickWith(() => {
      const { cancel } = navigation.navigate('/orders')
      setTimeout(cancel, 1000)
    })
    expect(elapsed).toBeGreaterThanOrEqual(1000)
    expect(elapsed).toBeLessThan(4000)
    expect(state.waitResult).toBeUndefined()
  })

  it.each([
    ['同文档跳转（pushState、hash）', () => navigation.navigate('/list#top', { sameDocument: true })],
    ['带 download 属性的链接', () => navigation.navigate('/report.csv', { downloadRequest: 'report.csv' })],
    ['mailto: 等交给外部程序的地址', () => navigation.navigate('mailto:a@example.com')],
    [
      '页面用 intercept() 接管、仍在处理中的跳转',
      () => {
        navigation.navigate('/detail')
        navigation.transition = {}
      }
    ],
    [
      '页面用 intercept() 接管、已经完成的跳转',
      () => {
        navigation.navigate(location.href)
        navigation.dispatchEvent(new Event('navigatesuccess'))
      }
    ]
  ])('%s不会卸载页面，不等待', async (_name, onClick) => {
    const { elapsed, state } = await clickWith(onClick)
    expect(elapsed).toBeLessThan(3000)
    expect(state.waitResult).toBeUndefined()
  })

  it('跳转请求进行期间页面更新了地址栏（replaceState）时，仍等待该跳转', async () => {
    const { elapsed, state } = await clickWith(() => {
      navigation.navigate('/orders')
      navigation.navigate('/list?tab=1', { sameDocument: true })
      navigation.dispatchEvent(new Event('navigatesuccess'))
    })
    expect(elapsed).toBeGreaterThanOrEqual(8000)
    expect(state.waitResult).toContain('/orders')
  })

  it('上一次动作的跳转不影响下一次动作', async () => {
    await clickWith(() => {
      const { cancel } = navigation.navigate('/orders')
      setTimeout(cancel, 700)
    })
    const { elapsed, state } = await clickWith(() => {})
    expect(elapsed).toBeLessThan(3000)
    expect(state.waitResult).toBeUndefined()
  })
})
