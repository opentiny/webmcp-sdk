import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ActionContext } from '../../page-tools/context'
import { handleClick } from '../../page-tools/handlers/click'
import { beginAction } from '../../page-tools/utils/network'

/**
 * jsdom 没有 Navigation API。按 Chrome 实测的事件顺序模拟：
 * 整页跳转只派发 navigate，被取消时中止 signal（preventDefault() 在派发结束后中止，派发结束后才调用则不能取消跳转）；intercept() 接管的跳转在处理期间 transition 非空，transition.to 与事件的
 * destination 是同一对象，派发 navigatesuccess 时 transition 仍未清空；
 * 跳转期间发生同文档跳转时，先中止前一次的 signal，再派发自己的 navigate，而原来的整页跳转仍会完成
 */
class FakeNavigation extends EventTarget {
  transition: { to: object } | null = null
  private ongoing?: AbortController

  /** 对应 window.stop() */
  stop() {
    this.ongoing?.abort()
  }

  navigate(url: string, options: { sameDocument?: boolean; downloadRequest?: string } = {}) {
    this.ongoing?.abort()
    const controller = (this.ongoing = new AbortController())
    const event = Object.assign(new Event('navigate', { cancelable: true }), {
      destination: { url: new URL(url, location.href).href, sameDocument: options.sameDocument ?? false },
      downloadRequest: options.downloadRequest ?? null,
      signal: controller.signal
    })
    if (!this.dispatchEvent(event)) controller.abort()
    return {
      cancel: () => controller.abort(),
      intercept: () => (this.transition = { to: event.destination })
    }
  }
}

// 请求记录在首次动作时包装 window.fetch，须在此之前替换
window.fetch = async () => new Response('ok')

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
    signal: new AbortController().signal,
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
    expect(state.waitResult).toContain('页面尚未切换')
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

  it('复现：页面更早注册的 navigate 监听器已取消跳转；步骤 click；期望不等到上限', async () => {
    navigation.addEventListener('navigate', () => navigation.stop(), { once: true })
    const { elapsed, state } = await clickWith(() => navigation.navigate('/orders'))
    expect(elapsed).toBeLessThan(3000)
    expect(state.waitResult).toBeUndefined()
  })

  it('复现：页面更早注册的 navigate 监听器改跳其他页面；步骤 click；期望等待改跳后的页面', async () => {
    navigation.addEventListener('navigate', () => navigation.navigate('/login'), { once: true })
    const { elapsed, state } = await clickWith(() => navigation.navigate('/orders'))
    expect(elapsed).toBeGreaterThanOrEqual(8000)
    expect(state.waitResult).toContain('/login')
  })

  const toLogin = () => void navigation.navigate('/login', { sameDocument: true })
  /** 页面在点击时才注册监听器，晚于工具的监听器 */
  const clickWithGuard = (guard: (e: Event) => void) =>
    clickWith(() => {
      navigation.addEventListener('navigate', guard, { once: true })
      navigation.navigate('/orders')
    })

  it.each<[string, (e: Event) => void]>([
    ['在监听器中直接 pushState', toLogin],
    [
      'preventDefault() 后异步 pushState',
      (e) => {
        e.preventDefault()
        void Promise.resolve().then(toLogin)
      }
    ]
  ])('复现：路由守卫取消整页跳转，%s；步骤 click；期望不等到上限', async (_name, guard) => {
    const { elapsed, state } = await clickWithGuard(guard)
    expect(elapsed).toBeLessThan(3000)
    expect(state.waitResult).toBeUndefined()
  })

  it('路由守卫在派发结束后才调用 preventDefault()，跳转不会取消，仍等待', async () => {
    const { elapsed, state } = await clickWithGuard((e) =>
      setTimeout(() => {
        e.preventDefault()
        toLogin()
      }, 50)
    )
    expect(elapsed).toBeGreaterThanOrEqual(8000)
    expect(state.waitResult).toContain('/orders')
  })

  it('复现：与操作无关的定时器触发跳转；步骤 click；期望只说明期间页面发起了跳转，不归因于操作', async () => {
    const { state } = await clickWith(() => setTimeout(() => navigation.navigate('/orders'), 100))
    expect(state.waitResult).toContain('期间页面发起了到 /orders 的跳转或下载')
    expect(state.waitResult).not.toContain('操作已发起')
  })

  it.each([
    ['同文档跳转（pushState、hash）', () => navigation.navigate('/list#top', { sameDocument: true })],
    ['带 download 属性的链接', () => navigation.navigate('/report.csv', { downloadRequest: 'report.csv' })],
    ['mailto: 等交给外部程序的地址', () => navigation.navigate('mailto:a@example.com')],
    [
      '页面用 intercept() 接管、仍在处理中的跳转',
      () => {
        navigation.navigate('/detail').intercept()
      }
    ],
    [
      '页面用 intercept() 接管、已经完成的跳转',
      () => {
        navigation.navigate('/detail').intercept()
        navigation.dispatchEvent(new Event('navigatesuccess'))
        navigation.transition = null
      }
    ]
  ])('%s不会卸载页面，不等待', async (_name, onClick) => {
    const { elapsed, state } = await clickWith(onClick)
    expect(elapsed).toBeLessThan(3000)
    expect(state.waitResult).toBeUndefined()
  })

  it.each([
    ['其他地址', '/list?tab=1'],
    ['跳转的目标地址', '/orders']
  ])('复现：跳转请求进行期间页面用 replaceState 把地址栏改为%s；步骤 click；期望仍等待该跳转', async (_name, url) => {
    const before = location.href
    const { elapsed, state } = await clickWith(() => {
      navigation.navigate('/orders')
      navigation.navigate(url, { sameDocument: true })
      history.replaceState(null, '', url)
      navigation.dispatchEvent(new Event('navigatesuccess'))
    })
    history.replaceState(null, '', before)
    expect(elapsed).toBeGreaterThanOrEqual(8000)
    expect(state.waitResult).toContain('/orders')
  })

  it('复现：滚动动画结束后才开始等待，总时长超过 10 秒；步骤 beginAction 后 2 秒再 settle；期望写请求记录不丢失', async () => {
    const action = beginAction()
    await vi.advanceTimersByTimeAsync(2000)
    void window.fetch('/api/save', { method: 'POST' })
    navigation.navigate('/orders')
    const settling = action.settle()
    await vi.advanceTimersByTimeAsync(20_000)
    const settled = await settling
    expect(settled.waitResult).toContain('/orders')
    expect(settled.writeRequests).toEqual([expect.stringContaining('POST /api/save')])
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
