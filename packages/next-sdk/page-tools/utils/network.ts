import { withStateFields } from '../context'
import { deepQuerySelectorAll, composedParent, waitForDomSettled } from './dom'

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
// 浏览器在 fetch 的响应体接收完毕（或请求失败、被中止、响应体被取消）时产出 Resource Timing 条目，
// 条目的 name 是请求的初始绝对地址（重定向不改变），startTime 不早于调用 fetch 的时刻
let resourceTimingSupported = false
// 等待 Resource Timing 条目的 fetch：可能的条目地址与调用 fetch 的时刻
const awaitingTiming = new Map<number, { urls: string[]; startTime: number }>()
// 动作期间收到、尚未匹配的 fetch 条目；条目可能早于响应头的回调到达
const timingEntries: PerformanceEntry[] = []
// 没有进行中的动作时开始的动作，在 beginAction() 时取的 performance.now()
let batchStart = -Infinity
// 动作之外最近一次调用原 fetch 返回时的 performance.now()，以及该时刻发出的请求地址
let outsideFetchTime = NaN
let outsideFetchUrls: string[] = []
// 与 batchStart 同一时刻、在动作开始前发出的 fetch 的绝对地址：它们的条目 startTime 可能等于动作期间的登记
const preActionHrefs: string[] = []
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

function untrack(id: number) {
  inflight.delete(id)
  awaitingTiming.delete(id)
}

function endAction() {
  if (--activeActions > 0) return
  // 后续动作只等待自己期间开始的请求，之前的登记不再需要
  inflight.clear()
  awaitingTiming.clear()
  timingEntries.length = 0
  preActionHrefs.length = 0
}

function fetchTarget(args: Parameters<typeof fetch>): { method: string; url: string } {
  const [input, init] = args
  const request = input !== null && typeof input === 'object' && 'url' in input ? input : undefined
  const url = typeof input === 'string' ? input : request ? request.url : String(input)
  return { method: init?.method ?? request?.method ?? 'GET', url }
}

/** Resource Timing 只为 http(s) 请求产出条目；data:、blob: 等地址返回 undefined */
function httpHref(url: string): string | undefined {
  try {
    const parsed = new URL(url, document.baseURI)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined
  } catch {
    return undefined
  }
}

/** 动作之外调用原 fetch 后记录调用时刻与地址，只保留最近一个时刻的记录 */
function noteOutsideFetch(url: string) {
  if (!resourceTimingSupported) return
  const now = performance.now()
  if (now !== outsideFetchTime) {
    outsideFetchTime = now
    outsideFetchUrls = []
  }
  outsideFetchUrls.push(url)
}

/**
 * 用收到的条目结束对应的 fetch 登记。条目只能结束地址相同、开始时间不晚于条目 startTime 的登记
 * （两者取自同一时钟、按同一精度截断，不会倒序；可能相等）。
 * 动作开始前发起的请求，条目 startTime 不晚于 batchStart，而动作期间的登记不早于 batchStart，
 * 两者只在同一精度区间内相等：此时先用条目抵消 preActionHrefs 中的同地址请求，再参与匹配，
 * 无法区分时让动作多等（至多到上限），而不是提前结束动作期间的请求。
 * 有多个登记符合时结束开始最晚的一个：同一地址的请求乱序完成时，开始较早的登记留给开始较早的条目，
 * 已产出条目的请求都能结束对应数量的登记
 */
function matchTimingEntries() {
  for (let i = timingEntries.length - 1; i >= 0; i--) {
    const entry = timingEntries[i]
    if (entry.startTime === batchStart) {
      const pre = preActionHrefs.indexOf(entry.name)
      if (pre >= 0) {
        preActionHrefs.splice(pre, 1)
        timingEntries.splice(i, 1)
        continue
      }
    }
    let matched: number | undefined
    let latest = -Infinity
    for (const [id, req] of awaitingTiming) {
      if (req.startTime <= entry.startTime && req.startTime >= latest && req.urls.includes(entry.name)) {
        matched = id
        latest = req.startTime
      }
    }
    if (matched === undefined) continue
    timingEntries.splice(i, 1)
    untrack(matched)
  }
}

/**
 * fetch 的 Promise 在响应头到达时就落定，但页面要等响应体收完才能渲染结果，因此等到 Resource Timing 条目才算结束。
 * 工具不读取响应体，页面对响应体的读取与取消不受影响。以下情况只计到响应头：
 * SSE 等流式响应（不会结束）、页面封装合成的 Response（没有 URL，也没有网络请求与条目）、
 * no-cors 的不透明响应（有网络请求与条目，但页面读不到响应体，等待响应体结束不会让页面状态更新）、
 * 非 http(s) 地址，以及不支持 Resource Timing 的环境。
 */
function onFetchHeaders(id: number, res: Response) {
  const req = awaitingTiming.get(id)
  if (!req || !res.url || /text\/event-stream/i.test(res.headers.get('content-type') ?? '')) return untrack(id)
  // 页面在包装前安装的 fetch 封装可能改写了请求地址，未重定向时条目的 name 与响应的 url 一致。
  // 改写后又重定向时，条目的 name 是改写后的地址，两个候选都不一致，该请求会等到上限并列为未完成
  if (!req.urls.includes(res.url)) req.urls.push(res.url)
  matchTimingEntries()
}

function installRequestTracker() {
  if (installed) return
  installed = true
  const Observer = window.PerformanceObserver
  if (typeof Observer === 'function' && Observer.supportedEntryTypes?.includes('resource')) {
    resourceTimingSupported = true
    new Observer((list) => {
      if (activeActions === 0) return
      for (const entry of list.getEntries())
        if ((entry as PerformanceResourceTiming).initiatorType === 'fetch') timingEntries.push(entry)
      matchTimingEntries()
    }).observe({ type: 'resource' })
  }
  const originalFetch = window.fetch
  if (typeof originalFetch === 'function') {
    window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
      let target: { method: string; url: string }
      try {
        target = fetchTarget(args)
      } catch {
        // 参数无法转换为地址时（如 toString 抛错），原生 fetch 返回失败的 Promise 而不是同步抛错：原样转发，不登记
        return originalFetch.apply(this, args)
      }
      const { method, url } = target
      const id = track(method, url)
      // 动作之外的请求原样转发
      if (id === undefined) {
        const result = originalFetch.apply(this, args)
        noteOutsideFetch(url)
        return result
      }
      const href = resourceTimingSupported ? httpHref(url) : undefined
      if (href) awaitingTiming.set(id, { urls: [href], startTime: performance.now() })
      let result: Promise<Response>
      try {
        result = originalFetch.apply(this, args)
      } catch (err) {
        // 原生 fetch 不会同步抛错，页面在包装前安装的封装可能会；请求没有发出
        untrack(id)
        throw err
      }
      return result.then(
        (res) => {
          onFetchHeaders(id, res)
          return res
        },
        (err) => {
          untrack(id)
          throw err
        }
      )
    } as typeof fetch
  }
  const xhrProto = window.XMLHttpRequest?.prototype
  if (xhrProto) {
    const originalOpen = xhrProto.open
    xhrProto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
      const previous = xhrPending.get(this)
      const previousInfo = xhrRequestInfo.get(this)
      // 对已收到响应头的 XHR 调用 open() 时，返回前会同步派发 readystatechange，页面可以在处理函数里 send：
      // 先移除上一个登记并记下新地址，使这次 send 被登记
      xhrPending.delete(this)
      xhrRequestInfo.set(this, { method: String(args[0]), url: String(args[1]) })
      try {
        ;(originalOpen as (...a: unknown[]) => void).apply(this, args)
      } catch (err) {
        // open 在终止请求前校验参数，抛错时上一个请求不受影响，恢复登记
        if (previous) xhrPending.set(this, previous)
        if (previousInfo) xhrRequestInfo.set(this, previousInfo)
        else xhrRequestInfo.delete(this)
        throw err
      }
      // open() 会终止进行中的请求且不派发 loadend，在这里结束上一个登记
      previous?.()
    } as XMLHttpRequest['open']
    const originalSend = xhrProto.send
    xhrProto.send = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
      // 仍有登记且之后没有调用 open：上一个请求还没结束，原生 send 会抛出 InvalidStateError，上一个请求继续进行
      if (xhrPending.has(this)) return originalSend.apply(this, args)
      const info = xhrRequestInfo.get(this) ?? { method: 'GET', url: '' }
      const id = track(info.method, info.url)
      if (id === undefined) return originalSend.apply(this, args)
      const finish = () => {
        this.removeEventListener('loadend', onLoadEnd)
        if (xhrPending.get(this) === finish) xhrPending.delete(this)
        inflight.delete(id)
      }
      // 页面在 load 或 readystatechange 处理函数里复用该 XHR 再次 open、send 时，上一个请求的 loadend 会在之后派发，
      // 此时 readyState 不是 DONE，不属于本次请求；正常完成、abort、超时或出错时，loadend 派发时的 readyState 都是 DONE
      const onLoadEnd = () => {
        if (this.readyState === XMLHttpRequest.DONE) finish()
      }
      this.addEventListener('loadend', onLoadEnd)
      xhrPending.set(this, finish)
      try {
        return originalSend.apply(this, args)
      } catch (err) {
        // 未 open 时同步抛出 InvalidStateError，请求没有发出，不会触发 loadend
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
  deepQuerySelectorAll(LOADING_INDICATOR_SELECTOR).forEach((el) => {
    for (let cur: Element | null = el; cur; cur = composedParent(cur)) {
      const style = window.getComputedStyle(cur)
      if (
        cur.matches('[hidden], [aria-hidden="true"]') ||
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0'
      )
        return
    }
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return
    found.add(el.getAttribute('role') === 'progressbar' ? 'progressbar' : 'aria-busy')
  })
  return [...found]
}

/** 等待结束时如果仍有动作期间发起的请求未完成，生成返回给模型的说明；全部完成则返回 undefined */
function describePending(firstId: number, waitedMs: number): string | undefined {
  const now = Date.now()
  const pending = [...inflight].filter(([id]) => id >= firstId).map(([, req]) => req)
  const indicators = visibleLoadingIndicators()
  if (pending.length === 0) {
    return indicators.length === 0
      ? undefined
      : `[等待结果] 已等待 ${(waitedMs / 1000).toFixed(1)}s，页面仍有加载指示（${indicators.join('、')}）。返回的页面状态可能还未更新`
  }
  const listed = pending
    .slice(0, 3)
    .map((req) => `${req.method} ${displayUrl(req.url)}（已 ${((now - req.startedAt) / 1000).toFixed(1)}s）`)
  const more = pending.length > 3 ? ` 等 ${pending.length} 个` : ''
  const indicatorNote = indicators.length > 0 ? `；页面有加载指示（${indicators.join('、')}）` : ''
  return (
    `[等待结果] 已等待 ${(waitedMs / 1000).toFixed(1)}s，仍有 ${pending.length} 个请求未完成：` +
    `${listed.join('，')}${more}${indicatorNote}。返回的页面状态可能还未更新`
  )
}

export interface BeginActionOptions {
  maxWaitMs?: number
  deadlineMs?: number
  settleTime?: number
  domTimeout?: number
  abandonMs?: number
  isCancelled?: () => boolean
}

async function sleepCancellable(ms: number, shouldStop: () => boolean) {
  const until = Date.now() + ms
  while (!shouldStop() && Date.now() < until) await sleep(Math.min(10, until - Date.now()))
}

async function waitForRequests(firstId: number, options: BeginActionOptions): Promise<string | undefined> {
  const started = Date.now()
  const deadline = Math.min(started + (options.maxWaitMs ?? 2000), options.deadlineMs ?? Infinity)
  const shouldStop = () => Boolean(options.isCancelled?.()) || Date.now() >= deadline
  const remaining = () => Math.max(0, deadline - Date.now())
  await sleepCancellable(Math.min(30, remaining()), shouldStop)
  const hasPending = () => [...inflight.keys()].some((id) => id >= firstId)
  do {
    while (!shouldStop() && (hasPending() || visibleLoadingIndicators().length > 0))
      await sleepCancellable(Math.min(50, remaining()), shouldStop)
    if (shouldStop()) break
    await waitForDomSettled(
      Math.min(options.domTimeout ?? 600, remaining()),
      Math.min(options.settleTime ?? 150, remaining()),
      shouldStop
    )
  } while (!shouldStop() && (hasPending() || visibleLoadingIndicators().length > 0))
  return describePending(firstId, Date.now() - started)
}

/**
 * 在执行动作前调用。返回的 settle() 会先等待动作期间发起的 fetch / XHR 完成（最多 maxWaitMs），再等待 DOM 稳定。
 * 只登记从 beginAction() 到 settle() 结束之间开始的请求：动作开始前已在进行的请求（如轮询、长连接）不计入，
 * 动作之外的请求原样转发。
 * 等待结束时如果仍有请求未完成，settle() 返回说明文字，由 withSettleNote 附加到工具结果中。
 */
export function beginAction(optionsOrMaxWait: number | BeginActionOptions = 2000) {
  const options = typeof optionsOrMaxWait === 'number' ? { maxWaitMs: optionsOrMaxWait } : optionsOrMaxWait
  installRequestTracker()
  const firstId = seq + 1
  if (activeActions === 0) {
    batchStart = performance.now()
    // 与动作开始同一时刻发出的请求，条目 startTime 可能等于动作期间的登记；更早时刻发出的请求条目一定更早
    if (outsideFetchTime === batchStart)
      for (const url of outsideFetchUrls) {
        const href = httpHref(url)
        if (href) preActionHrefs.push(href)
      }
    outsideFetchUrls = []
    outsideFetchTime = NaN
  }
  activeActions++
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    clearTimeout(abandonTimer)
    endAction()
  }
  let abandonTimer: ReturnType<typeof setTimeout>
  const touch = () => {
    if (ended) return
    clearTimeout(abandonTimer)
    abandonTimer = setTimeout(end, options.abandonMs ?? ABANDONED_ACTION_MS)
  }
  touch()
  return {
    touch,
    dispose: end,
    wait: (patch: BeginActionOptions = {}) => waitForRequests(firstId, { ...options, ...patch }),
    async settle(): Promise<string | undefined> {
      try {
        return await waitForRequests(firstId, options)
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
