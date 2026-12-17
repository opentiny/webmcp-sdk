/**
 * a11y/utils.ts
 *
 * 存放生成无障碍树时的通用工具函数：可见性判断、纯文本兜底、Shadow DOM 组合树遍历等。
 * 角色推断与状态 token 解析已统一迁移到 ./config（resolveA11yRole/resolveA11yStates/resolveA11yInfo）。
 */

import { isTabbable } from 'tabbable'
import { isEditingHost, resolveA11yRole, type ResolvedA11yConfig } from './config'
import { deepQuerySelectorAll } from '../utils/dom'
import { isHidden, isNonContentElement } from './visibility'
import { collectTextExcludingSensitive, getComposedParent, isInsideSensitiveControl, isSensitiveField } from './sensitive'
import { getFrameDocument } from './frame'

export { isHidden, isNonContentElement }

/**
 * 判断元素是否"自身"呈现 cursor:pointer（而非从祖先继承而来）。
 *
 * 背景：CSS 的 `cursor` 属性会向子孙继承。可点击容器（如 <a>、自定义卡片 .card-wrapper）
 * 一旦设置 cursor:pointer，其内部所有子孙的 computed cursor 都会变成 pointer。
 * 若仅凭「computed cursor === pointer」判定交互性，会让容器的可点击性"传染"给全部子孙，
 * 产生大量误报 ref（父容器 cursor:pointer 泛滥到每个子节点）。
 *
 * 业界主流 DOM 提取器（如 browser-use 的 doesElementHaveInteractivePointer）同样以
 * cursor:pointer 作为可点击性的核心兜底信号，并通过与父元素对比来定位真正的可点击"边界元素"。
 * 因此这里的判定为：元素自身 computed cursor 为 pointer，且其父元素不是 pointer —— 说明
 * 该元素（或命中它的 CSS 规则）主动声明了指针手势，是真正意义上的可点击目标。
 *
 * 无父元素（如 shadow host 边界、游离节点）时，没有可继承来源，视为自身声明。
 */
export function hasOwnPointerCursor(el: Element): boolean {
  try {
    if (window.getComputedStyle(el as HTMLElement).cursor !== 'pointer') return false
    const parent = el.parentElement
    if (!parent) return true
    return window.getComputedStyle(parent).cursor !== 'pointer'
  } catch {
    // 忽略跨域 iframe 等无法访问 style 的场景
    return false
  }
}

/** 交互态伪类：cursor 常只在这些状态下声明为 pointer（如卡片 hover 时才显示手势） */
const INTERACTION_PSEUDO_RE = /:(hover|focus|focus-visible|focus-within|active)\b/gi

/**
 * 递归遍历样式表规则（含 @media / @supports 等分组规则），收集在交互伪类下声明
 * cursor:pointer 的选择器，并去掉伪类得到"主体选择器"。
 */
function collectInteractivePointerSelectors(rules: CSSRuleList, out: Set<string>): void {
  for (const rule of Array.from(rules)) {
    const styleRule = rule as CSSStyleRule
    const grouping = rule as CSSGroupingRule
    // @media / @supports 等分组规则：自身无 selectorText，递归其子规则
    if (!styleRule.selectorText && grouping.cssRules) {
      collectInteractivePointerSelectors(grouping.cssRules, out)
      continue
    }
    const sel = styleRule.selectorText
    if (!sel || !styleRule.style || styleRule.style.cursor !== 'pointer') continue
    if (!/:(hover|focus|focus-visible|focus-within|active)\b/i.test(sel)) continue
    for (const part of sel.split(',')) {
      const base = part.replace(INTERACTION_PSEUDO_RE, '').trim()
      // 去掉伪类后可能为空（如 `:hover`）或过宽（`*`），跳过以免误伤全页
      if (base && base !== '*') out.add(base)
    }
  }
}

/**
 * 收集页面中"仅在 :hover/:focus/:active 等交互态下声明 cursor:pointer"的元素集合。
 *
 * 背景（华为云控制台实测）：大量可点击卡片（如 `.container-wrapper .shadow:hover{cursor:pointer}`）
 * 只在鼠标悬停时才显示手势，静止态 `getComputedStyle(el).cursor` 读到的是 `auto`，
 * 因此仅凭 computed cursor 的判定（含业界 getComputedStyle 方案）会漏判这类元素。
 * 这里通过扫描样式表把这类"交互态手势"补齐，作为可点击性的兜底信号。
 *
 * 每次构建树只调用一次（O(规则数) 扫描 + 一次合并查询），避免逐元素扫描样式表。
 */
export function collectHoverPointerElements(root: Element, includeRoot = false): Set<Element> {
  const set = new Set<Element>()
  const selectorSet = new Set<string>()
  try {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList | null = null
      try {
        rules = sheet.cssRules
      } catch {
        // 跨域样式表无法访问 cssRules，跳过
        continue
      }
      if (rules) collectInteractivePointerSelectors(rules, selectorSet)
    }
  } catch {
    return set
  }
  if (selectorSet.size === 0) return set

  const selectors = Array.from(selectorSet)
  // 优先合并为单条选择器一次性查询；若含非法片段导致整体失败，退化为逐条查询保证鲁棒
  try {
    const combined = selectors.join(', ')
    if (includeRoot && root.matches(combined)) set.add(root)
    for (const el of deepQuerySelectorAll(combined, root)) set.add(el)
    return set
  } catch {
    for (const sel of selectors) {
      try {
        if (includeRoot && root.matches(sel)) set.add(root)
        for (const el of deepQuerySelectorAll(sel, root)) set.add(el)
      } catch {
        // 忽略非法选择器
      }
    }
  }
  return set
}


/** 节点自身或组合树祖先（含分配到的 `<slot>`）是否在 excluded 中 */
export function isInExcludedSubtree(node: Element, excluded?: ReadonlySet<Element>): boolean {
  if (!excluded?.size) return false
  for (let cur: Element | null = node; cur; cur = getComposedParent(cur)) {
    if (excluded.has(cur)) return true
  }
  return false
}

/** node 或它到 root（不含）之间的某个组合树祖先（含分配到的 `<slot>`）是否在 excluded 中 */
function isWithinExcluded(node: Element, root: Element, excluded?: ReadonlySet<Element>): boolean {
  if (!excluded?.size) return false
  for (let cur: Element | null = node; cur && cur !== root; cur = getComposedParent(cur)) {
    if (excluded.has(cur)) return true
  }
  return false
}

/**
 * 收集元素自身或子孙节点的 title，用作图标按钮等无文本节点的名字兜底。
 * 云控制台常见模式：可点击容器无 aria-label，title 挂在内部 span 上。
 * @param excluded 不读取 title 的元素（如黑名单），跳过其整棵子树
 */
export function collectTitleLabel(el: Element, excluded?: ReadonlySet<Element>): string {
  const selfTitle = el.getAttribute('title')?.trim()
  if (selfTitle) return selfTitle

  // 跳过敏感控件内部节点（如敏感 <select> 的 <option title>），避免以 title 暴露选项；跳过 excluded 子树
  const usable = (node: Element) => !isInsideSensitiveControl(node) && !isWithinExcluded(node, el, excluded)
  let titled = el.querySelector('[title]')
  if (titled && !usable(titled)) {
    titled = Array.from(el.querySelectorAll('[title]')).find(usable) ?? null
  }
  const childTitle = titled?.getAttribute('title')?.trim()
  if (childTitle) return childTitle

  return ''
}

/**
 * 收集子孙节点的文本内容，用作无障碍名字的兜底。
 * 当普通计算无法提取文本时，遍历后代并拼接可见文本。
 * @param config 已规整的无障碍配置；传入后角色判断会尊重页面自定义 roles 规则
 * @param options.excluded 不收集文字的元素（如黑名单），跳过其整棵子树；el 自身不检查，由调用方决定是否收集
 * @param options.composed 按 composed tree 遍历：进入 shadow root、展开 `<slot>`，不读未分配到 slot 的 light DOM 文字
 */
export function collectDescendantText(
  el: Element,
  config?: ResolvedA11yConfig,
  options: { excluded?: ReadonlySet<Element>; composed?: boolean } = {},
): string {
  const { excluded, composed = false } = options
  if (isSensitiveField(el)) return ''
  let text = ''
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += (node.textContent ?? '') + ' '
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element
      // 根节点若是 style/script 则整段丢弃；子孙遇到非内容标签则跳过子树
      if (element !== el && isNonContentElement(element)) return
      if (isHidden(element) && element !== el) return
      if (element !== el && excluded?.has(element)) return
      // 沿 light DOM 遍历会跳过 shadow 内部：已分配元素经过的 slot 与 wrapper 在 excluded 中时也跳过
      if (
        !composed &&
        element !== el &&
        element.assignedSlot &&
        element.parentElement &&
        isWithinExcluded(element.assignedSlot, element.parentElement, excluded)
      ) {
        return
      }
      // 根为非内容元素时不收集（防御）
      if (element === el && isNonContentElement(element)) return

      // 如果遇到嵌套的列表项或其他交互/语义节点，停止向下遍历该子树，避免兜底文本重复吸收
      if (element !== el) {
        if (isSensitiveField(element)) return
        const tag = element.tagName.toLowerCase()
        const role = resolveA11yRole(element, config)
        const isInteractiveTag = ['button', 'a', 'input', 'select', 'textarea', 'li', 'option'].includes(tag)
        const isInteractiveRole = ['button', 'link', 'checkbox', 'radio', 'textbox', 'listitem', 'option', 'combobox', 'listbox'].includes(role)
        const isTrulyInteractive = isTabbable(element as HTMLElement)
        const isOwnPointer = hasOwnPointerCursor(element)
        const isMeaningfullyInteractive = isTrulyInteractive && !(role === 'generic' && !isOwnPointer)

        if (isMeaningfullyInteractive || isInteractiveTag || isInteractiveRole || isEditingHost(element)) {
          return
        }
      }

      for (const child of composed ? composedChildNodes(element) : Array.from(element.childNodes)) {
        walk(child)
      }
    }
  }
  walk(el)
  return text.trim().replace(/\s+/g, ' ')
}

// 按 assignedElements 方法识别 <slot>，不用 instanceof：同源 iframe 内的节点属于另一个 realm
function isSlotElement(node: Element): node is HTMLSlotElement {
  return typeof (node as Partial<HTMLSlotElement>).assignedElements === 'function'
}

/**
 * 元素在 composed tree 中的子节点（含文本节点）：有 shadowRoot 时遍历 shadow tree，
 * `<slot>` 换成分配给它的节点（没有分配时用 slot 自身的内容），未分配到 slot 的 light DOM 节点不渲染、不返回。
 */
function composedChildNodes(el: Element): Node[] {
  if (el.shadowRoot) return Array.from(el.shadowRoot.childNodes)
  if (isSlotElement(el)) {
    // 不用 flatten：嵌套 slot 逐层展开，每层都要经过隐藏判断
    const assigned = el.assignedNodes()
    if (assigned.length > 0) return assigned
  }
  return Array.from(el.childNodes)
}

/**
 * 获取元素在 composed tree（组合树）中的有效子元素
 *
 * Shadow DOM 场景下，简单拼接 el.children + el.shadowRoot.children 不符合浏览器
 * 实际渲染和无障碍树使用的组合树语义：slotted 节点应出现在 <slot> 的位置而非
 * host 下，<slot> 本身不应作为噪音节点出现，未被任何 slot 接收的 light children
 * 在组合树中不可见。
 *
 * 因此：有 shadowRoot 时遍历 shadow tree，遇到 <slot> 用 assignedElements 替换；
 * 无 shadowRoot 时直接遍历 light DOM children。
 */
export function getComposedChildren(el: Element): Element[] {
  // 同源 iframe：子节点是其文档 body 的子元素；body 只有文字时返回 body 本身，由文本兜底输出这些文字。
  // 跨源时 getFrameDocument 返回 null，没有子节点。body 不经过 buildVNode，隐藏判断在这里做
  if (el.tagName === 'IFRAME') {
    const body = getFrameDocument(el)?.body
    if (!body || isHidden(body)) return []
    return body.children.length > 0 ? Array.from(body.children) : [body]
  }
  // <slot> 可嵌套在 shadow tree 的任意层级（如 <div><slot/></div>），递归时
  // wrapper 节点无 shadowRoot 走 light 分支，因此两个分支都需解析 <slot>。
  // light DOM 中不会出现 <slot>，检查无副作用。
  const source = el.shadowRoot ? el.shadowRoot.children : el.children
  const result: Element[] = []
  for (const node of Array.from(source)) {
    if (isSlotElement(node)) {
      const assigned = node.assignedElements({ flatten: true })
      // 有分配节点时用 slotted 内容；否则用 slot 的 fallback content
      result.push(...(assigned.length > 0 ? assigned : Array.from(node.children)))
    } else {
      result.push(node)
    }
  }
  return result
}

/**
 * 提取元素的 tooltip / 帮助提示文本
 *
 * 按以下优先级查找（返回首个非空结果）：
 * 1. title 属性
 * 2. aria-describedby 引用的元素文本
 * 3. data-tooltip / data-tips 自定义属性
 * 4. 框架级 tooltip 内容（如 Tiny3 tp-helptip 内的 .tp-helptip-label 文本）
 * 4b. 框架级 overflow 指令（Tiny3 tioverflow / Angular Material matTooltip）
 *
 * 即使 tooltip 容器被隐藏（display:none / opacity:0），也提取其文本内容，
 * 让 AI 无需 hover 即可获取帮助信息。
 */
export function extractTooltipText(el: Element): string {
  // 1. title 属性
  const title = el.getAttribute('title')
  if (title && title.trim()) {
    return title.trim().replace(/"/g, '\\"').substring(0, 200)
  }

  // 2. aria-describedby → 查找引用元素的文本（即使隐藏也提取，同时过滤敏感表单控件子树）
  const describedby = el.getAttribute('aria-describedby')
  if (describedby) {
    for (const id of describedby.split(/\s+/)) {
      const ref = el.ownerDocument.getElementById(id)
      if (ref) {
        const text = collectTextExcludingSensitive(ref).trim().replace(/\s+/g, ' ')
        if (text) {
          return text.replace(/"/g, '\\"').substring(0, 200)
        }
      }
    }
  }

  // 3. data-tooltip / data-tips 自定义属性
  for (const attr of ['data-tooltip', 'data-tips', 'data-tip']) {
    const val = el.getAttribute(attr)
    if (val && val.trim()) {
      return val.trim().replace(/"/g, '\\"').substring(0, 200)
    }
  }

  // 4. 框架级 tooltip 内容检测
  // Tiny3 tp-helptip: 查找子元素 .tp-helptip-label 的文本
  const tag = el.tagName.toLowerCase()
  if (tag === 'tp-helptip' || el.closest('tp-helptip')) {
    const helptipRoot = tag === 'tp-helptip' ? el : el.closest('tp-helptip')!
    const label = helptipRoot.querySelector('.tp-helptip-label, [class*="tp-helptip-label"]')
    if (label) {
      const text = collectTextExcludingSensitive(label).trim()
      if (text) {
        return text.replace(/"/g, '\\"').substring(0, 200)
      }
    }
  }

  // 4b. 框架级 tooltip 内容检测
  // Angular Material matTooltip: 属性值即 tooltip 文本
  const matTooltip = el.getAttribute('mattooltip') || el.getAttribute('matTooltip')
  if (matTooltip && matTooltip.trim()) {
    return matTooltip.trim().replace(/"/g, '\\"').substring(0, 200)
  }

  return ''
}

/** 选项的显示文字：`label` 属性优先，其次文本内容，空白折叠 */
export function optionLabel(option: HTMLOptionElement): string {
  return (option.label || option.textContent || '').replace(/\s+/g, ' ').trim()
}

/** 下拉中用户能看到的选项：选项及其所在的 `<optgroup>` 都未隐藏，也不在 excluded（黑名单）中 */
export function listSelectableOptions(select: HTMLSelectElement, excluded?: ReadonlySet<Element>): HTMLOptionElement[] {
  return Array.from(select.options).filter((option) => {
    for (let node: Element | null = option; node && node !== select; node = node.parentElement) {
      if (isHidden(node) || excluded?.has(node)) return false
    }
    return true
  })
}
