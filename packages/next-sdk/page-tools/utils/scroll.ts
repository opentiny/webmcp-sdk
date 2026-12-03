import { HIGHLIGHT_CONTAINER_ID } from '../page-agent-highlight'
import { composedParent, deepQuerySelectorAll, waitForDomSettled } from './dom'

/**
 * 容器的滚动原点是否在视觉底端 / 最右端：是时 scrollTop / scrollLeft 从 0 向负值增长。
 * 原点由行内方向与块方向的物理朝向决定；flex 容器改由主轴（*-reverse 反向）与交叉轴（wrap-reverse 反向）决定。
 */
function reversedScrollAxes(style: CSSStyleDeclaration): { up: boolean; left: boolean } {
  const mode = style.writingMode
  const verticalWriting = mode.startsWith('vertical') || mode.startsWith('sideways')
  // 行内方向：横排从左往右、竖排从上往下，direction: rtl 与 sideways-lr 各反转一次
  const inline = { vertical: verticalWriting, reversed: (style.direction === 'rtl') !== (mode === 'sideways-lr') }
  // 块方向：横排从上往下；vertical-rl / sideways-rl 从右往左，vertical-lr / sideways-lr 从左往右
  const block = { vertical: !verticalWriting, reversed: mode === 'vertical-rl' || mode === 'sideways-rl' }
  let axes = [inline, block]
  if (/flex$/.test(style.display)) {
    const column = style.flexDirection.startsWith('column')
    const main = column ? block : inline
    const cross = column ? inline : block
    axes = [
      { vertical: main.vertical, reversed: main.reversed !== style.flexDirection.endsWith('-reverse') },
      { vertical: cross.vertical, reversed: cross.reversed !== (style.flexWrap === 'wrap-reverse') }
    ]
  }
  return {
    up: axes.some((a) => a.vertical && a.reversed),
    left: axes.some((a) => !a.vertical && a.reversed)
  }
}

// ─── 辅助：获取滚动目标的当前位置信息（仿 page-agent getPageInfo）────────
// 同时支持 window（文档滚动）和任意 Element（容器滚动）
export function getScrollInfo(target: Window | Element = window) {
  if (target === window) {
    const pageHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)
    const pageWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
    const scrollY = window.scrollY
    const scrollX = window.scrollX
    // innerHeight / innerWidth 含滚动条；scrollingElement（quirks 模式下为 body）的 client 尺寸是不含滚动条的视口
    const viewHeight = document.scrollingElement?.clientHeight || window.innerHeight
    const viewWidth = document.scrollingElement?.clientWidth || window.innerWidth
    const pixelsBelow = Math.max(0, pageHeight - (viewHeight + scrollY))
    const pixelsRight = Math.max(0, pageWidth - (viewWidth + scrollX))
    return {
      scrollY, scrollX,
      pixelsAbove: scrollY, pixelsBelow,
      pixelsLeft: scrollX, pixelsRight,
      pagesAbove: viewHeight > 0 ? scrollY / viewHeight : 0,
      pagesBelow: viewHeight > 0 ? pixelsBelow / viewHeight : 0,
      atTop: scrollY <= 1,
      atBottom: pixelsBelow <= 1,
      atLeft: scrollX <= 1,
      atRight: pixelsRight <= 1,
    }
  } else {
    const el = target as Element
    const scrollTop = el.scrollTop
    const scrollLeft = el.scrollLeft
    const maxScrollTop = el.scrollHeight - el.clientHeight
    const maxScrollLeft = el.scrollWidth - el.clientWidth
    // 滚动原点在底端 / 右端的容器（聊天窗口的 column-reverse、RTL 横向条带等），scrollTop / scrollLeft 从 0 向负值增长，
    // 换算成到上边缘 / 左边缘的距离。只在内容超出时读取计算样式；已出现负值时直接按反向处理
    const reversed =
      maxScrollTop > 0 || maxScrollLeft > 0
        ? reversedScrollAxes((el.ownerDocument.defaultView ?? window).getComputedStyle(el))
        : { up: false, left: false }
    const upward = scrollTop < 0 || (maxScrollTop > 0 && reversed.up)
    const pixelsAbove = upward ? maxScrollTop + scrollTop : scrollTop
    const pixelsBelow = maxScrollTop - pixelsAbove
    const leftward = scrollLeft < 0 || (maxScrollLeft > 0 && reversed.left)
    const pixelsLeft = leftward ? maxScrollLeft + scrollLeft : scrollLeft
    const pixelsRight = maxScrollLeft - pixelsLeft
    return {
      scrollY: scrollTop, scrollX: scrollLeft,
      pixelsAbove: Math.max(0, pixelsAbove), pixelsBelow: Math.max(0, pixelsBelow),
      pixelsLeft: Math.max(0, pixelsLeft), pixelsRight: Math.max(0, pixelsRight),
      pagesAbove: el.clientHeight > 0 ? Math.max(0, pixelsAbove) / el.clientHeight : 0,
      pagesBelow: el.clientHeight > 0 ? Math.max(0, pixelsBelow) / el.clientHeight : 0,
      atTop: pixelsAbove <= 1,
      atBottom: pixelsBelow <= 1,
      atLeft: pixelsLeft <= 1,
      atRight: pixelsRight <= 1,
    }
  }
}

// 等待 smooth scroll 结束：优先监听 scrollend，超时兜底（边界无位移时 scrollend 可能不触发）
export function waitForScrollEnd(target: Window | Element, timeout = 2000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const el = target === window ? document : (target as Element)
    const finish = () => {
      if (settled) return
      settled = true
      el.removeEventListener('scrollend', onScrollEnd)
      clearTimeout(timer)
      resolve()
    }
    const onScrollEnd = () => finish()
    const timer = setTimeout(finish, timeout)
    el.addEventListener('scrollend', onScrollEnd, { once: true })
  })
}

/**
 * 元素能否沿指定方向滚动：overflow 允许滚动且内容超出可视区域。
 * overflow:hidden 的元素脚本也能滚动，但行内截断文本（line-clamp、固定高度卡片）同样是 hidden 且内容超出，
 * 默认不算可滚动；只有调用方明确要滚动这个元素本身时才传 allowHidden。
 */
export function canScroll(el: Element, vertical: boolean, allowHidden = false): boolean {
  // 先比较尺寸再取计算样式：快照遍历每个元素都会调用，多数元素内容不超出
  if (vertical ? el.scrollHeight <= el.clientHeight + 1 : el.scrollWidth <= el.clientWidth + 1) return false
  const view = el.ownerDocument.defaultView ?? window
  const style = view.getComputedStyle(el)
  const overflow = vertical ? style.overflowY : style.overflowX
  return (allowHidden ? /^(auto|scroll|overlay|hidden)$/ : /^(auto|scroll|overlay)$/).test(overflow)
}

/**
 * 快照中可滚动区域的 token，如 `scrollable="上方 1.0 屏，下方 3.0 屏"`；不能滚动时返回 undefined。
 * 文档本身的滚动位置由 scroll 结果报告，不在这里标出。
 */
export function scrollContainerToken(el: Element): string | undefined {
  if (el === el.ownerDocument.body || el === el.ownerDocument.documentElement) return undefined
  const vertical = canScroll(el, true)
  if (!vertical && !canScroll(el, false)) return undefined
  const info = getScrollInfo(el)
  const parts = vertical
    ? [`上方 ${info.pagesAbove.toFixed(1)} 屏`, `下方 ${info.pagesBelow.toFixed(1)} 屏`]
    : [
        `左侧 ${(el.clientWidth > 0 ? info.pixelsLeft / el.clientWidth : 0).toFixed(1)} 屏`,
        `右侧 ${(el.clientWidth > 0 ? info.pixelsRight / el.clientWidth : 0).toFixed(1)} 屏`
      ]
  return `scrollable="${parts.join('，')}"`
}

// SDK 自己的操作遮罩与高亮层盖在页面最上层，命中测试和 DOM 变化检测都要跳过它们
const SDK_OVERLAY_SELECTOR = `#page-agent-runtime_simulator-mask, #${HIGHLIGHT_CONTAINER_ID}`

const inSdkOverlay = (node: Node) => {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  return !!el?.closest(SDK_OVERLAY_SELECTOR)
}

const firstPageElement = (hits: Element[]) => hits.find((el) => !inSdkOverlay(el)) ?? null

// 高亮层直接挂在 body 下，插入或移除它的记录 target 是 body，要按增删的节点判断。
// 被移除的节点已脱离文档，closest 只能匹配节点自身，所以 target 在遮罩内的记录仍按 target 判断
const isSdkOverlayRecord = (r: MutationRecord) =>
  inSdkOverlay(r.target) ||
  (r.type === 'childList' && [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)].every(inSdkOverlay))

/** 坐标处最上层的页面元素，跳过 SDK 遮罩与高亮层，并进入 open shadow root 取里面的元素 */
export function pageElementFromPoint(x: number, y: number): Element | null {
  let el = firstPageElement(document.elementsFromPoint(x, y))
  // 文档级命中测试对 shadow root 内的节点只返回 shadow host；shadow root 的命中测试也包含 light DOM 的遮罩，同样要跳过
  while (el?.shadowRoot) {
    const inner = firstPageElement(el.shadowRoot.elementsFromPoint(x, y))
    if (!inner || inner === el) break
    el = inner
  }
  return el
}

/**
 * 从 el 自身开始沿渲染层级向上找能沿指定方向滚动的元素，穿过 shadow root 边界。
 * 到达 body / html 仍未找到时返回 null，由调用方滚动 window。
 */
export function findScrollableAncestor(el: Element | null, vertical: boolean): Element | null {
  let cur = el
  while (cur && cur !== cur.ownerDocument.body && cur !== cur.ownerDocument.documentElement) {
    if (canScroll(cur, vertical)) return cur
    cur = composedParent(cur)
  }
  return null
}

/** 用于滚动结果文案：标签名 + id / aria-label，便于模型知道实际滚动的是哪个区域 */
export function describeScrollContainer(el: Element): string {
  const label = el.getAttribute('aria-label')
  return `<${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}>${label ? ` "${label}"` : ''}`
}

/**
 * 元素在视口内实际可见的面积：边框盒与视口、以及各层 overflow 不为 visible 的祖先盒求交。
 * getBoundingClientRect 不反映祖先裁剪，折叠成 0 宽高的抽屉里的容器仍报告完整尺寸。
 * 不处理 position:fixed / absolute 脱离裁剪祖先的情况。
 */
function visibleArea(el: Element): number {
  const r = el.getBoundingClientRect()
  let left = Math.max(r.left, 0)
  let top = Math.max(r.top, 0)
  let right = Math.min(r.right, window.innerWidth)
  let bottom = Math.min(r.bottom, window.innerHeight)
  const { body, documentElement } = el.ownerDocument
  for (let cur = composedParent(el); cur && cur !== body && cur !== documentElement; cur = composedParent(cur)) {
    if (right <= left || bottom <= top) return 0
    const style = (cur.ownerDocument.defaultView ?? window).getComputedStyle(cur)
    // overflow 不作用于不生成盒子（display:contents）和非替换行内盒（display:inline）的元素，它们的矩形不代表裁剪区域
    if (style.display === 'contents' || style.display === 'inline') continue
    const clipX = style.overflowX !== 'visible'
    const clipY = style.overflowY !== 'visible'
    if (!clipX && !clipY) continue
    const c = cur.getBoundingClientRect()
    if (clipX) {
      left = Math.max(left, c.left)
      right = Math.min(right, c.right)
    }
    if (clipY) {
      top = Math.max(top, c.top)
      bottom = Math.min(bottom, c.bottom)
    }
  }
  return right > left && bottom > top ? (right - left) * (bottom - top) : 0
}

/** 视口内可见面积最大、能沿指定方向滚动的元素（含 shadow root 内）；中心点不在任何滚动容器内时的回落 */
export function findLargestScrollContainer(vertical: boolean): Element | null {
  let best: Element | null = null
  let bestArea = 0
  for (const el of deepQuerySelectorAll('*', document.body)) {
    // 先用布局尺寸粗筛，避免对每个元素取计算样式
    if (vertical ? el.scrollHeight <= el.clientHeight + 1 : el.scrollWidth <= el.clientWidth + 1) continue
    if (!canScroll(el, vertical)) continue
    // visibility:hidden 的容器保留布局尺寸，按面积会排在可见面板前面
    if ((el.ownerDocument.defaultView ?? window).getComputedStyle(el).visibility === 'hidden') continue
    const area = visibleArea(el)
    if (area > bestArea) {
      best = el
      bestArea = area
    }
  }
  return best
}

/** el 自身或最近的、overflow 为 hidden / clip 的祖先：自绘滚动区常用它裁剪内容，用其可视尺寸换算滚轮距离 */
export function findClippingAncestor(el: Element | null, vertical: boolean): Element | null {
  let cur = el
  while (cur && cur !== cur.ownerDocument.body && cur !== cur.ownerDocument.documentElement) {
    const style = (cur.ownerDocument.defaultView ?? window).getComputedStyle(cur)
    if (/(hidden|clip)/.test(vertical ? style.overflowY : style.overflowX)) return cur
    cur = composedParent(cur)
  }
  return null
}

/**
 * 在 target 上派发合成 wheel 事件。合成事件不会触发浏览器原生滚动，但页面自己监听 wheel 平移内容的区域
 * （自绘列表、时间线、地图）会响应。返回事件是否被 preventDefault，以及 wait 期间页面 DOM 是否有变化
 * （不含 SDK 遮罩与高亮层）：自绘区域滚到末尾时通常仍会调用 preventDefault，但页面内容不再变化。
 * wait 默认只等待 DOM 稳定；如果滚轮处理函数需要等请求返回才渲染，调用方应传入包含请求等待的函数。
 */
export async function dispatchWheel(
  target: Element,
  delta: { deltaX?: number; deltaY?: number },
  wait: () => Promise<unknown> = waitForDomSettled
): Promise<{ prevented: boolean; mutated: boolean }> {
  let mutated = false
  const check = (records: MutationRecord[]) => {
    if (records.some((r) => !isSdkOverlayRecord(r))) mutated = true
  }
  const observer = new MutationObserver(check)
  const options = { subtree: true, childList: true, attributes: true, characterData: true }
  const { body } = target.ownerDocument
  observer.observe(body, options)
  // body 子树的观察不进入 shadow root；自绘列表的行组件可能只改自己的 shadow DOM，所以每个 open shadow root 都要观察
  for (const el of deepQuerySelectorAll('*', body)) if (el.shadowRoot) observer.observe(el.shadowRoot, options)
  const rect = target.getBoundingClientRect()
  const event = new WheelEvent('wheel', {
    ...delta,
    deltaMode: 0,
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2
  })
  target.dispatchEvent(event)
  await wait()
  // disconnect 会丢弃尚未投递给回调的记录
  check(observer.takeRecords())
  observer.disconnect()
  return { prevented: event.defaultPrevented, mutated }
}
