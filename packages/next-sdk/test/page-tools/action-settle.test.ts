import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { ActionContext } from '../../page-tools/context'
import { handleClick } from '../../page-tools/handlers/click'
import { handleScroll } from '../../page-tools/handlers/scroll'

// jsdom 没有 scrollIntoView / elementFromPoint，page-controller 的 clickElement 依赖二者
beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}
  document.elementFromPoint = () => document.querySelector('button')
})

afterEach(() => {
  document.body.innerHTML = ''
})

/** 模拟服务端延迟 delayMs 后返回 JSON 的接口 */
const slowFetch = (delayMs: number, body: unknown) =>
  (() =>
    new Promise((resolve) => setTimeout(() => resolve(new Response(JSON.stringify(body))), delayMs))) as typeof fetch

// 页面上的 window.fetch 只赋值一次（动作首次执行时会包装它），各用例通过 fetchImpl 切换接口行为
let fetchImpl: typeof fetch
// jsdom 的 XHR 会发出真实网络请求；原型上的 send 同样只替换一次，由 xhrSendImpl 决定请求何时结束
let xhrSendImpl: (xhr: XMLHttpRequest) => void
beforeAll(() => {
  window.fetch = ((...args: Parameters<typeof fetch>) => fetchImpl(...args)) as typeof fetch
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest) {
    xhrSendImpl(this)
  }
})

/** 模拟 XHR 在 delayMs 后完成 */
const xhrLoadAfter = (delayMs: number) => (xhr: XMLHttpRequest) =>
  setTimeout(() => {
    xhr.dispatchEvent(new ProgressEvent('load'))
    xhr.dispatchEvent(new ProgressEvent('loadend'))
  }, delayMs)

const contextFor = (el: HTMLElement, snapshots: string[]) =>
  ({
    resolveRefOrError: async () => ({ ok: true, el }),
    buildBrowserStateResponse: async () => {
      snapshots.push(document.body.textContent ?? '')
      return { content: [{ type: 'text' as const, text: 'state' }] }
    },
    actionError: async (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true })
  }) as unknown as ActionContext

describe('handleClick - 点击后等待页面请求完成再返回状态', () => {
  it('复现：点击触发的接口 800ms 后返回；步骤 click；期望返回的页面状态里已有查询结果', async () => {
    fetchImpl = slowFetch(800, { total: 3 })
    document.body.innerHTML = '<button>查询</button><p id="out"></p>'
    const button = document.querySelector('button')!
    button.addEventListener('click', async () => {
      document.getElementById('out')!.textContent = '搜索中…'
      const data = await (await window.fetch('api/search')).json()
      document.getElementById('out')!.textContent = `查询完成：共 ${data.total} 条`
    })
    const snapshots: string[] = []

    await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('查询完成：共 3 条')
  })

  it('复现：接口响应头立即返回、响应体 600ms 后才到；步骤 click；期望返回的页面状态里已有查询结果', async () => {
    fetchImpl = (() => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          setTimeout(() => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ total: 5 })))
            controller.close()
          }, 600)
        }
      })
      return Promise.resolve(new Response(body, { headers: { 'content-type': 'application/json' } }))
    }) as typeof fetch
    document.body.innerHTML = '<button>查询</button><p id="out"></p>'
    const button = document.querySelector('button')!
    button.addEventListener('click', async () => {
      document.getElementById('out')!.textContent = '搜索中…'
      const data = await (await window.fetch('api/search')).json()
      document.getElementById('out')!.textContent = `查询完成：共 ${data.total} 条`
    })
    const snapshots: string[] = []

    await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('查询完成：共 5 条')
  })

  it('请求超过等待上限时照常返回，并在结果里列出未完成的请求和页面上的加载指示', async () => {
    fetchImpl = slowFetch(5_000, {})
    document.body.innerHTML = '<button>导出</button><div role="progressbar" aria-label="导出进度"></div>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => void window.fetch('/api/export?id=7'))
    const started = Date.now()

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    expect(Date.now() - started).toBeLessThan(3000)
    const text = res.content[0].text
    expect(text).toContain('仍有 1 个请求未完成')
    expect(text).toContain('GET /api/export?id=7')
    expect(text).toContain('progressbar')
  })

  it('动作发起的 SSE 只计到响应头，不拖慢点击返回', async () => {
    fetchImpl = (() =>
      Promise.resolve(
        new Response(new ReadableStream<Uint8Array>({ start() {} }), {
          headers: { 'content-type': 'text/event-stream' }
        })
      )) as typeof fetch
    document.body.innerHTML = '<button>订阅</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => void window.fetch('/api/events'))
    const started = Date.now()

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    expect(Date.now() - started).toBeLessThan(1000)
    expect(res.content[0].text).not.toContain('请求未完成')
  })

  it('点击前就在进行的请求（如轮询）不拖慢点击返回', async () => {
    fetchImpl = slowFetch(10_000, {})
    document.body.innerHTML = '<button>展开</button>'
    const button = document.querySelector('button')!
    // 先执行一次动作，确保之后页面发出的请求都被计数
    await handleClick({ index: 0 }, contextFor(button, []))
    void window.fetch('api/poll')
    const started = Date.now()

    await handleClick({ index: 0 }, contextFor(button, []))

    expect(Date.now() - started).toBeLessThan(1500)
  })

  it('复现：页面的 fetch 封装返回响应体已被读取的 Response；步骤 click；期望页面的 fetch 照常成功，点击不等到上限', async () => {
    fetchImpl = (async () => {
      const res = new Response('{}')
      await res.text()
      return res
    }) as typeof fetch
    document.body.innerHTML = '<button>保存</button><p id="out"></p>'
    const button = document.querySelector('button')!
    const out = document.getElementById('out')!
    button.addEventListener('click', () => {
      window.fetch('api/save').then(
        () => (out.textContent = '已保存'),
        () => (out.textContent = '保存失败')
      )
    })
    const snapshots: string[] = []
    const started = Date.now()

    const res = await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('已保存')
    expect(Date.now() - started).toBeLessThan(1000)
    expect(res.content[0].text).not.toContain('请求未完成')
  })

  it('点击触发的 XHR 800ms 后返回时，返回的页面状态里已有查询结果', async () => {
    xhrSendImpl = xhrLoadAfter(800)
    document.body.innerHTML = '<button>查询</button><p id="out"></p>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', 'api/search')
      xhr.addEventListener('load', () => (document.getElementById('out')!.textContent = '查询完成'))
      xhr.send()
    })
    const snapshots: string[] = []

    await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('查询完成')
  })

  it('复现：页面对 XHR 调用 send 时抛出 InvalidStateError；步骤 click；期望点击不等到上限，结果不列出没有发出的请求', async () => {
    xhrSendImpl = () => {
      throw new DOMException('The object is in an invalid state.', 'InvalidStateError')
    }
    document.body.innerHTML = '<button>提交</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      try {
        new XMLHttpRequest().send()
      } catch {
        // 页面自行处理异常
      }
    })
    const started = Date.now()

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    expect(Date.now() - started).toBeLessThan(1000)
    expect(res.content[0].text).not.toContain('请求未完成')
  })
})

/** jsdom 没有布局：用实例属性模拟可滚动容器，内容高度可在用例中改变（模拟加载更多） */
function scrollableBox(scrollHeight: number, clientHeight = 200) {
  const box = document.createElement('div')
  box.style.overflowY = 'auto'
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: clientHeight })
  Object.defineProperty(box, 'scrollTop', { configurable: true, writable: true, value: 0 })
  setScrollHeight(box, scrollHeight)
  return box
}
const setScrollHeight = (box: HTMLElement, value: number) =>
  Object.defineProperty(box, 'scrollHeight', { configurable: true, value })

describe('handleScroll - 滚动后等待页面请求完成再返回状态', () => {
  beforeEach(() => {
    Element.prototype.scrollBy = function (this: Element, opts?: ScrollToOptions | number) {
      const top = typeof opts === 'object' ? (opts.top ?? 0) : 0
      this.scrollTop = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, this.scrollTop + top))
      // handleScroll 在 scrollBy 之后才订阅 scrollend，放到微任务里派发
      queueMicrotask(() => this.dispatchEvent(new Event('scrollend')))
    } as Element['scrollBy']
  })

  it('复现：滚动 300px 后页面请求数据并把列表重置回顶部；步骤 scroll(down)；期望报告滚动了 300px 并说明位置在等待期间变化，不报已到达边界', async () => {
    fetchImpl = slowFetch(300, {})
    const box = scrollableBox(2000)
    document.body.append(box)
    box.addEventListener('scrollend', async () => {
      await window.fetch('api/list?page=1')
      box.scrollTop = 0
      box.textContent = '新列表'
    })

    const res = await handleScroll({ index: 0, down: true, pixels: 300 }, contextFor(box, []))

    const text = res.content[0].text
    expect(text).toContain('垂直滚动 300px')
    expect(text).toContain('等待页面更新期间滚动位置变化了 -300px')
    expect(text).toContain('scrollY=0px')
    expect(text).not.toContain('已到达')
  })

  it('滚到底部触发加载更多、新内容返回后，不报已到达底部', async () => {
    fetchImpl = slowFetch(300, {})
    const box = scrollableBox(500)
    document.body.append(box)
    box.addEventListener('scrollend', async () => {
      await window.fetch('api/list?page=2')
      setScrollHeight(box, 1500)
    })

    const res = await handleScroll({ index: 0, down: true, pixels: 300 }, contextFor(box, []))

    expect(res.content[0].text).toContain('垂直滚动 300px')
    expect(res.content[0].text).not.toContain('已到达底部')
  })

  it('加载更多的请求超过等待上限时，滚动结果里列出未完成的请求', async () => {
    fetchImpl = slowFetch(5_000, {})
    const box = scrollableBox(2000)
    document.body.append(box)
    box.addEventListener('scrollend', () => void window.fetch('/api/list?page=3'))

    const res = await handleScroll({ index: 0, down: true, pixels: 300 }, contextFor(box, []))

    expect(res.content[0].text).toContain('垂直滚动 300px')
    expect(res.content[0].text).toContain('仍有 1 个请求未完成：GET /api/list?page=3')
  })

  it('复现：自绘时间线在滚轮处理函数里请求下一页；步骤 scroll(index=时间线, down)；期望返回的页面状态里已有下一页内容', async () => {
    // 文档本身不可滚动（jsdom 下 scrollHeight 为 0），window.scrollBy 不产生位移
    window.scrollBy = (() =>
      queueMicrotask(() => document.dispatchEvent(new Event('scrollend')))) as typeof window.scrollBy
    fetchImpl = slowFetch(500, { rows: 20 })
    document.body.innerHTML = '<div id="timeline">第 1–20 行</div>'
    const timeline = document.getElementById('timeline')!
    timeline.addEventListener('wheel', async (e) => {
      e.preventDefault()
      const data = await (await window.fetch('api/timeline?offset=20')).json()
      timeline.textContent = `第 21–${20 + data.rows} 行`
    })
    const snapshots: string[] = []

    await handleScroll({ index: 0, down: true }, contextFor(timeline, snapshots))

    expect(snapshots.at(-1)).toContain('第 21–40 行')
  })
})
