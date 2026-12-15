import { finder, attr as defaultAttr } from '@medv/finder'
import { withStateFields, type ActionElementSelectors } from '../context'
import { collectSensitiveFields, hasNonEmptyControlValue, isSensitiveField } from '../a11y/sensitive'

/**
 * 主选择器允许的定位属性白名单（在 finder 默认 attr 启发式之上收紧）：
 * 只保留稳定定位属性，排除 value 等可能携带用户输入 / 敏感值的属性。
 * href 不在白名单内：纯路径片段可能携带 session/token 等凭据，word-like 校验挡不住。
 * ARIA 属性仅放行 aria-label（finder 默认 acceptedAttrNames 也只认它），
 * aria-describedby 等引用型 / 取值型属性不作为定位候选。
 */
const LOCATOR_ATTRS = new Set(['role', 'name', 'aria-label', 'rel', 'type', 'for', 'placeholder'])

function locatorAttrName(name: string): boolean {
  return name.startsWith('data-') || LOCATOR_ATTRS.has(name)
}

/**
 * 临时状态类：随交互变化（点击 / 悬浮 / 选中 / 展开等），不能作为稳定定位依据。
 * is-* / has-* 前缀（BEM 状态修饰惯例）与常见裸状态词一律排除，
 * 主选择器的 className 候选与候补选择器的锚点 class 都套用该规则。
 */
const TRANSIENT_STATE_CLASSES = new Set([
  'active',
  'hover',
  'hovered',
  'focus',
  'focused',
  'selected',
  'checked',
  'open',
  'opened',
  'closed',
  'current',
  'expanded',
  'collapsed',
  'loading',
  'disabled',
  'pressed',
  'dragging',
  'highlight',
  'highlighted',
  'visited'
])

function isTransientStateClass(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.startsWith('is-') || lower.startsWith('has-') || TRANSIENT_STATE_CLASSES.has(lower)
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

/**
 * 收集文档内敏感控件的非空原值：站点可能把密码等值镜像进 data-* / aria-label 属性，
 * 或写进 id / class；属性名白名单挡不住这类拷贝，须按值比对封堵。
 */
function collectSensitiveValues(doc: Document): Set<string> {
  const values = new Set<string>()
  const root = doc.documentElement
  if (!root) return values
  for (const field of collectSensitiveFields(root)) {
    const tag = field.tagName.toLowerCase()
    if (hasNonEmptyControlValue(field, tag, true)) {
      values.add((field as HTMLInputElement).value)
    }
    // 敏感 <select> 的选中项 value 同样可能承载敏感取值
    if (tag === 'select') {
      for (const opt of Array.from((field as HTMLSelectElement).selectedOptions ?? [])) {
        if (opt.value) values.add(opt.value)
      }
    }
  }
  return values
}

/** 属性值 / id / class 是否拷贝了敏感控件原值（含敏感原值片段即拒绝，防止拼接回显） */
function carriesSensitiveValue(candidate: string, sensitiveValues: Set<string>): boolean {
  if (!candidate) return false
  for (const secret of sensitiveValues) {
    if (candidate.includes(secret)) return true
  }
  return false
}

/** 取元素所属的文档（同源 iframe 内元素属于其自身文档）；脱离文档时返回 null */
function ownerDocumentOf(el: Element): Document | null {
  const doc = el.ownerDocument
  return doc?.documentElement ? doc : null
}

/**
 * 文档是否仍是其窗口的当前文档。iframe 导航、移除或替换后，旧文档的元素仍 isConnected，
 * 但旧文档不再是当前文档；读取被销毁窗口的属性可能抛错（与 page-agent-tool.ts 的判定一致）。
 */
function isActiveDocument(doc: Document): boolean {
  try {
    return doc.defaultView?.document === doc
  } catch {
    return false
  }
}

/**
 * 候补选择器：在最近稳定锚点祖先的基础上补充锚点到目标的局部 DOM 层级（`>` 直接子级），
 * 不要求从 body 建立全路径。每级用 localName；同标签兄弟不唯一时加 `:nth-of-type(k)`；
 * 兄弟中混排其他标签时再叠加 `:nth-child(m)`，强化对 DOM 层级与结构的依赖。
 */
function buildStructuralSelector(
  el: Element,
  doc: Document,
  sensitiveValues: Set<string>
): string {
  // 从目标向上找最近的稳定锚点祖先（不含目标自身）：稳定 ID 优先，其次稳定 class；
  // 排除临时状态类与敏感原值拷贝，且锚点选择器须在文档中唯一命中，不唯一时继续向上
  let anchorEl: Element | null = null
  let anchorSelector = ''
  for (let cur = el.parentElement; cur && cur !== doc.body; cur = cur.parentElement) {
    const id = cur.getAttribute('id')
    if (id && !isTransientStateClass(id) && !carriesSensitiveValue(id, sensitiveValues)) {
      const candidate = `#${cssEscape(id)}`
      if (doc.querySelectorAll(candidate).length === 1) {
        anchorEl = cur
        anchorSelector = candidate
        break
      }
    }
    for (const cls of Array.from(cur.classList)) {
      if (isTransientStateClass(cls) || carriesSensitiveValue(cls, sensitiveValues)) continue
      const candidate = `.${cssEscape(cls)}`
      if (doc.querySelectorAll(candidate).length === 1) {
        anchorEl = cur
        anchorSelector = candidate
        break
      }
    }
    if (anchorEl) break
  }

  // 从目标向上逐级构建路径段，到锚点（不含）或 body（含）为止
  const parts: string[] = []
  let current: Element | null = el
  while (current && current !== doc.documentElement && current !== anchorEl) {
    if (!anchorEl && current === doc.body) {
      parts.unshift('body')
      break
    }
    const parent: Element | null = current.parentElement
    // localName 保留 SVG 元素的大小写（如 foreignObject）：HTML 元素本就是小写，
    // tagName.toLowerCase() 会把 SVG 驼峰标签打平导致选择器匹配不到
    const tag = current.localName
    if (!parent) {
      // 走到 body 之外（如直接挂在 html 下）：退化为标签路径
      parts.unshift(tag)
      break
    }
    const children = Array.from(parent.children)
    const sameTag = children.filter((c) => c.localName === current!.localName)
    let part = tag
    if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(current) + 1})`
    // 同级混排其他标签：整体子序号与同标签序号提供的信息不同，叠加 nth-child 更抗结构变化
    if (children.length > sameTag.length) part += `:nth-child(${children.indexOf(current) + 1})`
    parts.unshift(part)
    current = parent
  }
  const path = parts.join(' > ')
  if (anchorEl) return anchorSelector + (path ? ` > ${path}` : '')
  return path
}

/**
 * 为被操作元素生成主 / 候补 CSS 选择器。**须在动作执行前调用**（动作后 DOM 变化会使
 * 选择器不再对应动作时刻的目标），调用方保存返回的快照。
 * - mainSelector：@medv/finder 从目标逐层向上生成的最优最短唯一选择器，优先目标及最近祖先的
 *   稳定 ID / class / 自定义属性（penalty 排序）；is-active / is-hover 等临时状态类被排除；
 *   属性经白名单收紧（不含 href / value）；目标为敏感控件时禁用全部属性候选，
 *   id / class / 属性值拷贝了文档内敏感控件原值的候选一律拒绝，密码等原值不会进入选择器。
 * - secondSelector：最近稳定锚点（唯一命中的 #id / .class）+ 锚点到目标的 > 局部结构路径
 *   （:nth-of-type / :nth-child）；无稳定锚点时回落为 body 起的完整结构路径。
 *   标签名用 localName 保留 SVG 大小写。
 * - shadow DOM 内元素：document 级选择器无法穿透 shadow boundary，
 *   mainSelector 降级为最近的文档内 shadow host 的选择器，secondSelector 为 ''（避免误命中其他元素）。
 * - 元素脱离文档、所属文档已不是其窗口的当前文档（iframe 导航后的旧元素），
 *   或生成失败（含 finder 超时）时返回 undefined，不影响动作结果。
 */
export function buildActionElement(el: Element): ActionElementSelectors | undefined {
  try {
    if (!el.isConnected) return undefined
    const doc = ownerDocumentOf(el)
    // 动作可能触发 iframe 导航：旧文档元素仍 isConnected，但选择器不能指向已失效的文档
    if (!doc || !doc.body || !isActiveDocument(doc)) return undefined
    ensureCssEscape()
    const rootNode = el.getRootNode()
    // 按节点特征判断 ShadowRoot：同源 iframe 内的节点属于另一个 realm，不用 instanceof
    const inShadow = rootNode !== doc && 'host' in (rootNode as ShadowRoot)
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
    // 敏感控件（密码 / 验证码 / 银行卡字段）自身的属性可能镜像原值：禁用全部属性候选，
    // 只允许 id / class / 标签 / nth；其余元素按白名单 + 敏感原值比对过滤
    const sensitiveValues = collectSensitiveValues(doc)
    const targetSensitive = isSensitiveField(el)
    const secondSelector = buildStructuralSelector(el, doc, sensitiveValues)
    if (!secondSelector) return undefined
    let mainSelector: string
    try {
      mainSelector = finder(el, {
        root: doc.body,
        idName: (name) => !carriesSensitiveValue(name, sensitiveValues),
        className: (name) => !isTransientStateClass(name) && !carriesSensitiveValue(name, sensitiveValues),
        attr: (name, value) =>
          !targetSensitive &&
          locatorAttrName(name) &&
          defaultAttr(name, value) &&
          !carriesSensitiveValue(value, sensitiveValues),
        seedMinLength: 1,
        timeoutMs: 1000
      })
    } catch {
      // finder 内部把标签名统一小写，SVG 驼峰标签（linearGradient / foreignObject）无法生成
      // 可匹配的选择器而抛错；退化为保留大小写的结构路径，仍唯一命中
      mainSelector = secondSelector
    }
    // 最终防线：任何通道（含标签兜底路径）都不得把敏感原值带进选择器
    if (carriesSensitiveValue(mainSelector, sensitiveValues)) return undefined
    return { mainSelector, secondSelector }
  } catch {
    return undefined
  }
}

/**
 * 将动作前采集的 actionElement 选择器快照统一合并进依赖 index 的动作返回值 JSON
 * （与 scrollResult / waitResult 同层平铺）。只读取快照，不再触碰 DOM——
 * 动作执行后 DOM 可能已变化，延迟采集会拿到与动作时刻不符的选择器。
 * 返回文本不是 JSON（如纯文本提示）时原样返回，不破坏既有返回。
 */
export function withActionElement<
  T extends { content: Array<{ type: 'text'; text: string }> }
>(result: T, selectors: ActionElementSelectors | undefined): T {
  if (!selectors) return result
  const text = result.content[0]?.text
  if (!text) return result
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return result
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return result
  result.content[0].text = withStateFields(text, { actionElement: selectors })
  return result
}