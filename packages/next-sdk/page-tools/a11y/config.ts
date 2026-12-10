/**
 * a11y/config.ts
 *
 * 统一无障碍配置（A11yConfig）：把角色推断、状态推断、白/黑名单、自定义属性、
 * 弹窗选择器等配置项收敛为一个对象，并提供：
 * 1. 声明式规则（roles/states）的合并与匹配逻辑
 * 2. 底层的逐元素解析函数（resolveA11yRole/resolveA11yStates/resolveA11yInfo）
 *
 * 运行期读写 API 统一由 ../tool-config.ts 的 getPageAgentToolConfig/setPageAgentToolConfig 提供
 * （a11yConfig 是其中一个字段），这里不再单独维护一套 get/set。
 */

import { TAG_ROLE_MAP, INPUT_TYPE_ROLE, DEFAULT_ERROR_SELECTORS, DEFAULT_WARNING_SELECTORS, DEFAULT_DIALOG_SELECTORS, DEFAULT_ROLE_OVERRIDES, DEFAULT_TOOLTIP_SELECTORS } from './constants'
import {
  REDACTED_VALUE,
  SENSITIVE_EXPOSED_ATTRIBUTES,
  collectEditingHostText,
  hasNonEmptyControlValue,
  isSensitiveField,
} from './sensitive'

// ─── 类型定义 ────────────────────────────────────────────────────────────

export interface A11yMatcher {
  /**
   * 标准 CSS 选择器。优先使用 selector，仅当选择器表达不了时再写 match。
   * - **states**：通用状态（如 `selected`）用 `closest` 判断自身或祖先是否命中；
   *   **例外**：`error` / `warning` 默认用 `matches` 仅匹配自身，仅表单控件（含经 `roles` 解析为
   *   `textbox`/`combobox` 等表单角色的元素）允许通过 `closest` 继承外层表单项容器的校验态，避免整树传染
   * - **roles**：用 `matches` 仅判断自身是否命中（避免角色传染给子孙节点）
   * 支持标签/属性/id/组合选择器，也支持字符串数组（任意一个命中即可）。
   */
  selector?: string | string[]
  /** 自定义判断函数，优先级高于 selector，用于读取计算样式、组合条件等选择器表达不了的场景 */
  match?: (el: Element) => boolean
}

export type A11yStateName =
  | 'checked' | 'selected' | 'pressed' | 'current' | 'expanded' | 'hasPopup'
  | 'disabled' | 'readonly' | 'required' | 'invalid' | 'busy'
  | 'error' | 'warning'
  | (string & {}) // 允许任意自定义状态名，同时保留标准值的自动补全

export interface A11yRoleRule extends A11yMatcher {
  /** 命中后赋予的 ARIA 角色，如 'tab' | 'tabpanel' | 'switch' | 'treeitem' */
  role: string
  /** 为 true 时覆盖元素已有的显式 role 属性，默认 false（不覆盖开发者显式设置） */
  force?: boolean
  /**
   * 可选声明可访问名（不改 DOM）。
   * 用于 landmark / 布局容器等无 aria-label、且子树多为交互节点时，避免被剪枝穿透，
   * 并在 YAML 中输出可读分区名（如 navigation "侧边导航"）。
   */
  name?: string
}

export interface A11yConfig {
  /** 角色推断规则：用于弥补页面缺失的语义 role（如自定义 Tab 组件没有 role=tab） */
  roles?: A11yRoleRule[]
  /** 状态推断规则：key 为状态名，value 为一条或多条规则（命中任意一条即成立），与标准 aria-* 检测结果取"或" */
  states?: Partial<Record<A11yStateName, A11yMatcher | A11yMatcher[]>>
  /** 白名单：强制识别为可交互元素并纳入无障碍树。支持 Element 引用或 CSS 选择器字符串（字符串每次动态解析，适配 SPA 重渲染） */
  whitelist?: Array<Element | string>
  /** 黑名单：强制从无障碍树中排除，规则同上 */
  blacklist?: Array<Element | string>
  /** 额外暴露的自定义 DOM 属性（作为 token 输出，如 [data-testid="xxx"]） */
  exposedAttributes?: string[]
}

/** 单个元素解析出的完整无障碍信息 */
export interface A11yInfo {
  role: string
  tokens: string[]
  /** 命中的 role 规则所声明的可访问名（若有） */
  name?: string
}

/** 标记已与默认值合并并规整过的配置，避免热路径上二次 merge 导致默认规则翻倍 */
const RESOLVED_A11Y_BRAND = Symbol.for('@opentiny/next-sdk:ResolvedA11yConfig')

/**
 * 合并/规整后的完整无障碍配置：与用户书写的 {@link A11yConfig} 的唯一区别是
 * states 的每个状态名都统一规范化为数组（不再是 `A11yMatcher | A11yMatcher[]`）。
 * resolveA11yInfo 内部与 getPageAgentToolConfig().a11yConfig 读取到的都是这个类型。
 */
export interface ResolvedA11yConfig {
  roles: A11yRoleRule[]
  states: Partial<Record<A11yStateName, A11yMatcher[]>>
  whitelist: Array<Element | string>
  blacklist: Array<Element | string>
  exposedAttributes: string[]
  readonly [RESOLVED_A11Y_BRAND]?: true
}

function markResolved(config: ResolvedA11yConfig): ResolvedA11yConfig {
  return Object.assign(config, { [RESOLVED_A11Y_BRAND]: true as const })
}

/** 是否为 {@link mergeA11yConfig}/{@link mergeA11yConfigs} 产出的已规整配置 */
export function isResolvedA11yConfig(
  config?: A11yConfig | ResolvedA11yConfig | null,
): config is ResolvedA11yConfig {
  return !!config && (config as ResolvedA11yConfig)[RESOLVED_A11Y_BRAND] === true
}

/** 内置已知状态名（用于区分"标准状态"与"用户自定义状态"，避免重复输出 token） */
const STANDARD_STATE_NAMES: string[] = [
  'checked', 'selected', 'pressed', 'current', 'expanded', 'hasPopup',
  'disabled', 'readonly', 'required', 'invalid', 'busy',
  'error', 'warning',
]

// ─── 默认配置 ────────────────────────────────────────────────────────────

// 检测 CSS 激活/选中状态类名（用于未使用标准 ARIA 的 Tab/选项组件，如按钮组/镜像选择）
// 仅当作为独立 class 词或有连字符前缀时匹配，避免误匹配 "interactive" 等
const DEFAULT_SELECTED_CLASS_RE = /\b(is-active|isActive|is-selected|isSelected|is-current|isCurrent|active-item|activeItem|tab-active|tabActive|active|selected|current)\b/

function defaultSelectedMatch(el: Element): boolean {
  const cls = typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className : ''
  if (!cls || !DEFAULT_SELECTED_CLASS_RE.test(cls)) return false
  // 只对有明确角色的元素输出，避免太多噪音
  const role = el.getAttribute('role') || el.tagName.toLowerCase()
  return ['button', 'option', 'a', 'li', 'generic'].includes(role) || role.startsWith('tab')
}

/** 默认生效的无障碍配置：零配置即可覆盖 ARIA 标准 + 主流 UI 框架的常见错误/警告/选中态检测 */
export const DEFAULT_A11Y_CONFIG: ResolvedA11yConfig = markResolved({
  // 框架级 role 覆盖：Tiny3 Tabs、tp-helptip 等非标准 UI 组件（规则定义见 constants.ts）
  // + dialog/tooltip 选择器转为 role 规则，统一走 roles 通道做 role 推断与 DOM 检测
  roles: [
    ...DEFAULT_ROLE_OVERRIDES,
    // Dialog：补齐缺失的 role="dialog"（如 Tiny3 ti3-modal、Element Plus el-dialog）
    ...DEFAULT_DIALOG_SELECTORS.map(s => ({ selector: s, role: 'dialog' })),
    // Tooltip：补齐缺失的 role="tooltip"（如 Tiny3 ti3-tooltip、Element Plus el-tooltip-popper）
    ...DEFAULT_TOOLTIP_SELECTORS.map(s => ({ selector: s, role: 'tooltip' })),
  ] as A11yRoleRule[],
  states: {
    selected: [
      { match: defaultSelectedMatch },
      // Tiny3 按钮组/单选按钮组：选中 class 在容器上（.ti3-btn-item-container.ti3-active），
      // 内部 button 自身无 aria-selected / ti3-active，需靠 closest 命中
      { selector: '.ti3-btn-item-container.ti3-active' },
    ],
    error: [{ selector: DEFAULT_ERROR_SELECTORS }],
    warning: [{ selector: DEFAULT_WARNING_SELECTORS }],
  },
  whitelist: [],
  blacklist: [],
  exposedAttributes: [],
})

// ─── 匹配辅助 ────────────────────────────────────────────────────────────

/** 将 selector 规整为单个 CSS 选择器字符串：数组按逗号拼接为选择器列表，语义等价于"任意一个命中即可" */
function normalizeSelector(selector?: string | string[]): string | undefined {
  if (!selector) return undefined
  const joined = Array.isArray(selector) ? selector.filter(Boolean).join(', ') : selector
  return joined || undefined
}

/**
 * 从 roles 规则中提取指定角色的所有 CSS 选择器（展平为一维 string[]）。
 * 供 DOM 检测函数（detectPageDialog / getVisibleTooltipElements）复用：
 * 这些函数需要选择器字符串做 deepQuerySelectorAll，而非 matches 判断。
 */
export function getSelectorsForRole(roles: A11yRoleRule[], targetRole: string): string[] {
  const selectors: string[] = []
  for (const rule of roles) {
    if (rule.role !== targetRole || !rule.selector) continue
    if (Array.isArray(rule.selector)) {
      selectors.push(...rule.selector.filter(Boolean) as string[])
    } else {
      selectors.push(rule.selector)
    }
  }
  return selectors
}

/**
 * 通用匹配：match 优先；selector 用 closest（自身或祖先）。
 * 用于 states：容器上的 error/selected class 需要能命中内部元素。
 */
function matchesRule(el: Element, rule: A11yMatcher): boolean {
  if (rule.match) {
    try {
      return !!rule.match(el)
    } catch {
      return false
    }
  }
  const selector = normalizeSelector(rule.selector)
  if (selector) {
    try {
      return !!el.closest(selector)
    } catch {
      // 忽略非法选择器
      return false
    }
  }
  return false
}

/**
 * 角色匹配：match 优先；selector 用 matches（仅自身）。
 * 避免 `{ role: 'tab', selector: '.tab-item' }` 把 tab 角色传染给子孙节点。
 */
function matchesRoleRule(el: Element, rule: A11yMatcher): boolean {
  if (rule.match) {
    try {
      return !!rule.match(el)
    } catch {
      return false
    }
  }
  const selector = normalizeSelector(rule.selector)
  if (selector) {
    try {
      return !!el.matches(selector)
    } catch {
      return false
    }
  }
  return false
}

function matchesAnyRule(el: Element, rules?: A11yMatcher | A11yMatcher[]): boolean {
  if (!rules) return false
  const list = Array.isArray(rules) ? rules : [rules]
  return list.some((rule) => matchesRule(el, rule))
}

/** 允许通过 closest() 继承容器级 error/warning 状态的表单控件 ARIA 角色 */
const VALIDATION_FORM_CONTROL_ROLES = new Set([
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
])

function isValidationFormControl(el: Element, resolvedRole: string): boolean {
  const tag = el.tagName.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  if (isEditingHost(el)) return true
  return VALIDATION_FORM_CONTROL_ROLES.has(resolvedRole.trim().toLowerCase())
}

/**
 * 校验错误/警告匹配（单次遍历，确保 match 回调每条规则仅执行一次）：
 * - 自定义 match 回调直接调用一次；
 * - selector 规则：表单控件（含经 roles 规则解析出的 combobox/textbox 等）允许通过 closest() 继承
 *   外层表单项容器（如 Element Plus .el-form-item.is-error、Bootstrap .has-error）的校验态，
 *   非表单控件（普通按钮、布局容器等）仅匹配自身 el.matches()，防止整树传染。
 */
function matchesValidationStateRule(
  el: Element,
  rules: A11yMatcher | A11yMatcher[] | undefined,
  resolvedRole: string,
): boolean {
  if (!rules) return false
  const list = Array.isArray(rules) ? rules : [rules]
  const matcher = isValidationFormControl(el, resolvedRole) ? matchesRule : matchesRoleRule
  return list.some((rule) => matcher(el, rule))
}

/** 从状态规则中提取纯 CSS 选择器列表（忽略只有 match 函数、没有 selector 的规则；数组 selector 会被展开），供页面级选择器扫描场景复用 */
export function extractSelectors(rules?: A11yMatcher | A11yMatcher[]): string[] {
  if (!rules) return []
  const list = Array.isArray(rules) ? rules : [rules]
  return list.flatMap((r) => (Array.isArray(r.selector) ? r.selector.filter(Boolean) : r.selector ? [r.selector] : []))
}

// ─── 合并逻辑 ────────────────────────────────────────────────────────────

function concatArr<T>(a?: T[], b?: T[]): T[] {
  return [...(a ?? []), ...(b ?? [])]
}

function normalizeMatcherList(value?: A11yMatcher | A11yMatcher[]): A11yMatcher[] {
  if (!value) return []
  return Array.isArray(value) ? value : [value]
}

function mergeStates(
  base?: A11yConfig['states'],
  patch?: A11yConfig['states'],
): ResolvedA11yConfig['states'] {
  const result: NonNullable<ResolvedA11yConfig['states']> = {}
  // 无论某个状态名是否被 patch 触及，都统一规范化为数组，保证 states.<name> 的返回类型一致，
  // 避免"只有被 patch 过的 key 才是数组，其余仍是单个 matcher 对象"的不一致行为
  const keys = new Set<string>([...Object.keys(base ?? {}), ...Object.keys(patch ?? {})])
  for (const key of keys) {
    result[key] = [...normalizeMatcherList(base?.[key]), ...normalizeMatcherList(patch?.[key])]
  }
  return result
}

/** 合并两份 A11yConfig：数组类字段拼接（additive，不丢失 base 中已有的规则），states 按 key 独立合并 */
export function mergeA11yConfigs(base: A11yConfig, patch: A11yConfig): ResolvedA11yConfig {
  return markResolved({
    roles: concatArr(base.roles, patch.roles),
    states: mergeStates(base.states, patch.states),
    whitelist: concatArr(base.whitelist, patch.whitelist),
    blacklist: concatArr(base.blacklist, patch.blacklist),
    exposedAttributes: concatArr(base.exposedAttributes, patch.exposedAttributes),
  })
}

/**
 * 将用户配置与默认配置合并（additive），得到最终生效的完整配置。
 * 若入参已是 {@link ResolvedA11yConfig}，直接返回（幂等，避免默认规则被再次拼接）。
 */
export function mergeA11yConfig(user?: A11yConfig | ResolvedA11yConfig): ResolvedA11yConfig {
  if (isResolvedA11yConfig(user)) return user
  return mergeA11yConfigs(DEFAULT_A11Y_CONFIG, user ?? {})
}

/**
 * 保证拿到已与默认值合并的配置：已规整则原样返回（同引用，零开销），否则与默认配置合并。
 * buildA11yTree / resolveA11yInfo 热路径应优先走此函数，避免对运行期配置反复 merge。
 */
export function ensureResolvedA11yConfig(config?: A11yConfig | ResolvedA11yConfig): ResolvedA11yConfig {
  if (isResolvedA11yConfig(config)) return config
  return mergeA11yConfig(config)
}

/** 恒等函数，仅用于书写配置时获得 TS 类型提示/校验（风格对齐 defineConfig） */
export function defineA11yConfig(config: A11yConfig): A11yConfig {
  return config
}

// ─── 角色 / 状态解析 ─────────────────────────────────────────────────────

/**
 * 判断元素是否为编辑宿主（自身声明 contenteditable，而非从祖先继承）。
 * HTML-AAM：无显式 role 时隐式角色为 textbox。
 * `contenteditable="false"` / `inherit` 不算。
 */
export function isEditingHost(el: Element): boolean {
  // 按命名空间判断 HTML 元素，不用 instanceof HTMLElement：同源 iframe 内的元素属于另一个 realm
  if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false
  const ce = (el as HTMLElement).contentEditable
  if (ce === 'true' || ce === 'plaintext-only') return true
  // jsdom 等环境对 IDL contentEditable 实现可能不完整，回退读属性
  const raw = el.getAttribute('contenteditable')
  if (raw === null) return false
  const v = raw.trim().toLowerCase()
  return v === '' || v === 'true' || v === 'plaintext-only'
}

/** 命中的声明式 role 规则（未命中配置规则时返回 null，再走显式 role / 标签隐式映射） */
function findMatchedRoleRule(el: Element, resolved: ResolvedA11yConfig): A11yRoleRule | null {
  const explicit = el.getAttribute('role')
  const hasExplicit = !!explicit && explicit !== 'presentation' && explicit !== 'none'

  for (const rule of resolved.roles) {
    if (hasExplicit && !rule.force) continue
    if (matchesRoleRule(el, rule)) return rule
  }
  return null
}

function computeRole(
  el: Element,
  resolved: ResolvedA11yConfig,
  matched: A11yRoleRule | null = findMatchedRoleRule(el, resolved),
): string {
  if (matched) return matched.role

  const explicit = el.getAttribute('role')
  if (explicit && explicit !== 'presentation' && explicit !== 'none') return explicit

  const tag = el.tagName.toLowerCase()
  if (tag === 'input') {
    const inputType = (el as HTMLInputElement).type?.toLowerCase() ?? 'text'
    return INPUT_TYPE_ROLE[inputType] ?? 'textbox'
  }
  // HTML-AAM：编辑宿主隐式 textbox（显式 role / roles 规则 / input[type] 优先）
  if (isEditingHost(el)) return 'textbox'
  return TAG_ROLE_MAP[tag] ?? 'generic'
}

function computeStates(el: Element, resolved: ResolvedA11yConfig, resolvedRole?: string): string[] {
  const tokens: string[] = []
  const aria = (k: string) => el.getAttribute(k)
  const states = resolved.states
  const has = (name: A11yStateName) => matchesAnyRule(el, states[name])

  // checked：aria-checked 三态（true/false/mixed）优先，其次原生 input.checked / label[for] 关联，最后自定义规则兜底
  const ariaChecked = aria('aria-checked')
  if (ariaChecked === 'true') {
    tokens.push('checked')
  } else if (ariaChecked === 'mixed') {
    tokens.push('checked=mixed')
  } else if (ariaChecked === 'false') {
    tokens.push('unchecked')
  } else {
    const elTag = el.tagName.toLowerCase()
    let nativeChecked: boolean | undefined
    if (elTag === 'input' && ((el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'radio')) {
      nativeChecked = (el as HTMLInputElement).checked
    } else if (elTag === 'label' && el.hasAttribute('for')) {
      // 在 label 自身的文档里查找，按 tagName 判断：同源 iframe 内的元素属于另一个 realm
      const target = el.ownerDocument.getElementById(el.getAttribute('for')!) as HTMLInputElement | null
      if (target?.tagName === 'INPUT' && (target.type === 'checkbox' || target.type === 'radio')) {
        nativeChecked = target.checked
      }
    }
    if (nativeChecked !== undefined) {
      tokens.push(nativeChecked ? 'checked' : 'unchecked')
    } else if (has('checked')) {
      tokens.push('checked')
    }
  }

  // selected：aria-selected 或自定义规则（内置默认规则覆盖常见 class 命名的 Tab/选项选中态）
  if (aria('aria-selected') === 'true' || has('selected')) {
    tokens.push('selected')
  }

  // pressed：toggle 按钮三态（true/false/mixed）
  const ariaPressed = aria('aria-pressed')
  if (ariaPressed === 'true') {
    tokens.push('pressed')
  } else if (ariaPressed === 'mixed') {
    tokens.push('pressed=mixed')
  } else if (ariaPressed !== 'false' && has('pressed')) {
    tokens.push('pressed')
  }

  // current：当前步骤/当前页（面包屑、分页、向导），支持 page/step/location/date/time 等取值
  const ariaCurrent = aria('aria-current')
  if (ariaCurrent && ariaCurrent !== 'false') {
    tokens.push(ariaCurrent === 'true' ? 'current' : `current=${ariaCurrent}`)
  } else if (has('current')) {
    tokens.push('current')
  }

  if (isDisabledState(el, resolved)) {
    tokens.push('disabled')
  }

  // hasPopup
  const ariaHasPopup = aria('aria-haspopup')
  if ((ariaHasPopup && ariaHasPopup !== 'false') || has('hasPopup')) {
    tokens.push('hasPopup')
  }

  // expanded
  if (aria('aria-expanded') === 'true' || has('expanded')) {
    tokens.push('expanded')
  }

  // invalid：校验失败（元素自身状态，区别于基于选择器判断的 [error] 容器级 token）
  const ariaInvalid = aria('aria-invalid')
  if (ariaInvalid && ariaInvalid !== 'false') {
    tokens.push(ariaInvalid === 'true' ? 'invalid' : `invalid=${ariaInvalid}`)
  } else if (has('invalid')) {
    tokens.push('invalid')
  }

  // readonly
  if (aria('aria-readonly') === 'true' || (el as HTMLInputElement).readOnly || has('readonly')) {
    tokens.push('readonly')
  }

  // required
  if (aria('aria-required') === 'true' || (el as HTMLInputElement).required || has('required')) {
    tokens.push('required')
  }

  // busy：加载中
  if (aria('aria-busy') === 'true' || has('busy')) {
    tokens.push('busy')
  }

  // orientation：滑块/tablist/toolbar 方向
  const orientation = aria('aria-orientation')
  if (orientation) tokens.push(`orientation=${orientation}`)

  // sort：表头排序方向
  const sort = aria('aria-sort')
  if (sort && sort !== 'none') tokens.push(`sort=${sort}`)

  // multiselectable
  if (aria('aria-multiselectable') === 'true') tokens.push('multiselectable')

  // heading level（h1-h6 或 aria-level）
  const headingMatch = el.tagName.match(/^H([1-6])$/)
  if (headingMatch) tokens.push(`level=${headingMatch[1]}`)
  const ariaLevel = aria('aria-level')
  if (ariaLevel && !headingMatch) tokens.push(`level=${ariaLevel}`)

  // cursor=pointer 表示"视觉上可点击"
  try {
    const style = window.getComputedStyle(el as HTMLElement)
    if (style.cursor === 'pointer') tokens.push('cursor=pointer')
  } catch {
    // 某些元素 getComputedStyle 可能抛异常，忽略
  }

  // 记录输入元素的值，以便在 fill/输入后在 A11y 树中显示并产生 Diff
  const tag = el.tagName.toLowerCase()
  const sensitive = isSensitiveField(el)
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    if (hasNonEmptyControlValue(el, tag, sensitive)) {
      // 密码、卡号、验证码等字段的值不发给模型；保留占位，fill 后仍能从 Diff 看到「已填写」
      tokens.push(sensitive ? `value="${REDACTED_VALUE}"` : `value="${(el as HTMLInputElement).value}"`)
    }
  }
  // 编辑宿主：标记可填，并用可见文本作为 value（供 fill 后 Diff）；跳过嵌套的敏感表单控件子树
  if (isEditingHost(el)) {
    const ce = (el as HTMLElement).contentEditable
    const rawCe = (el.getAttribute('contenteditable') ?? '').trim().toLowerCase()
    tokens.push(ce === 'plaintext-only' || rawCe === 'plaintext-only' ? 'contenteditable=plaintext-only' : 'contenteditable')
    if (sensitive) {
      if (hasNonEmptyControlValue(el, tag, true)) {
        tokens.push(`value="${REDACTED_VALUE}"`)
      }
    } else {
      const text = collectEditingHostText(el as HTMLElement)
      if (text) tokens.push(`value="${text}"`)
    }
  }
  if (!sensitive) {
    const valuenow = aria('aria-valuenow')
    if (valuenow) tokens.push(`valuenow="${valuenow}"`)
    // aria-valuetext 覆盖 aria-valuenow 的可读文案（如滑块显示"中"而非 50）
    const valuetext = aria('aria-valuetext')
    if (valuetext) tokens.push(`valuetext="${valuetext}"`)
  }

  // link 元素：暴露原生 target 属性值，提示 Agent 该链接会在新标签页打开
  if (tag === 'a') {
    const target = aria('target')
    if (target) tokens.push(`target=${target}`)
  }

  // 校验错误/警告状态（ARIA 标准 + 主流 UI 框架，可配置），error 优先于 warning。
  // 元素自身命中始终生效；仅表单控件（含自定义 role 推断出的 combobox/textbox）允许通过 closest() 继承容器校验态
  const effectiveRole = resolvedRole ?? computeRole(el, resolved)
  if (matchesValidationStateRule(el, states.error, effectiveRole)) {
    tokens.push('error')
  } else if (matchesValidationStateRule(el, states.warning, effectiveRole)) {
    tokens.push('warning')
  }

  // 自定义状态名（非标准 key），命中则直接输出同名 token，支持完全自定义状态（如 [highlighted]）
  for (const key of Object.keys(states)) {
    if (STANDARD_STATE_NAMES.includes(key)) continue
    if (matchesAnyRule(el, states[key])) tokens.push(key)
  }

  // 额外暴露的自定义属性白名单（敏感控件跳过 value/aria-valuenow/aria-valuetext，避免原值旁路泄漏或残留虚假占位）
  for (const attr of resolved.exposedAttributes) {
    if (sensitive && SENSITIVE_EXPOSED_ATTRIBUTES.has(attr.toLowerCase())) continue
    const val = el.getAttribute(attr)
    if (val !== null) tokens.push(`${attr}="${val}"`)
  }

  return Array.from(new Set(tokens))
}

export function resolveA11yRole(el: Element, config?: A11yConfig | ResolvedA11yConfig): string {
  return computeRole(el, ensureResolvedA11yConfig(config))
}

export function resolveA11yStates(el: Element, config?: A11yConfig | ResolvedA11yConfig): string[] {
  return computeStates(el, ensureResolvedA11yConfig(config))
}

/**
 * 统一入口（供用户直接调用的底层函数）：读取配置 -> 依据 roles/states 规则计算出该元素的
 * 完整无障碍信息（角色 + 状态 token）。buildA11yTree 内部对每个 DOM 节点也是调用这一个函数，
 * 是声明式规则与树生成结果之间唯一的桥接点；用户也可以直接调用它来调试/复用同一套解析逻辑。
 *
 * 若传入已是 {@link ResolvedA11yConfig}（如 getPageAgentToolConfig().a11yConfig），则跳过合并，
 * 避免在整树遍历时对每个节点重复 array spread / 默认规则翻倍。
 */
/** 元素自身是否禁用：`aria-disabled="true"`、原生 `disabled`，或命中 `states.disabled` 规则 */
export function isDisabledState(el: Element, resolved: ResolvedA11yConfig): boolean {
  return el.getAttribute('aria-disabled') === 'true' || (el as HTMLInputElement).disabled === true || matchesAnyRule(el, resolved.states.disabled)
}

export function resolveA11yInfo(el: Element, config?: A11yConfig | ResolvedA11yConfig): A11yInfo {
  const resolved = ensureResolvedA11yConfig(config)
  const matched = findMatchedRoleRule(el, resolved)
  const ruleName = matched?.name?.trim()
  const role = computeRole(el, resolved, matched)
  return {
    role,
    tokens: computeStates(el, resolved, role),
    ...(ruleName ? { name: ruleName } : {}),
  }
}
