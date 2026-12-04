/**
 * a11y/build.ts
 *
 * 暴露生成整棵无障碍树的主逻辑方法。
 */

import type { A11yTreeOptions, A11yTreeResult, A11yTreeShapeOptions, RefMap } from './types'
import type { A11yConfig } from './config'
import { ensureResolvedA11yConfig } from './config'
import { ElementRefAllocator } from './ref-allocator'
import { buildVNode, serializeVNode } from './vnode'
import { buildSensitiveTreeContext } from './sensitive'
import { getComposedChildren, collectHoverPointerElements } from './utils'
import { deepQuerySelectorAll } from '../utils/dom'
import { HIGHLIGHT_CONTAINER_ID } from '../page-agent-highlight'

/** 将 whitelist/blacklist 中的 Element 引用与 CSS 选择器字符串统一解析为元素集合（字符串每次动态解析，适配 SPA 重渲染） */
export function resolveElementList(list: Array<Element | string>, root: Element): Set<Element> {
  const set = new Set<Element>()
  for (const item of list) {
    if (typeof item === 'string') {
      try {
        for (const el of deepQuerySelectorAll(item, root)) set.add(el)
      } catch {
        // 忽略非法选择器
      }
    } else if (item) {
      set.add(item)
    }
  }
  return set
}

/**
 * 生成当前页面的语义化 ARIA YAML 树
 *
 * @param root 遍历起点，默认 document.body
 * @param config 统一无障碍配置（角色/状态规则、白/黑名单、自定义属性等）+ 树形状选项（pruneUnnamed/preserveRoles/refAllocator）
 */
export function buildA11yTree(root: Element = document.body, config?: A11yConfig & A11yTreeOptions): A11yTreeResult {
  return buildTree(root, config)
}

/** Internal tool-session collector; ordinary public tree reads have no shared side effects. */
export function buildA11yTreeWithPresentation(
  root: Element,
  config: A11yConfig & A11yTreeOptions,
  sources: WeakMap<Element, Element>
): A11yTreeResult {
  return buildTree(root, config, sources)
}

function buildTree(
  root: Element,
  config?: A11yConfig & A11yTreeOptions,
  sources?: WeakMap<Element, Element>
): A11yTreeResult {
  const { pruneUnnamed = true, preserveRoles = [], refAllocator, ...a11yConfig } = config ?? {}
  // 运行期 a11yConfig 通常已是 ResolvedA11yConfig，走快路径避免再次与默认配置拼接
  const resolved = ensureResolvedA11yConfig(a11yConfig)
  const shapeOpts: A11yTreeShapeOptions = { pruneUnnamed, preserveRoles }

  // 支持传入会话级稳定 ElementRefAllocator；未传时使用单次独立分配器保持向后兼容
  const allocator = refAllocator ?? new ElementRefAllocator()
  const refMap: RefMap = new Map()
  const blacklistSet = resolveElementList(resolved.blacklist, root)
  const whitelistSet = resolveElementList(resolved.whitelist, root)
  const lines: string[] = []

  // 永远过滤高亮容器
  const highlightContainer = document.getElementById(HIGHLIGHT_CONTAINER_ID)
  if (highlightContainer) blacklistSet.add(highlightContainer)

  // 一次性扫描样式表，收集只在 :hover/:focus/:active 下声明 cursor:pointer 的元素。
  // 这类元素静止态 getComputedStyle 读到 auto，需靠样式表兜底才能识别为可点击。
  const hoverPointerSet = collectHoverPointerElements(root)
  const sensitiveCtx = buildSensitiveTreeContext(root)

  // 根本身是敏感控件或位于其内部时不展开（如直接以敏感 <select> 为根），与敏感 <select> 不展开 <option> 一致
  const rootChildren =
    sensitiveCtx.sensitiveFields.has(root) || sensitiveCtx.sensitiveDescendants.has(root)
      ? []
      : getComposedChildren(root)

  const emittedRefs = new Set<number>()
  for (const child of rootChildren) {
    const vnode = buildVNode(
      child,
      allocator,
      refMap,
      blacklistSet,
      whitelistSet,
      resolved,
      hoverPointerSet,
      sensitiveCtx
    )
    if (vnode) {
      lines.push(
        ...serializeVNode(
          vnode,
          0,
          shapeOpts,
          emittedRefs,
          sensitiveCtx,
          blacklistSet,
          sources ? (target, _role, _name, source) => sources.set(target, source) : undefined
        )
      )
    }
  }

  // 仅保留序列化期间实际输出到 YAML 的活跃 #ref（支持多词 ARIA role 如 `button link`，
  // 同时剔除因单子节点折叠而未输出的父节点幽灵 #ref，保证 refMap 与快照严格一致）
  for (const key of Array.from(refMap.keys())) {
    if (!emittedRefs.has(key)) {
      refMap.delete(key)
    }
  }

  const yaml = '```yaml\n' + lines.join('\n') + '\n```'

  return {
    yaml,
    refMap,
    interactiveCount: refMap.size,
    lines
  }
}
