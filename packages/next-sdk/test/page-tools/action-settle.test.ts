import { shimUIEventView } from './ui-event-view-fixture'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ActionContext } from '../../page-tools/context'
import { handleClick } from '../../page-tools/handlers/click'
import { setPageAgentToolConfig } from '../../page-tools/tool-config'
import { beginAction } from '../../page-tools/utils/network'
import { handleScroll } from '../../page-tools/handlers/scroll'

// jsdom 没有实现 scrollIntoView 和 elementFromPoint，page-controller 的 clickElement 依赖这两个方法
beforeEach(() => {
  shimUIEventView()
  setPageAgentToolConfig({ executionMode: 'fast' }, { mode: 'replace' })
  Element.prototype.scrollIntoView = () => {}
  document.elementFromPoint = () => document.querySelector('button')
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

/** 模拟服务端延迟 delayMs 后返回 JSON 的接口 */
const slowFetch = (delayMs: number, body: unknown) =>
  (() =>
    new Promise((resolve) => setTimeout(() => resolve(new Response(JSON.stringify(body))), delayMs))) as typeof fetch

// jsdom 环境里能取到 Node 的 PerformanceObserver，它不会为模拟的请求产出条目；换成由用例上报条目的实现
type ResourceTimingCallback = (list: { getEntries: () => PerformanceEntry[] }) => void
const resourceTimingCallbacks: ResourceTimingCallback[] = []
class FakePerformanceObserver {
  static supportedEntryTypes = ['resource']
  constructor(callback: ResourceTimingCallback) {
    resourceTimingCallbacks.push(callback)
  }
  observe() {}
  disconnect() {}
}
/** 模拟浏览器在 fetch 响应体接收完毕时产出的 Resource Timing 条目 */
const reportResourceTiming = (href: string, startTime: number) => {
  const entry = { name: href, initiatorType: 'fetch', startTime } as unknown as PerformanceEntry
  resourceTimingCallbacks.forEach((callback) => callback({ getEntries: () => [entry] }))
}

/**
 * 模拟经网络返回的 JSON 接口：headersMs 后响应头到达，再过 bodyMs 响应体接收完毕并产出 Resource Timing 条目。
 * 合成的 Response 没有 url，这里补上请求地址，与浏览器返回的响应一致
 */
const networkFetch = (headersMs: number, bodyMs: number, body: unknown) =>
  ((input: RequestInfo | URL) => {
    const href = new URL(String(input), document.baseURI).href
    const startTime = performance.now()
    return new Promise<Response>((resolve) =>
      setTimeout(() => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            setTimeout(() => {
              controller.enqueue(new TextEncoder().encode(JSON.stringify(body)))
              controller.close()
              reportResourceTiming(href, startTime)
            }, bodyMs)
          }
        })
        const res = new Response(stream, { headers: { 'content-type': 'application/json' } })
        Object.defineProperty(res, 'url', { value: href })
        resolve(res)
      }, headersMs)
    )
  }) as typeof fetch

/**
 * 不会结束的非 SSE 流式响应（如以 text/plain 返回的生成接口），每 20ms 产出一块。
 * sourceCancelled 在源流被取消时落定，对应浏览器里关闭网络连接、停止下载
 */
const endlessTextStream = () => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onCancel!: (value: string) => void
  const sourceCancelled = new Promise<string>((resolve) => (onCancel = resolve))
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull: (controller) =>
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            controller.enqueue(new TextEncoder().encode('token '))
            resolve()
          }, 20)
        }),
      cancel: () => {
        clearTimeout(timer)
        onCancel('源流已取消')
      }
    }),
    { headers: { 'content-type': 'text/plain' } }
  )
  return { response, sourceCancelled }
}

/** promise 在 ms 内落定时返回其结果，否则返回「超时」 */
const withinMs = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, new Promise<string>((resolve) => setTimeout(() => resolve('超时'), ms))])

// 页面上的 window.fetch 只赋值一次（动作首次执行时会包装它），各用例通过 fetchImpl 切换接口行为
let fetchImpl: typeof fetch
// jsdom 的 XHR 会发出真实网络请求；原型上的 send 同样只替换一次，由 xhrSendImpl 决定请求何时结束
let xhrSendImpl: (xhr: XMLHttpRequest) => void
// 替换后的 send 不经过 jsdom 的状态机，用实例属性模拟 readyState：send 后为 OPENED，完成时为 DONE
const xhrState = new WeakMap<XMLHttpRequest, number>()
beforeAll(() => {
  window.PerformanceObserver = FakePerformanceObserver as unknown as typeof PerformanceObserver
  window.fetch = ((...args: Parameters<typeof fetch>) => fetchImpl(...args)) as typeof fetch
  // jsdom 的状态机没有前进，它的 open 不会派发下面的事件。按规范，对已收到响应头的 XHR 调用 open() 时，
  // 状态改回 OPENED，并在 open() 返回前同步派发 readystatechange
  const jsdomOpen = XMLHttpRequest.prototype.open as (...args: unknown[]) => void
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    jsdomOpen.apply(this, args)
    if ((xhrState.get(this) ?? XMLHttpRequest.OPENED) > XMLHttpRequest.OPENED) {
      xhrState.set(this, XMLHttpRequest.OPENED)
      this.dispatchEvent(new Event('readystatechange'))
    }
  } as XMLHttpRequest['open']
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest) {
    xhrState.set(this, XMLHttpRequest.OPENED)
    Object.defineProperty(this, 'readyState', { configurable: true, get: () => xhrState.get(this) })
    xhrSendImpl(this)
  }
})

/** 模拟 XHR 在 delayMs 后完成：按规范先派发 load，再派发 loadend */
const xhrLoadAfter = (delayMs: number) => (xhr: XMLHttpRequest) =>
  setTimeout(() => {
    xhrState.set(xhr, XMLHttpRequest.DONE)
    xhr.dispatchEvent(new ProgressEvent('load'))
    xhr.dispatchEvent(new ProgressEvent('loadend'))
  }, delayMs)

const contextFor = (el: HTMLElement, snapshots: string[]) =>
  ({
    signal: new AbortController().signal,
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
    fetchImpl = networkFetch(0, 600, { total: 5 })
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

  it('复现：点击后先显示加载态，300ms 后才发出请求；步骤 click；期望返回的页面状态里已有查询结果', async () => {
    setPageAgentToolConfig({ executionMode: 'simulated' })
    // clickElement 派发 click 后自带 200ms 等待，延迟 300ms 才能让请求落在 settle() 的 DOM 稳定等待期间
    fetchImpl = slowFetch(300, { total: 2 })
    document.body.innerHTML = '<button>查询</button><p id="out"></p>'
    const button = document.querySelector('button')!
    const out = document.getElementById('out')!
    button.addEventListener('click', () => {
      out.textContent = '加载中…'
      setTimeout(async () => {
        const data = await (await window.fetch('api/search')).json()
        out.textContent = `查询完成：共 ${data.total} 条`
      }, 300)
    })
    const snapshots: string[] = []

    await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('查询完成：共 2 条')
  })

  it('复现：点击前开始的轮询与点击发起的请求地址相同、在点击期间先完成；步骤 click；期望仍等到点击发起的请求完成', async () => {
    document.body.innerHTML = '<button>刷新</button><p id="out"></p>'
    const button = document.querySelector('button')!
    // 先执行一次动作，确保 window.fetch 已被包装
    await handleClick({ index: 0 }, contextFor(button, []))
    fetchImpl = networkFetch(0, 300, {})
    void window.fetch('api/status')
    fetchImpl = networkFetch(0, 800, { state: '已完成' })
    button.addEventListener('click', async () => {
      const data = await (await window.fetch('api/status')).json()
      document.getElementById('out')!.textContent = `任务${data.state}`
    })
    const snapshots: string[] = []

    await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('任务已完成')
  })

  it('复现：时钟精度较粗，动作前的同地址轮询与动作期间的请求开始时间截断为同一值，轮询先完成；步骤 click；期望仍等到动作期间的请求完成', async () => {
    document.body.innerHTML = '<button>刷新</button><p id="out"></p>'
    const button = document.querySelector('button')!
    await handleClick({ index: 0 }, contextFor(button, []))
    // 浏览器按精度截断 performance.now() 与条目的 startTime；冻结时钟，模拟轮询、动作开始与动作请求落在同一个精度区间
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000)
    try {
      fetchImpl = networkFetch(0, 300, {})
      void window.fetch('api/status')
      fetchImpl = networkFetch(0, 800, { state: '已完成' })
      button.addEventListener('click', async () => {
        const data = await (await window.fetch('api/status')).json()
        document.getElementById('out')!.textContent = `任务${data.state}`
      })
      const snapshots: string[] = []

      await handleClick({ index: 0 }, contextFor(button, snapshots))

      expect(snapshots.at(-1)).toContain('任务已完成')
    } finally {
      clock.mockRestore()
    }
  })

  it('复现：页面调用 fetch(null)；步骤 页面自行请求；期望与原生 fetch 一样把 null 当作地址转发，不同步抛错', async () => {
    document.body.innerHTML = '<button>刷新</button>'
    // 先执行一次动作，确保 window.fetch 已被包装
    await handleClick({ index: 0 }, contextFor(document.querySelector('button')!, []))
    const inputs: unknown[] = []
    fetchImpl = ((input: RequestInfo | URL) => {
      inputs.push(input)
      return Promise.resolve(new Response('{}'))
    }) as typeof fetch

    const res = await window.fetch(null as unknown as string)

    expect(res.ok).toBe(true)
    expect(inputs).toEqual([null])
  })

  it('复现：页面在包装前安装的 fetch 封装给请求地址加上网关前缀，响应体 600ms 后才到；步骤 click；期望返回的页面状态里已有查询结果', async () => {
    // fetchImpl 位于工具的包装之下，相当于页面先安装的封装：工具看到的是 api/search，实际请求的是 /gateway/api/search
    fetchImpl = ((input: RequestInfo | URL) =>
      networkFetch(0, 600, { total: 4 })(`/gateway/${String(input)}`)) as typeof fetch
    document.body.innerHTML = '<button>查询</button><p id="out"></p>'
    const button = document.querySelector('button')!
    button.addEventListener('click', async () => {
      const data = await (await window.fetch('api/search')).json()
      document.getElementById('out')!.textContent = `查询完成：共 ${data.total} 条`
    })
    const snapshots: string[] = []
    const started = Date.now()

    const res = await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('查询完成：共 4 条')
    expect(Date.now() - started).toBeLessThan(1500)
    expect(res.content[0].text).not.toContain('请求未完成')
  })

  it('复现：页面在包装前安装的 fetch 封装同步抛错，页面捕获了异常；步骤 click；期望点击不等到上限，结果不列出没有发出的请求', async () => {
    fetchImpl = (() => {
      throw new TypeError('请求参数无效')
    }) as typeof fetch
    document.body.innerHTML = '<button>提交</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      try {
        void window.fetch('api/submit')
      } catch {
        // 页面自行处理异常
      }
    })
    const started = Date.now()

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    expect(Date.now() - started).toBeLessThan(1000)
    expect(res.content[0].text).not.toContain('请求未完成')
  })

  it('复现：点击后向同一地址先后发出两个请求，后发出的先完成；步骤 click；期望等到两个请求都完成且不等到上限', async () => {
    // 如向同一个 GraphQL 地址先后提交列表查询与统计查询：第一个响应体 800ms 后到，第二个 100ms 后到
    const bodyDelays = [800, 100]
    fetchImpl = ((input: RequestInfo | URL) => networkFetch(0, bodyDelays.shift()!, {})(input)) as typeof fetch
    document.body.innerHTML = '<button>查询</button><p id="list"></p><p id="stats"></p>'
    const button = document.querySelector('button')!
    button.addEventListener('click', async () => {
      void window
        .fetch('api/graphql')
        .then((res) => res.json())
        .then(() => (document.getElementById('list')!.textContent = '列表已加载'))
      await new Promise((resolve) => setTimeout(resolve, 50))
      await (await window.fetch('api/graphql')).json()
      document.getElementById('stats')!.textContent = '统计已加载'
    })
    const snapshots: string[] = []
    const started = Date.now()

    const res = await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('列表已加载')
    expect(snapshots.at(-1)).toContain('统计已加载')
    expect(Date.now() - started).toBeLessThan(1500)
    expect(res.content[0].text).not.toContain('请求未完成')
  })

  it('请求超过等待上限时照常返回，并在结果里列出未完成的请求和页面上的加载指示', async () => {
    fetchImpl = slowFetch(5_000, {})
    document.body.innerHTML = '<button>导出</button><div role="progressbar" aria-label="导出进度"></div>'
    const button = document.querySelector('button')!
    const progress = document.querySelector('[role="progressbar"]')!
    progress.remove()
    button.addEventListener('click', () => {
      document.body.append(progress)
      void window.fetch('/api/export?id=7')
    })
    const started = Date.now()

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    expect(Date.now() - started).toBeLessThan(3000)
    const text = res.content[0].text
    expect(text).toContain('仍有 1 个请求未完成')
    expect(text).toContain('GET /api/export?…（')
    expect(text).toContain('progressbar')
  })

  it('复现：未完成的请求 URL 带 access_token 或签名参数；步骤 click 且请求超过上限；期望结果只列出 origin 与路径，不含查询串和用户信息，省略处标出 …', async () => {
    fetchImpl = slowFetch(5_000, {})
    document.body.innerHTML = '<button>下载</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      void window.fetch('/api/export?id=7&access_token=SECRET-TOKEN#top')
      void window.fetch('https://user:pw@files.example.com/dl/report.csv?X-Amz-Signature=SIG-VALUE')
    })

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    const text = res.content[0].text
    expect(text).toContain('GET /api/export?…#…（')
    expect(text).toContain('GET https://…@files.example.com/dl/report.csv?…（')
    for (const secret of ['SECRET-TOKEN', 'access_token', 'SIG-VALUE', 'user:pw', '#top'])
      expect(text).not.toContain(secret)
  })

  it('复现：未完成的请求是 data: 地址或带路径参数；步骤 click 且请求超过上限；期望 data: 地址只列出协议，路径参数被省略', async () => {
    fetchImpl = slowFetch(5_000, {})
    document.body.innerHTML = '<button>预览</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      void window.fetch('data:text/plain,SECRET-DATA')
      void window.fetch('/p;jsessionid=SECRET-SESSION/list')
    })

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    const text = res.content[0].text
    expect(text).toContain('GET data:…（')
    expect(text).toContain('GET /p;…/list（')
    expect(text).not.toContain('SECRET')
  })

  it('复现：未完成的同源 XHR 地址带用户信息；步骤 click 且请求超过上限；期望用户信息处标出 …，不能与不带用户信息的地址相同', async () => {
    xhrSendImpl = xhrLoadAfter(5_000)
    document.body.innerHTML = '<button>报表</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', `${location.protocol}//admin:SECRET-PW@${location.host}/api/report`)
      xhr.send()
    })

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    const text = res.content[0].text
    expect(text).toContain(`GET ${location.protocol}//…@${location.host}/api/report（`)
    expect(text).not.toContain('SECRET-PW')
  })

  it('复现：页面有指向其他源的 <base>，点击发出相对地址的 fetch 与 XHR；步骤 click 且请求超过上限；期望列出 base 所在的 origin 与路径，不能显示为同源路径', async () => {
    fetchImpl = slowFetch(5_000, {})
    xhrSendImpl = xhrLoadAfter(5_000)
    const base = document.head.appendChild(document.createElement('base'))
    base.href = 'https://cdn.example/assets/'
    document.body.innerHTML = '<button>加载</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      void window.fetch('data.json?token=abc')
      const xhr = new XMLHttpRequest()
      xhr.open('POST', 'save')
      xhr.send()
    })

    try {
      const res = await handleClick({ index: 0 }, contextFor(button, []))

      const text = res.content[0].text
      expect(text).toContain('GET https://cdn.example/assets/data.json?…（')
      expect(text).toContain('POST https://cdn.example/assets/save（')
    } finally {
      base.remove()
    }
  })

  it('复现：点击发出不以 / 开头的相对地址后页面 pushState 切换路由；步骤 click 且请求超过上限；期望列出按发出请求时的页面地址解析的路径', async () => {
    fetchImpl = slowFetch(5_000, {})
    const original = location.href
    history.replaceState(null, '', '/app/list')
    document.body.innerHTML = '<button>详情</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      void window.fetch('items?page=2')
      history.pushState(null, '', '/detail/7')
    })

    try {
      const res = await handleClick({ index: 0 }, contextFor(button, []))

      expect(res.content[0].text).toContain('GET /app/items?…（')
    } finally {
      history.replaceState(null, '', original)
    }
  })

  it('未完成的请求地址没有被省略的部分时不加标记，路径过长时截断后保留查询串标记', async () => {
    fetchImpl = slowFetch(5_000, {})
    const longPath = `/api/${'segment/'.repeat(12)}end`
    document.body.innerHTML = '<button>刷新</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      void window.fetch('/api/list')
      void window.fetch('/p;/list')
      void window.fetch(`${longPath}?page=2`)
    })

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    const text = res.content[0].text
    expect(text).toContain('GET /api/list（')
    expect(text).toContain('GET /p;/list（')
    expect(text).toContain(`GET ${longPath.slice(0, 79)}…?…（`)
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
    // 先执行一次动作，确保 window.fetch 已被包装
    await handleClick({ index: 0 }, contextFor(button, []))
    void window.fetch('api/poll')
    const started = Date.now()

    await handleClick({ index: 0 }, contextFor(button, []))

    expect(Date.now() - started).toBeLessThan(1500)
  })

  it('复现：点击建立不结束的 text/plain 流，页面读一块后取消；步骤 click；期望动作结束后源流被取消（停止下载）', async () => {
    const stream = endlessTextStream()
    fetchImpl = (async () => stream.response) as typeof fetch
    document.body.innerHTML = '<button>生成</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', async () => {
      const reader = (await window.fetch('api/generate')).body!.getReader()
      await reader.read()
      void reader.cancel()
    })

    await handleClick({ index: 0 }, contextFor(button, []))

    expect(await withinMs(stream.sourceCancelled, 300)).toBe('源流已取消')
  })

  it('复现：动作之外页面建立不结束的 text/plain 流并在读一块后取消；步骤 页面自行请求；期望源流立即被取消', async () => {
    document.body.innerHTML = '<button>展开</button>'
    // 先执行一次动作，确保 window.fetch 已被包装
    await handleClick({ index: 0 }, contextFor(document.querySelector('button')!, []))
    const stream = endlessTextStream()
    fetchImpl = (async () => stream.response) as typeof fetch

    const reader = (await window.fetch('api/generate')).body!.getReader()
    await reader.read()
    void reader.cancel()

    expect(await withinMs(stream.sourceCancelled, 300)).toBe('源流已取消')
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

  it('复现：页面在第一个 XHR 的 load 处理函数里复用同一个对象请求下一页；步骤 click；期望返回的页面状态里已有第 2 页', async () => {
    document.body.innerHTML = '<button>加载</button><p id="out"></p>'
    const button = document.querySelector('button')!
    const out = document.getElementById('out')!
    button.addEventListener('click', () => {
      const xhr = new XMLHttpRequest()
      let page = 1
      xhr.addEventListener('load', () => {
        out.textContent = `第 ${page} 页`
        if (page++ === 1) {
          xhrSendImpl = xhrLoadAfter(500)
          xhr.open('GET', 'api/list?page=2')
          xhr.send()
        }
      })
      xhrSendImpl = xhrLoadAfter(100)
      xhr.open('GET', 'api/list?page=1')
      xhr.send()
    })
    const snapshots: string[] = []

    await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('第 2 页')
  })

  it('复现：页面对进行中的 XHR 重复调用 send 并捕获 InvalidStateError；步骤 click；期望仍等到第一个请求完成', async () => {
    document.body.innerHTML = '<button>加载</button><p id="out"></p>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', 'api/list')
      xhr.addEventListener('load', () => (document.getElementById('out')!.textContent = '加载完成'))
      xhrSendImpl = xhrLoadAfter(500)
      xhr.send()
      // 按规范，请求进行中再次 send 会抛出 InvalidStateError，第一个请求继续进行
      xhrSendImpl = () => {
        throw new DOMException('The object is in an invalid state.', 'InvalidStateError')
      }
      try {
        xhr.send()
      } catch {
        // 页面自行处理异常
      }
    })
    const snapshots: string[] = []

    await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('加载完成')
  })

  it('复现：页面对进行中的 XHR 再次调用 open 后不再 send；步骤 click；期望点击不等到上限，结果不列出被终止的请求', async () => {
    // 按规范，open() 会终止进行中的请求且不派发 loadend；模拟的请求永远不会完成
    xhrSendImpl = () => {}
    document.body.innerHTML = '<button>切换</button>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', 'api/tab?name=a')
      xhr.send()
      xhr.open('GET', 'api/tab?name=b')
    })
    const started = Date.now()

    const res = await handleClick({ index: 0 }, contextFor(button, []))

    expect(Date.now() - started).toBeLessThan(1000)
    expect(res.content[0].text).not.toContain('请求未完成')
  })

  it('复现：页面对正在接收响应体的 XHR 再次调用 open，在 open 同步派发的 readystatechange 里 send；步骤 click；期望等到新请求完成', async () => {
    document.body.innerHTML = '<button>切换</button><p id="out"></p>'
    const button = document.querySelector('button')!
    button.addEventListener('click', () => {
      const xhr = new XMLHttpRequest()
      let switching = false
      xhr.addEventListener('readystatechange', () => {
        if (!switching || xhr.readyState !== XMLHttpRequest.OPENED) return
        switching = false
        xhrSendImpl = xhrLoadAfter(500)
        xhr.send()
      })
      xhr.addEventListener('load', () => (document.getElementById('out')!.textContent = '已切换到 b'))
      // 请求 a 收到响应头后一直在接收响应体
      xhrSendImpl = (target) => xhrState.set(target, XMLHttpRequest.LOADING)
      xhr.open('GET', 'api/tab?name=a')
      xhr.send()
      switching = true
      xhr.open('GET', 'api/tab?name=b')
    })
    const snapshots: string[] = []

    await handleClick({ index: 0 }, contextFor(button, snapshots))

    expect(snapshots.at(-1)).toContain('已切换到 b')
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
      // handleScroll 在 scrollBy 之后才订阅 scrollend，因此通过微任务派发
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
    expect(res.content[0].text).toContain('仍有 1 个请求未完成：GET /api/list?…（')
  })

  /** 自绘时间线：文档不能原生滚动，滚轮处理函数拦截事件，请求 500ms 返回后才渲染下一页 */
  function wheelLoadedTimeline() {
    // jsdom 下文档 scrollHeight 为 0，window.scrollBy 不产生位移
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
    return timeline
  }

  it('复现：自绘时间线在滚轮处理函数里请求下一页；步骤 scroll(index=时间线, down)；期望返回的页面状态里已有下一页内容', async () => {
    const timeline = wheelLoadedTimeline()
    const snapshots: string[] = []

    await handleScroll({ index: 0, down: true }, contextFor(timeline, snapshots))

    expect(snapshots.at(-1)).toContain('第 21–40 行')
  })

  it('复现：自绘时间线加载下一页后页面把窗口滚动到 120px；步骤 scroll(index=时间线, down)；期望结果说明等待期间滚动位置的变化', async () => {
    const timeline = wheelLoadedTimeline()
    const scrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
    timeline.addEventListener('wheel', async () => {
      await window.fetch('api/timeline?offset=20')
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 120 })
    })

    try {
      const res = await handleScroll({ index: 0, down: true }, contextFor(timeline, []))

      expect(res.content[0].text).toContain('页面内容有变化')
      expect(res.content[0].text).toContain('等待页面更新期间滚动位置变化了 120px')
    } finally {
      if (scrollY) Object.defineProperty(window, 'scrollY', scrollY)
      else delete (window as { scrollY?: number }).scrollY
    }
  })

  it('复现：自绘时间线拦截滚轮后等请求返回才渲染下一页；步骤 scroll(index=时间线, down)；期望结果说明页面内容有变化，不提示可能已到达底部', async () => {
    const timeline = wheelLoadedTimeline()

    const res = await handleScroll({ index: 0, down: true }, contextFor(timeline, []))

    expect(res.content[0].text).toContain('页面内容有变化')
    expect(res.content[0].text).not.toContain('可能已到达')
  })
})

describe('fast 等待、取消与绝对预算', () => {
  it.each([80, 300])('fast 捕获延迟 %d ms 请求（300ms 场景提供 aria-busy）', async (delay) => {
    fetchImpl = slowFetch(80, { ok: true })
    document.body.innerHTML = '<button>执行</button><p id="out"></p>'
    const button = document.querySelector('button')!,
      out = document.querySelector('p')!
    button.addEventListener('click', () => {
      if (delay === 300) out.setAttribute('aria-busy', 'true')
      setTimeout(async () => {
        await window.fetch('/late')
        out.textContent = '完成'
        out.removeAttribute('aria-busy')
      }, delay)
    })
    const snapshots: string[] = []
    await handleClick({ index: 0 }, contextFor(button, snapshots))
    expect(snapshots.at(-1)).toContain('完成')
  })
  it('网络耗尽绝对 deadline 后不继续等 DOM 静默', async () => {
    document.body.innerHTML = '<div aria-busy="true">加载中</div>'
    const started = Date.now()
    const scope = beginAction({ maxWaitMs: 2000, deadlineMs: started + 120 })
    await scope.settle()
    expect(Date.now() - started).toBeLessThan(200)
    scope.dispose()
  })
  it('取消快速退出 DOM 与网络等待', async () => {
    document.body.innerHTML = '<div aria-busy="true">加载中</div>'
    let cancelled = false
    const started = Date.now(),
      scope = beginAction({ isCancelled: () => cancelled })
    setTimeout(() => {
      cancelled = true
    }, 40)
    await scope.settle()
    expect(Date.now() - started).toBeLessThan(120)
  })
  it('超过 10s 的长批次仍追踪后续请求，dispose 幂等', async () => {
    vi.useFakeTimers()
    try {
      fetchImpl = slowFetch(300, {})
      const scope = beginAction({ abandonMs: 30_000 })
      await vi.advanceTimersByTimeAsync(11_000)
      const pending = window.fetch('/long-batch')
      let finished = false
      const settled = scope.settle().then(() => {
        finished = true
      })
      await vi.advanceTimersByTimeAsync(200)
      expect(finished).toBe(false)
      await vi.advanceTimersByTimeAsync(400)
      await pending
      await settled
      expect(finished).toBe(true)
      scope.dispose()
      scope.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

it.each(['self', 'ancestor'])('复现：opacity:0 的 %s 加载指示不应该耗尽等待预算', async (where) => {
  document.body.innerHTML =
    where === 'self'
      ? '<div role="progressbar" style="opacity:0"></div>'
      : '<div style="opacity:0"><div role="progressbar"></div></div>'
  const start = Date.now(),
    scope = beginAction({ maxWaitMs: 500 })
  await scope.settle()
  expect(Date.now() - start).toBeLessThan(350)
})

it('复现：旧请求超时只保留提示，新请求仍有独立的两秒等待预算', async () => {
  vi.useFakeTimers()
  const scope = beginAction()
  try {
    fetchImpl = slowFetch(10000, {})
    void window.fetch('/old')
    const first = scope.wait()
    await vi.advanceTimersByTimeAsync(2000)
    expect(await first).toContain('/old')
    const second = scope.wait()
    await vi.advanceTimersByTimeAsync(200)
    expect(await second).toContain('/old')
    void window.fetch('/new')
    let finished = false
    const last = scope.settle().then((note) => {
      finished = true
      return note
    })
    await vi.advanceTimersByTimeAsync(1900)
    expect(finished).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    expect((await last).waitResult).toContain('/new')
  } finally {
    scope.dispose()
    vi.useRealTimers()
  }
})

it('复现：常驻加载和新增确定进度条不阻塞，新增不定进度条只消耗一次预算', async () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div aria-busy="true"></div><div role="progressbar"></div>'
  const scope = beginAction()
  try {
    document.body.insertAdjacentHTML('beforeend', '<div role="progressbar" aria-valuenow="50"></div>')
    const first = scope.wait()
    await vi.advanceTimersByTimeAsync(250)
    expect(await first).toBeUndefined()
    document.querySelector('[aria-valuenow]')!.removeAttribute('aria-valuenow')
    const second = scope.wait()
    await vi.advanceTimersByTimeAsync(2000)
    expect(await second).toContain('progressbar')
    const last = scope.settle()
    await vi.advanceTimersByTimeAsync(250)
    expect((await last).waitResult).toContain('progressbar')
  } finally {
    scope.dispose()
    vi.useRealTimers()
  }
})

it('复现：带 busy 的确定进度条不阻塞，基线进度条隐藏再显示后参与等待', async () => {
  document.body.innerHTML = '<div role="progressbar"></div>'
  const progress = document.querySelector('div')!
  const action = beginAction(50)
  try {
    document.body.insertAdjacentHTML('beforeend', '<div role="progressbar" aria-valuenow="30" aria-busy="true"></div>')
    expect(await action.wait()).toBeUndefined()
    progress.hidden = true
    await Promise.resolve()
    progress.hidden = false
    expect(await action.wait()).toContain('progressbar')
  } finally {
    action.dispose()
  }
})
