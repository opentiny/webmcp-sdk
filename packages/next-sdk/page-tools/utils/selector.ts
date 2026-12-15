import { finder, attr as defaultAttr } from '@medv/finder'
import { withStateFields, type ActionElementSelectors } from '../context'

/**
 * 主选择器允许的定位属性白名单（在 finder 默认 attr 启发式之上收紧）：
 * 只保留稳定定位属性，排除 value 等可能携带用户输入 / 敏感值的属性。
 */
const LOCATOR_ATTRS = new Set(['role', 'name', 'aria-label', 'rel', 'href', 'type', 'for', 'placeholder'])

function locatorAttr(name: string, value: string): boolean {
  const nameOk = name.startsWith('data-') || name.startsWith('aria-') || LOCATOR_ATTRS.has(name)
  return nameOk && defaultAttr(name, value)
}

/** 对齐 CSS.escape 的核心规则（前导数字十六进制转义、标点反斜杠转义），供无 CSS.escape 的环境兜底 */
function cssEscape(value: string): string {
  if (value === '') return ''
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!
    const code = ch.charCodeAt(0)
    if (code === 0) {
      out += '\uFFFD'
      continue
    }
    if (
      (i === 0 && code >= 0x30 && code <= 0x39) ||
      (i === 1 && value[0] === '-' && code >= 0x30 && code <= 0x39)
    ) {
      out += `\\${code.toString(16)} `
      continue
    }
    if (code >= 0x80 || /[a-zA-Z0-9_-]/.test(ch)) {
      out += ch
      continue
    }
    out += `\\${ch}`
  }
  return out
}

/** finder 依赖全局 CSS.escape；jsdom 单测与极老环境缺失时补最小实现 */
function ensureCssEscape(): void {
  const g = globalThis as { CSS?: { escape?: (value: string) => string } }
  if (!g.CSS) g.CSS = { escape: cssEscape }
  else if (typeof g.CSS.escape !== 'function') g.CSS.escape = cssEscape
}

/** 取元素所属的文档（同源 iframe 内元素属于其自身文档）；脱离文档时返回 null */
function ownerDocumentOf(el: Element): Document | null {
  const doc = el.ownerDocument
  return doc?.documentElement ? doc : null
}

/**
 * 候补选择器：从 body 起的完整 DOM 结构路径（`>` 直接子级）。
 * 每级用标签名；同标签兄弟不唯一时加 `:nth-of-type(k)`；
 * 兄弟中混排其他标签时再叠加 `:nth-child(m)`，强化对 DOM 层级与结构的依赖。
 */
function buildStructuralSelector(el: Element, doc: Document): string {
  const parts: string[] = []
  let current: Element | null = el
  while (current && current !== doc.documentElement) {
    if (current === doc.body) {
      parts.unshift('body')
      break
    }
    const parent: Element | null = current.parentElement
    const tag = current.tagName.toLowerCase()
    if (!parent) {
      // 走到 body 之外（如直接挂在 html 下）：退化为标签路径
      parts.unshift(tag)
      break
    }
    const children = Array.from(parent.children)
    const sameTag = children.filter((c) => c.tagName === current!.tagName)
    let part = tag
    if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(current) + 1})`
    // 同级混排其他标签：整体子序号与同标签序号提供的信息不同，叠加 nth-child 更抗结构变化
    if (children.length > sameTag.length) part += `:nth-child(${children.indexOf(current) + 1})`
    parts.unshift(part)
    current = parent
  }
  return parts.join(' > ')
}

/**
 * 为被操作元素生成主 / 候补 CSS 选择器。
 * - mainSelector：@medv/finder 生成的最优最短唯一选择器，优先 ID / class / 自定义属性（penalty 排序），
 *   属性经白名单收紧，不会输出 value 等敏感值。
 * - secondSelector：body 起的完整结构路径（:nth-of-type / :nth-child）。
 * - shadow DOM 内元素：document 级选择器无法穿透 shadow boundary，
 *   mainSelector 降级为最近的文档内 shadow host 的选择器，secondSelector 为 ''（避免误命中其他元素）。
 * - 元素脱离文档或生成失败（含 finder 超时）时返回 undefined，不影响动作结果。
 */
export function buildActionElement(el: Element): ActionElementSelectors | undefined {
  try {
    if (!el.isConnected) return undefined
    ensureCssEscape()
    const rootNode = el.getRootNode()
    // 按节点特征判断 ShadowRoot：同源 iframe 内的节点属于另一个 realm，不用 instanceof
    const inShadow = rootNode !== el.ownerDocument && 'host' in (rootNode as ShadowRoot)
    if (inShadow) {
      let host: Element | null = (rootNode as ShadowRoot).host
      // 嵌套 shadow tree：向上取连接文档的宿主
      while (host && !host.isConnected) {
        const hostRoot = host.getRootNode()
        host = 'host' in (hostRoot as ShadowRoot) ? (hostRoot as ShadowRoot).host : null
      }
      if (!host) return undefined
      const hostSelectors = buildActionElement(host)
      return hostSelectors ? { mainSelector: hostSelectors.mainSelector, secondSelector: '' } : undefined
    }
    const doc = ownerDocumentOf(el)
    if (!doc || !doc.body) return undefined
    const mainSelector = finder(el, {
      root: doc.body,
      attr: locatorAttr,
      seedMinLength: 1,
      timeoutMs: 1000
    })
    const secondSelector = buildStructuralSelector(el, doc)
    return { mainSelector, secondSelector }
  } catch {
    return undefined
  }
}

/**
 * 将 actionElement 统一合并进依赖 index 的动作返回值 JSON（与 scrollResult / waitResult 同层平铺）。
 * 返回文本不是 JSON（如纯文本提示）时原样返回，不破坏既有返回。
 */
export function withActionElement<
  T extends { content: Array<{ type: 'text'; text: string }> }
>(result: T, el: Element | undefined): T {
  if (!el) return result
  const text = result.content[0]?.text
  if (!text) return result
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return result
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return result
  const selectors = buildActionElement(el)
  if (!selectors) return result
  result.content[0].text = withStateFields(text, { actionElement: selectors })
  return result
}