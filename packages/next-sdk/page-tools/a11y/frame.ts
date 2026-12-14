import { displayUrl } from '../utils/url'

/**
 * 同源 iframe 的文档。跨源、或 sandbox 未允许同源时 `contentDocument` 为 null（个别环境访问时抛错），返回 null。
 * 按 tagName 判断：嵌套 iframe 内的元素属于另一个 realm，instanceof HTMLIFrameElement 为 false。
 */
export function getFrameDocument(el: Element): Document | null {
  if (el.tagName !== 'IFRAME') return null
  try {
    return (el as HTMLIFrameElement).contentDocument
  } catch {
    return null
  }
}

/** iframe 行的来源 token：只输出 http(s) 地址，去掉查询串与 hash（常带 token 或签名） */
export function frameSourceToken(el: Element): string | undefined {
  const src = (el as HTMLIFrameElement).src
  return /^https?:/i.test(src) ? `src="${displayUrl(src)}"` : undefined
}

/**
 * 元素所在文档的视口相对当前窗口视口的偏移。同源 iframe 内元素的 getBoundingClientRect 相对 iframe 视口，
 * 在当前窗口里画边框、高亮或光标时要加上逐层 iframe 内容区（边框与内边距内侧）的位置。
 */
export function frameOffset(el: Element): { x: number; y: number } {
  let x = 0
  let y = 0
  let win = el.ownerDocument.defaultView
  while (win && win !== window) {
    const frame = win.frameElement
    if (!frame) break
    const rect = frame.getBoundingClientRect()
    const style = frame.ownerDocument.defaultView!.getComputedStyle(frame)
    x += rect.left + frame.clientLeft + parseFloat(style.paddingLeft || '0')
    y += rect.top + frame.clientTop + parseFloat(style.paddingTop || '0')
    win = frame.ownerDocument.defaultView
  }
  return { x, y }
}
