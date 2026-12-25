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
    // 收到事件时已中止：页面更早注册的监听器已停止该跳转或改跳，pending 可能已是改跳后的地址，不能覆盖。
    // 带 download 属性的链接、mailto: 等外部协议不会卸载当前页面
    if (signal.aborted || downloadRequest !== null || !/^https?:/.test(destination.url)) return
    const current: NonNullable<typeof pending> = { destination }
    pending = current
    // 派发期间调用的 preventDefault() 在派发结束后同步中止 signal；派发结束后才调用时 defaultPrevented 同样为 true，但跳转不会取消。
    // 没有派发结束的通知，用微任务近似；表单提交时微任务在监听器之间执行，此时推迟到下一个任务
    let preventable = true
    const endPreventable = () => (preventable = false)
    queueMicrotask(() => (e.eventPhase === Event.NONE ? endPreventable() : setTimeout(endPreventable)))
    signal.addEventListener('abort', () => {
      const drop = () => {
        if (pending === current) pending = undefined
      }
      // 派发期间中止或被有效的 preventDefault() 取消的跳转不会继续，立即清除，不受随后的同文档跳转影响
      if (e.eventPhase !== Event.NONE || (preventable && e.defaultPrevented)) drop()
      else current.dropTimer = setTimeout(drop)
    })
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
