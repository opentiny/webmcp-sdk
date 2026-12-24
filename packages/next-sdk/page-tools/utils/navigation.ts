// TypeScript 的 DOM 类型未包含 Navigation API，只声明用到的部分
interface NavigateEventLike extends Event {
  destination: { url: string; sameDocument: boolean }
  downloadRequest: string | null
  signal: AbortSignal
}
interface NavigationLike extends EventTarget {
  /** 页面用 intercept() 接管的跳转处理期间非空；整页跳转期间为 null（Chrome 153 实测） */
  transition: object | null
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

  let pending: { url: string; dropTimer?: ReturnType<typeof setTimeout> } | undefined
  const onNavigate = (e: Event) => {
    const { destination, downloadRequest, signal } = e as NavigateEventLike
    if (destination.sameDocument) {
      // 跳转期间页面调用 pushState / replaceState 时，浏览器先中止前一次跳转的 signal，再派发本事件，
      // 但原来的整页跳转仍会完成（Chrome 153 实测），因此撤销刚安排的清除。
      // 地址栏已是目标地址时，前一次跳转由 intercept() 接管，不会卸载页面
      if (pending && pending.url !== location.href) clearTimeout(pending.dropTimer)
      return
    }
    // 带 download 属性的链接、mailto: 等外部协议不会卸载当前页面
    if (downloadRequest !== null || !/^https?:/.test(destination.url)) return
    const current: NonNullable<typeof pending> = { url: destination.url }
    pending = current
    signal.addEventListener('abort', () => {
      current.dropTimer = setTimeout(() => {
        if (pending === current) pending = undefined
      })
    })
  }
  // 整页跳转不会在旧页面派发 navigatesuccess。intercept() 接管的跳转完成时地址栏已是目标地址；
  // 地址不同说明完成的是跳转期间的另一次同文档跳转，原跳转仍在进行
  const onSuccess = () => {
    if (pending?.url === location.href) pending = undefined
  }
  navigation.addEventListener('navigate', onNavigate)
  navigation.addEventListener('navigatesuccess', onSuccess)
  return {
    pendingUrl: () => (navigation.transition ? undefined : pending?.url),
    stop() {
      navigation.removeEventListener('navigate', onNavigate)
      navigation.removeEventListener('navigatesuccess', onSuccess)
    }
  }
}
