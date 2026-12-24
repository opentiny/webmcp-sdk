// TypeScript 的 DOM 类型未包含 Navigation API，只声明用到的部分
interface NavigateEventLike extends Event {
  destination: { url: string; sameDocument: boolean }
  downloadRequest: string | null
  signal: AbortSignal
}
interface NavigationLike extends EventTarget {
  /**
   * 页面用 intercept() 接管的跳转处理期间非空，派发 navigatesuccess / navigateerror 时仍未清空；整页跳转期间为 null。
   * to 与 navigate 事件的 destination 是同一对象（Chrome 145、159 实测）；较早的版本没有 to
   */
  transition: { to?: object } | null
}

export interface NavigationObserver {
  /** 正在进行、完成后会卸载当前页面的跳转地址；没有时返回 undefined */
  pendingUrl(): string | undefined
  stop(): void
}

/**
 * 观察当前页面发起的整页跳转（链接、表单提交、location 赋值、刷新）。
 * 新文档的响应返回前旧页面照常显示，DOM 与 fetch / XHR 都没有变化，只能通过 Navigation API 得知。
 * 不支持 Navigation API 的浏览器始终返回 undefined。
 */
export function observeNavigation(): NavigationObserver {
  const navigation = (window as Window & { navigation?: NavigationLike }).navigation
  if (typeof navigation?.addEventListener !== 'function') return { pendingUrl: () => undefined, stop: () => {} }

  let pending: { destination: NavigateEventLike['destination']; dropTimer?: ReturnType<typeof setTimeout> } | undefined
  // 被 intercept() 接管的跳转不会卸载页面。不能在 navigate 监听器或随后的微任务里判断：页面的监听器可能更晚执行。
  // 按跳转对象而不是地址判断：跳转期间页面可能用 replaceState 把地址栏改成目标地址，也可能重新提交到当前地址
  const dropIntercepted = () => {
    const { transition } = navigation
    if (transition && (!transition.to || transition.to === pending?.destination)) pending = undefined
  }
  const onNavigate = (e: Event) => {
    const { destination, downloadRequest, signal } = e as NavigateEventLike
    if (destination.sameDocument) {
      // 跳转期间页面调用 pushState / replaceState 时，浏览器先中止前一次跳转的 signal，再派发本事件，
      // 但原来的整页跳转仍会完成（Chrome 153 实测），因此撤销刚安排的清除
      clearTimeout(pending?.dropTimer)
      return
    }
    // 带 download 属性的链接、mailto: 等外部协议不会卸载当前页面
    if (downloadRequest !== null || !/^https?:/.test(destination.url)) return
    const current: NonNullable<typeof pending> = { destination }
    pending = current
    const scheduleDrop = () => {
      current.dropTimer = setTimeout(() => {
        if (pending === current) pending = undefined
      })
    }
    // 页面更早注册的 navigate 监听器可能已经取消本次跳转，此时不会再派发 abort
    if (signal.aborted) scheduleDrop()
    else signal.addEventListener('abort', scheduleDrop)
  }
  navigation.addEventListener('navigate', onNavigate)
  // 接管的处理函数可能在两次 pendingUrl() 之间结束，结束时也要检查
  navigation.addEventListener('navigatesuccess', dropIntercepted)
  navigation.addEventListener('navigateerror', dropIntercepted)
  return {
    pendingUrl() {
      dropIntercepted()
      return pending?.destination.url
    },
    stop() {
      navigation.removeEventListener('navigate', onNavigate)
      navigation.removeEventListener('navigatesuccess', dropIntercepted)
      navigation.removeEventListener('navigateerror', dropIntercepted)
    }
  }
}
