import { withStateFields } from '../context'
import { NO_CHANGES_DIFF_TEXT } from '../structured-yaml-diff'
import { observeAnnouncements, type CollectedAnnouncements } from './announcements'
import { deepQuerySelectorAll, composedParent, waitForDomSettled } from './dom'
import { observeNavigation, type NavigationObserver } from './navigation'
import { displayUrl } from './url'

interface TrackedRequest {
  method: string
  url: string
  startedAt: number
  /** 请求结束时的 HTTP 状态码，或「未收到响应」「状态不可读」；进行中时为空 */
  outcome?: string
}

// 记录进行中的 fetch 与 XHR 请求，键为单调递增编号；只登记动作期间开始的请求
const inflight = new Map<number, TrackedRequest>()
// 动作期间开始的非 GET / HEAD 请求，完成后仍保留，供页面没有变化时说明动作发出过写请求
const writeRequests = new Map<number, TrackedRequest>()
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
const xhrPending = new WeakMap<XMLHttpRequest, (status: number) => void>()
// handler 在 beginAction() 之后提前返回或抛错时不会调用 settle()；超过该时间仍未结束的动作按已结束处理
const ABANDONED_ACTION_MS = 10_000
// 从开始等待算起，等待整页跳转的上限
const NAVIGATION_WAIT_MS = 8_000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 没有进行中的动作时不登记，返回 undefined */
function track(method: string, url: string): number | undefined {
  if (activeActions === 0) return undefined
  const id = ++seq
  const req = { method: method.toUpperCase(), url, startedAt: Date.now() }
  inflight.set(id, req)
  if (req.method !== 'GET' && req.method !== 'HEAD') writeRequests.set(id, req)
  return id
}

function noteOutcome(id: number, outcome: string) {
  const req = writeRequests.get(id)
  if (req) req.outcome = outcome
}

function untrack(id: number) {
  inflight.delete(id)
  awaitingTiming.delete(id)
}

function endAction() {
  if (--activeActions > 0) return
  // 后续动作只等待自己期间开始的请求，之前的登记不再需要
  inflight.clear()
  writeRequests.clear()
  awaitingTiming.clear()
  timingEntries.length = 0
  preActionHrefs.length = 0
}

function fetchTarget(args: Parameters<typeof fetch>): { method: string; url: string } {
  const [input, init] = args
  const request = input !== null && typeof input === 'object' && 'url' in input ? input : undefined
  const url = typeof input === 'string' ? input : request ? request.url : String(input)
  return { method: init?.method ?? request?.method ?? 'GET', url: absoluteUrl(url) }
}

/**
 * 浏览器在调用 fetch、XHR open 时按当时的 document.baseURI 解析相对地址；<base> 与动作期间的 pushState 都会改变它，
 * 因此在登记时解析，而不是在输出时解析。无法解析的地址原样保留，输出时显示为 [无效地址]
 */
function absoluteUrl(url: string): string {
  try {
    return new URL(url, document.baseURI).href
  } catch {
    return url
  }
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
        // 原生 fetch 不会同步抛错，页面在包装前安装的封装可能会；请求没有发出，不计入写请求
        writeRequests.delete(id)
        untrack(id)
        throw err
      }
      return result.then(
        (res) => {
          // no-cors 的不透明响应状态码为 0
          noteOutcome(id, res.status > 0 ? String(res.status) : '状态不可读')
          onFetchHeaders(id, res)
          return res
        },
        (err) => {
          noteOutcome(id, '未收到响应')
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
      // 原 open 会把 status 重置为 0：先取上一个请求的状态码
      const previousStatus = this.status
      // 对已收到响应头的 XHR 调用 open() 时，返回前会同步派发 readystatechange，页面可以在处理函数里 send：
      // 先移除上一个登记并记下新地址，使这次 send 被登记
      xhrPending.delete(this)
      xhrRequestInfo.set(this, { method: String(args[0]), url: absoluteUrl(String(args[1])) })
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
      previous?.(previousStatus)
    } as XMLHttpRequest['open']
    const originalSend = xhrProto.send
    xhrProto.send = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
      // 仍有登记且之后没有调用 open：上一个请求还没结束，原生 send 会抛出 InvalidStateError，上一个请求继续进行
      if (xhrPending.has(this)) return originalSend.apply(this, args)
      // 未调用 open（包括复用已结束的 XHR 时）原生 send 同样抛出 InvalidStateError，请求没有发出
      if (this.readyState !== XMLHttpRequest.OPENED) return originalSend.apply(this, args)
      const info = xhrRequestInfo.get(this) ?? { method: 'GET', url: '' }
      const id = track(info.method, info.url)
      if (id === undefined) return originalSend.apply(this, args)
      const finish = (status: number) => {
        // 网络错误、中止、超时，以及收到响应头前被 open() 终止时状态码为 0
        noteOutcome(id, status > 0 ? String(status) : '未收到响应')
        this.removeEventListener('loadend', onLoadEnd)
        if (xhrPending.get(this) === finish) xhrPending.delete(this)
        inflight.delete(id)
      }
      // 页面在 load 或 readystatechange 处理函数里复用该 XHR 再次 open、send 时，上一个请求的 loadend 会在之后派发，
      // 此时 readyState 不是 DONE，不属于本次请求；正常完成、abort、超时或出错时，loadend 派发时的 readyState 都是 DONE
      const onLoadEnd = () => {
        if (this.readyState === XMLHttpRequest.DONE) finish(this.status)
      }
      this.addEventListener('loadend', onLoadEnd)
      xhrPending.set(this, finish)
      try {
        return originalSend.apply(this, args)
      } catch (err) {
        // 同步请求的网络错误在 send 中抛出，不会触发 loadend
        finish(0)
        throw err
      }
    }
  }
}

const LOADING_INDICATOR_SELECTOR = '[aria-busy="true"], [role="progressbar"]'

function visibleIndicatorKind(el: Element) {
  if (!el.matches(LOADING_INDICATOR_SELECTOR) || el.matches('[role="progressbar"][aria-valuenow]')) return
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
  return el.getAttribute('aria-busy') === 'true' ? 'aria-busy' : 'progressbar'
}

function visibleLoadingIndicators() {
  const found = new Map<Element, string>()
  deepQuerySelectorAll(LOADING_INDICATOR_SELECTOR).forEach((el) => {
    const kind = visibleIndicatorKind(el)
    if (kind) found.set(el, kind)
  })
  return found
}

function trackLoadingIndicators() {
  const baseline = visibleLoadingIndicators()
  const firstWait = new WeakMap<Element, number>()
  // endOnly 在两个步骤间不调用 wait。跟踪旧指示的隐藏和移除，避免再次出现仍被视为基线。
  const observer = new MutationObserver(() => {
    for (const el of baseline.keys()) {
      if (!el.isConnected || visibleIndicatorKind(el) !== baseline.get(el)) baseline.delete(el)
    }
    if (!baseline.size) observer.disconnect()
  })
  for (const el of baseline.keys()) {
    for (let node: Element | null = el; node; node = composedParent(node)) {
      observer.observe(node, {
        attributes: true,
        childList: true,
        attributeFilter: ['style', 'class', 'hidden', 'aria-hidden', 'role', 'aria-busy', 'aria-valuenow']
      })
    }
  }
  const sample = (started: number, maxWait: number) => {
    const visible = visibleLoadingIndicators()
    // Once a baseline indicator disappears or changes mode it can participate again.
    for (const [el, kind] of baseline) {
      if (visible.get(el) !== kind) baseline.delete(el)
    }
    const names = new Set<string>()
    let blocking = false
    const now = Date.now()
    for (const [el, kind] of visible) {
      if (baseline.has(el)) continue
      names.add(kind)
      const since = firstWait.get(el) ?? started
      firstWait.set(el, since)
      if (now - since < maxWait) blocking = true
    }
    return { blocking, names: [...names] }
  }
  return Object.assign(sample, { dispose: () => observer.disconnect() })
}

/** 等待结束时如果仍有动作期间发起的请求未完成，生成返回给模型的说明；全部完成则返回 undefined */
function describePending(firstId: number, waitedMs: number, indicators: string[]): string | undefined {
  const now = Date.now()
  const pending = [...inflight].filter(([id]) => id >= firstId).map(([, req]) => req)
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

function describeWrites(firstId: number): string[] {
  const listed = new Set<string>()
  for (const [id, req] of writeRequests)
    if (id >= firstId) listed.add(`${req.method} ${displayUrl(req.url)}（${req.outcome ?? '未完成'}）`)
  return [...listed]
}

/**
 * 页面快照没有变化、动作期间却发出过写请求时的说明：请求结束不代表业务完成，页面可能稍后才显示结果。
 * 只在 diff 模式下判断，full / both 模式的结果没有单独的增量差异字段
 */
function describeUnconfirmedWrites(stateText: string, writes: string[]): string | undefined {
  if (writes.length === 0) return undefined
  try {
    const state = JSON.parse(stateText) as { kind?: string; content?: string }
    if (state.kind !== 'diff' || state.content !== NO_CHANGES_DIFF_TEXT) return undefined
  } catch {
    return undefined
  }
  // writes 已按方法、地址与结果去重，条数不是请求数
  const more = writes.length > 3 ? `，另有 ${writes.length - 3} 项不同的请求未列出` : ''
  return (
    `[动作结果] 动作期间发出了 ${writes.slice(0, 3).join('、')}${more}，页面快照没有变化。` +
    '页面可能在请求结束数秒后才显示结果，快照没有变化不代表操作没有生效'
  )
}

export interface BeginActionOptions {
  maxWaitMs?: number
  deadlineMs?: number
  settleTime?: number
  domTimeout?: number
  abandonMs?: number
  isCancelled?: () => boolean
  /** Batch stops before another step when navigation is observed instead of extending its deadline. */
  waitForNavigation?: boolean
  /** Explicit batch dependency barrier: wait for observable activity and DOM quiescence up to the batch deadline. */
  waitForReady?: boolean
}

async function sleepCancellable(ms: number, shouldStop: () => boolean) {
  const until = Date.now() + ms
  while (!shouldStop() && Date.now() < until) await sleep(Math.min(10, until - Date.now()))
}

async function waitForRequests(
  firstId: number,
  options: BeginActionOptions,
  waitStarts: WeakMap<TrackedRequest, number>,
  indicators: ReturnType<typeof trackLoadingIndicators>,
  navigation: NavigationObserver
): Promise<string | undefined> {
  const started = Date.now()
  const strictReady = options.waitForReady === true && Number.isFinite(options.deadlineMs)
  const maxWaitMs = strictReady ? Infinity : (options.maxWaitMs ?? 2000)
  const deadline = Math.min(started + maxWaitMs, options.deadlineMs ?? Infinity)
  const shouldStop = () => Boolean(options.isCancelled?.()) || Date.now() >= deadline
  const remaining = () => Math.max(0, deadline - Date.now())
  await sleepCancellable(Math.min(30, remaining()), shouldStop)
  // Requests predating the first wait (endOnly) still get a full wait budget.
  // Later arrivals get their own budget, even if the current wait ends sooner.
  const hasPending = () => {
    const now = Date.now()
    let pending = indicators(started, maxWaitMs).blocking
    for (const [id, request] of inflight) {
      if (id < firstId) continue
      const since = waitStarts.get(request) ?? Math.max(started, request.startedAt)
      waitStarts.set(request, since)
      if (now - since < maxWaitMs) pending = true
    }
    return pending
  }
  do {
    while (!shouldStop() && hasPending()) await sleepCancellable(Math.min(50, remaining()), shouldStop)
    if (shouldStop()) break
    await waitForDomSettled(
      strictReady ? remaining() : Math.min(options.domTimeout ?? 600, remaining()),
      strictReady ? (options.settleTime ?? 150) : Math.min(options.settleTime ?? 150, remaining()),
      shouldStop
    )
  } while (!shouldStop() && hasPending())
  if (options.waitForNavigation !== false) {
    const navigationDeadline = Math.min(started + NAVIGATION_WAIT_MS, options.deadlineMs ?? Infinity)
    const stopNavigation = () => Boolean(options.isCancelled?.()) || Date.now() >= navigationDeadline
    while (navigation.pendingUrl() && !stopNavigation()) await sleepCancellable(50, stopNavigation)
  }
  const leavingTo = navigation.pendingUrl()
  if (leavingTo) {
    return `[等待结果] 已等待 ${((Date.now() - started) / 1000).toFixed(1)}s，期间页面发起了到 ${displayUrl(leavingTo)} 的跳转或下载，页面尚未切换：可能是目标地址响应较慢，也可能是文件下载，两者无法区分。返回的是当前页面的状态`
  }
  return describePending(firstId, Date.now() - started, indicators(started, maxWaitMs).names)
}

export interface ActionSettleResult {
  /** 等待结束时仍有动作期间发起的请求或整页跳转未完成时的说明 */
  waitResult?: string
  /** 动作期间出现的提示文本 */
  announcements: string[]
  /** 未列出的不同提示文本数 */
  announcementsMore: number
  /** 动作期间开始的非 GET / HEAD 请求及其结果，如 `POST /api/submit（200）`（地址已脱敏，去重） */
  writeRequests: string[]
}

/**
 * 在执行动作前调用。返回的 settle() 会先等待动作期间发起的 fetch / XHR 完成（最多 maxWaitMs），再等待 DOM 稳定。
 * 只登记从 beginAction() 到 settle() 结束之间开始的请求：动作开始前已在进行的请求（如轮询、长连接）不计入，
 * 动作之外的请求原样转发。同一时段内观察页面上出现的提示。
 * 动作触发整页跳转时，继续等到新页面替换当前页面（最多 NAVIGATION_WAIT_MS）。
 * settle() 的结果由 withSettleNote 附加到工具结果中。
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
  const announcementObserver = observeAnnouncements()
  const navigation = observeNavigation()
  let announcements: CollectedAnnouncements | undefined
  const stopObserving = () => (announcements ??= announcementObserver.collect())
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    clearTimeout(abandonTimer)
    indicators.dispose()
    stopObserving()
    navigation.stop()
    endAction()
  }
  let abandonTimer: ReturnType<typeof setTimeout>
  const touch = () => {
    if (ended) return
    clearTimeout(abandonTimer)
    abandonTimer = setTimeout(end, options.abandonMs ?? ABANDONED_ACTION_MS)
  }
  touch()
  const indicators = trackLoadingIndicators()
  const waitStarts = new WeakMap<TrackedRequest, number>()
  const wait = (patch: BeginActionOptions = {}) =>
    waitForRequests(firstId, { ...options, ...patch }, waitStarts, indicators, navigation)
  const feedback = (waitResult?: string): ActionSettleResult => {
    const { texts, more } = stopObserving()
    return { waitResult, announcements: texts, announcementsMore: more, writeRequests: describeWrites(firstId) }
  }
  return {
    touch,
    dispose: end,
    wait,
    feedback,
    /** 动作本身是否已执行完：调用 settle() 时为 true，handler 能更早确定时自行标记 */
    performed: false,
    /** 到目前为止观察到的整页跳转地址（未脱敏）与写请求 */
    observed(): { leavingTo?: string; writeRequests: string[] } {
      return { leavingTo: navigation.pendingUrl(), writeRequests: describeWrites(firstId) }
    },
    async settle(): Promise<ActionSettleResult> {
      // 等待有自己的上限，结束后在 finally 中清理；计时器从动作开始计时，可能在等待期间到期并清空请求记录
      clearTimeout(abandonTimer)
      this.performed = true
      try {
        return feedback(await wait())
      } finally {
        end()
      }
    }
  }
}

export function withSettleNote<T extends { content: Array<{ type: 'text'; text: string }> }>(
  res: T,
  settled: ActionSettleResult
): T {
  const fields: Record<string, unknown> = {}
  if (settled.waitResult) fields.waitResult = settled.waitResult
  if (settled.announcements.length > 0) fields.announcements = settled.announcements
  if (settled.announcementsMore > 0) fields.announcementsMore = settled.announcementsMore
  const actionNote = describeUnconfirmedWrites(res.content[0].text, settled.writeRequests)
  if (actionNote) fields.actionNote = actionNote
  if (Object.keys(fields).length > 0) res.content[0].text = withStateFields(res.content[0].text, fields)
  return res
}
