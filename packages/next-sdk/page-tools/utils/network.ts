import { withStateFields } from '../context'
import { waitForDomSettled } from './dom'

interface TrackedRequest {
  method: string
  url: string
  startedAt: number
}

// 记录进行中的 fetch 与 XHR 请求，键为单调递增编号；只登记动作期间开始的请求
const inflight = new Map<number, TrackedRequest>()
let seq = 0
let installed = false
// 进行中的动作数：从 beginAction() 到 settle() 结束
let activeActions = 0
// 正在读取的 fetch 响应副本，所有动作结束时取消
const bodyReaders = new Map<number, ReadableStreamDefaultReader<Uint8Array>>()
const xhrRequestInfo = new WeakMap<XMLHttpRequest, { method: string; url: string }>()
// 每个 XHR 当前登记中的请求，值为结束登记的函数
const xhrPending = new WeakMap<XMLHttpRequest, () => void>()
// handler 在 beginAction() 之后提前返回或抛错时不会调用 settle()；超过该时间仍未结束的动作按已结束处理
const ABANDONED_ACTION_MS = 10_000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 没有进行中的动作时不登记，返回 undefined */
function track(method: string, url: string): number | undefined {
  if (activeActions === 0) return undefined
  const id = ++seq
  inflight.set(id, { method: method.toUpperCase(), url, startedAt: Date.now() })
  return id
}

function endAction() {
  if (--activeActions > 0) return
  // 后续动作只等待自己期间开始的请求，不需要这些副本；
  // 如果副本继续读取，页面对响应体调用 cancel() 将无法传到源流，不结束的流会一直下载
  for (const [id, reader] of bodyReaders) {
    reader.cancel().catch(() => undefined)
    inflight.delete(id)
  }
  bodyReaders.clear()
}

function fetchTarget(args: Parameters<typeof fetch>): { method: string; url: string } {
  const [input, init] = args
  const request = typeof input === 'object' && 'url' in input ? input : undefined
  const url = typeof input === 'string' ? input : request ? request.url : String(input)
  return { method: init?.method ?? request?.method ?? 'GET', url }
}

/**
 * fetch 的 Promise 在响应头到达时就落定，但页面要等响应体收完才能渲染结果，因此读完响应副本才算结束；
 * 当所有动作都结束时，endAction 会取消副本读取。SSE 等流式响应不会结束，只计到响应头。
 * 此函数不能抛错：它在包装后 fetch 的成功回调里执行，抛错会导致页面的 fetch 失败。
 */
function trackBody(res: Response, id: number) {
  const done = () => {
    bodyReaders.delete(id)
    inflight.delete(id)
  }
  try {
    if (!res.body || /text\/event-stream/i.test(res.headers.get('content-type') ?? '')) return done()
    // 页面在包装前安装的 fetch 封装可能返回响应体已读或已锁定的 Response，此时 clone() 会抛错，按已结束处理
    const reader = res.clone().body!.getReader()
    bodyReaders.set(id, reader)
    const pump = (): Promise<void> => reader.read().then(({ done }) => (done ? undefined : pump()))
    void pump()
      .catch(() => undefined)
      .then(done)
  } catch {
    done()
  }
}

function installRequestTracker() {
  if (installed) return
  installed = true
  const originalFetch = window.fetch
  if (typeof originalFetch === 'function') {
    window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
      const { method, url } = fetchTarget(args)
      const id = track(method, url)
      const result = originalFetch.apply(this, args)
      // 动作之外的请求原样返回，不读取副本
      if (id === undefined) return result
      return result.then(
        (res) => {
          trackBody(res, id)
          return res
        },
        (err) => {
          inflight.delete(id)
          throw err
        }
      )
    } as typeof fetch
  }
  const xhrProto = window.XMLHttpRequest?.prototype
  if (xhrProto) {
    const originalOpen = xhrProto.open
    xhrProto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
      xhrRequestInfo.set(this, { method: String(args[0]), url: String(args[1]) })
      return (originalOpen as (...a: unknown[]) => void).apply(this, args)
    } as XMLHttpRequest['open']
    const originalSend = xhrProto.send
    xhrProto.send = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
      const info = xhrRequestInfo.get(this) ?? { method: 'GET', url: '' }
      // 同一个 XHR 再次 send 说明上一个请求已结束（open 会终止进行中的请求）
      xhrPending.get(this)?.()
      const id = track(info.method, info.url)
      if (id === undefined) return originalSend.apply(this, args)
      const finish = () => {
        this.removeEventListener('loadend', onLoadEnd)
        if (xhrPending.get(this) === finish) xhrPending.delete(this)
        inflight.delete(id)
      }
      // 页面在 load 或 readystatechange 处理函数里复用该 XHR 再次 send 时，上一个请求的 loadend 会在之后派发，
      // 此时 readyState 不是 DONE，不属于本次请求；正常完成、abort、超时或出错时，loadend 派发时的 readyState 都是 DONE
      const onLoadEnd = () => {
        if (this.readyState === XMLHttpRequest.DONE) finish()
      }
      this.addEventListener('loadend', onLoadEnd)
      xhrPending.set(this, finish)
      try {
        return originalSend.apply(this, args)
      } catch (err) {
        // 未 open、重复 send 时同步抛出 InvalidStateError，请求没有发出，不会触发 loadend
        finish()
        throw err
      }
    }
  }
}

/**
 * 请求地址不会显示在页面上，且查询串、hash 与用户信息常包含 token 或签名，不能发给模型：
 * 同源请求只保留路径，跨域请求保留 origin + 路径
 */
function displayUrl(url: string): string {
  let shown: string
  try {
    const parsed = new URL(url, location.href)
    shown = parsed.origin === location.origin ? parsed.pathname : parsed.origin + parsed.pathname
  } catch {
    shown = url.split(/[?#]/)[0]
  }
  return shown.length > 80 ? `${shown.slice(0, 77)}...` : shown
}

const LOADING_INDICATOR_SELECTOR = '[aria-busy="true"], [role="progressbar"]'

function visibleLoadingIndicators(): string[] {
  const found = new Set<string>()
  document.querySelectorAll(LOADING_INDICATOR_SELECTOR).forEach((el) => {
    if (el.closest('[hidden], [aria-hidden="true"]')) return
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return
    found.add(el.getAttribute('role') === 'progressbar' ? 'progressbar' : 'aria-busy')
  })
  return [...found]
}

/** 等待结束时如果仍有动作期间发起的请求未完成，生成返回给模型的说明；全部完成则返回 undefined */
function describePending(firstId: number, waitedMs: number): string | undefined {
  const now = Date.now()
  const pending = [...inflight].filter(([id]) => id >= firstId).map(([, req]) => req)
  if (pending.length === 0) return undefined
  const listed = pending
    .slice(0, 3)
    .map((req) => `${req.method} ${displayUrl(req.url)}（已 ${((now - req.startedAt) / 1000).toFixed(1)}s）`)
  const more = pending.length > 3 ? ` 等 ${pending.length} 个` : ''
  const indicators = visibleLoadingIndicators()
  const indicatorNote = indicators.length > 0 ? `；页面有加载指示（${indicators.join('、')}）` : ''
  return (
    `[等待结果] 已等待 ${(waitedMs / 1000).toFixed(1)}s，仍有 ${pending.length} 个请求未完成：` +
    `${listed.join('，')}${more}${indicatorNote}。返回的页面状态可能还未更新`
  )
}

async function waitForRequests(firstId: number, maxWaitMs: number): Promise<string | undefined> {
  const started = Date.now()
  // 事件处理函数常在 await 之后才发请求，留一小段时间让请求登记
  await sleep(30)
  const deadline = started + maxWaitMs
  const hasPending = () => [...inflight.keys()].some((id) => id >= firstId)
  // 页面常在渲染加载态之后才发请求：DOM 稳定后再检查一次，上限内有新请求就继续等
  do {
    while (hasPending() && Date.now() < deadline) await sleep(50)
    await waitForDomSettled()
  } while (hasPending() && Date.now() < deadline)
  return describePending(firstId, Date.now() - started)
}

/**
 * 在执行动作前调用。返回的 settle() 会先等待动作期间发起的 fetch / XHR 完成（最多 maxWaitMs），再等待 DOM 稳定。
 * 只登记从 beginAction() 到 settle() 结束之间开始的请求：动作开始前已在进行的请求（如轮询、长连接）不计入，
 * 动作之外的请求不读取响应副本。
 * 等待结束时如果仍有请求未完成，settle() 返回说明文字，由 withSettleNote 附加到工具结果中。
 */
export function beginAction(maxWaitMs = 2000) {
  installRequestTracker()
  const firstId = seq + 1
  activeActions++
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    clearTimeout(abandonTimer)
    endAction()
  }
  const abandonTimer = setTimeout(end, ABANDONED_ACTION_MS)
  return {
    async settle(): Promise<string | undefined> {
      try {
        return await waitForRequests(firstId, maxWaitMs)
      } finally {
        end()
      }
    }
  }
}

export function withSettleNote<T extends { content: Array<{ type: 'text'; text: string }> }>(
  res: T,
  note: string | undefined
): T {
  if (note) res.content[0].text = withStateFields(res.content[0].text, { waitResult: note })
  return res
}
