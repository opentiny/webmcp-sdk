/**
 * a11y/visibility.ts
 *
 * DOM 非内容节点与视觉隐藏判定（无配置依赖，供 utils / sensitive / vnode 共用并避免循环引用）。
 */

/**
 * 非内容元素：不应进入无障碍树，其内部文本也不得被 AccName / textContent 兜底吸收。
 * 云控制台常见在 body 内联 `<style>@font-face { src: url(data:font/...;base64,...) }</style>`，
 * 若不剔除，整段 base64 会变成 generic 的 name，严重浪费 LLM token。
 */
const NON_CONTENT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'link', 'meta', 'head', 'title'])

export function isNonContentElement(el: Element): boolean {
  return NON_CONTENT_TAGS.has(el.tagName.toLowerCase())
}

/** 判断元素是否应被跳过（不可见或非内容节点） */
export function isHidden(el: Element): boolean {
  if (isNonContentElement(el)) return true
  if (el.getAttribute('aria-hidden') === 'true') return true
  if ((el as HTMLElement).hidden) return true
  try {
    const style = window.getComputedStyle(el as HTMLElement)
    if (style.display === 'none' || style.visibility === 'hidden') return true
    // opacity:0 是常见的视觉隐藏方式，元素对用户不可见
    if (style.opacity === '0') return true
    // 宽或高为 0 且有 overflow 裁剪时，子内容实际不可见（如折叠的侧边栏 width:0 !important）
    // 若 overflow 为 visible，子内容仍然溢出可见，不能过滤
    const isClipX = style.overflowX !== 'visible'
    const isClipY = style.overflowY !== 'visible'
    if (parseFloat(style.width) === 0 && isClipX) return true
    if (parseFloat(style.height) === 0 && isClipY) return true
  } catch {
    // 忽略跨域 iframe 等无法访问 style 的场景
  }
  return false
}
