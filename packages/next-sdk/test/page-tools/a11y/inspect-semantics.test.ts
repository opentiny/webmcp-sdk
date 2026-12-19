import { buildA11yTreeWithPresentation } from '../../../page-tools/a11y/build'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inspectElementA11ySemantics, inspectPresentedRefSemantics } from '../../../page-tools/a11y/vnode'
import { buildSensitiveTreeContext } from '../../../page-tools/a11y/sensitive'
import { mergeA11yConfig } from '../../../page-tools/a11y/config'
import { ElementRefAllocator } from '../../../page-tools/a11y-tree'

afterEach(() => {
  document.body.innerHTML = ''
})
describe('单节点语义无分配副作用', () => {
  it('自定义 role/name、白名单与动态语义变化和快照同源', () => {
    document.body.innerHTML = '<div class="custom">内容</div>'
    const el = document.querySelector('div')!
    const allocator = new ElementRefAllocator()
    expect(allocator.allocate(document.body)).toBe(0)
    const config = mergeA11yConfig({ roles: [{ selector: '.custom', role: 'button', name: '声明名称' }] })
    const inspect = () =>
      inspectElementA11ySemantics(el, {
        config,
        whitelistSet: new Set([el]),
        sensitiveCtx: buildSensitiveTreeContext(document.documentElement)
      })
    expect(inspect()).toMatchObject({ role: 'button', name: '声明名称' })
    el.className = ''
    el.setAttribute('aria-label', '新名称')
    expect(inspect().name).toBe('新名称')
    expect(allocator.allocate(el)).toBe(1)
  })
  it('敏感值与 aria-labelledby 引用链安全，动态变敏感立即生效', () => {
    document.body.innerHTML =
      '<input id="secret" type="password" value="private-secret"><button aria-labelledby="secret">保存</button>'
    const el = document.querySelector('button')!
    const semantics = inspectElementA11ySemantics(el, {
      config: mergeA11yConfig(),
      whitelistSet: new Set(),
      sensitiveCtx: buildSensitiveTreeContext(document.documentElement)
    })
    expect(semantics.name).not.toContain('private-secret')
  })
})

it('复现：合并ref的当前呈现语义检查不调用会话分配器，父节点移除或重挂载不复用旧语义', () => {
  document.body.innerHTML = '<div role="button"><span id="inner">保存</span></div><div id="new" role="link"></div>'
  const allocator = new ElementRefAllocator()
  const config = mergeA11yConfig({ whitelist: ['#inner'] })
  const sources = new WeakMap<Element, Element>()
  buildA11yTreeWithPresentation(document.body, { ...config, refAllocator: allocator }, sources)
  const allocate = vi.spyOn(allocator, 'allocate')
  const el = document.querySelector('#inner')!
  const inspect = () =>
    inspectPresentedRefSemantics(
      el,
      {
        config,
        whitelistSet: new Set([el]),
        sensitiveCtx: buildSensitiveTreeContext(document.documentElement)
      },
      sources.get(el)
    )
  expect(inspect()).toMatchObject({ role: 'button', name: '保存' })
  const old = el.parentElement!
  document.querySelector('#new')!.append(el)
  old.remove()
  expect(inspect().role).not.toBe('button')
  expect(allocate).not.toHaveBeenCalled()
  allocate.mockRestore()
})

it('复现：只读呈现投影与正式构树一致过滤开放ShadowRoot内的blacklist', () => {
  document.body.innerHTML = '<div id="panel" style="cursor:pointer"><div id="host"></div><button>内钮</button></div>'
  document.querySelector('#host')!.attachShadow({ mode: 'open' }).innerHTML =
    '<span class="omit">剔除文案</span><span>可见文案</span>'
  const panel = document.querySelector('#panel')!
  const config = mergeA11yConfig({ blacklist: ['.omit'], whitelist: ['#panel'] })
  const sources = new WeakMap<Element, Element>()
  const tree = buildA11yTreeWithPresentation(document.body, config, sources)
  expect(tree.yaml).toContain('"可见文案"')
  expect(tree.yaml).not.toContain('剔除文案')
  const semantics = inspectPresentedRefSemantics(
    panel,
    { config, whitelistSet: new Set([panel]), sensitiveCtx: buildSensitiveTreeContext(document.documentElement) },
    sources.get(panel)
  )
  expect(semantics.name).toBe('可见文案')
})

it('复现：当前配置已blacklist呈现来源时，不可回退到其原始role/name使expect误通过', () => {
  document.body.innerHTML = '<button id="blocked">不应操作</button>'
  const el = document.querySelector('button')!
  const config = mergeA11yConfig({ blacklist: ['#blocked'] })
  const semantics = inspectPresentedRefSemantics(el, {
    config,
    whitelistSet: new Set(),
    sensitiveCtx: buildSensitiveTreeContext(document.documentElement)
  })
  expect(semantics.role).toBe('')
  expect(semantics.name).toBe('')
})

it('复现：语义来源仍存在但合并后的ref目标被blacklist时，不能回退目标原始名称', () => {
  document.body.innerHTML = '<div role="button"><span id="inner">保存</span></div>'
  const el = document.querySelector('#inner')!
  const sources = new WeakMap<Element, Element>()
  const firstConfig = mergeA11yConfig({ whitelist: ['#inner'] })
  buildA11yTreeWithPresentation(document.body, firstConfig, sources)
  expect(sources.get(el)).toBe(el.parentElement)
  const config = mergeA11yConfig({ whitelist: ['#inner'], blacklist: ['#inner'] })
  const semantics = inspectPresentedRefSemantics(
    el,
    { config, whitelistSet: new Set([el]), sensitiveCtx: buildSensitiveTreeContext(document.documentElement) },
    sources.get(el)
  )
  expect(semantics.role).toBe('')
  expect(semantics.name).toBe('')
})

it('复现：外层文档 hover 规则不改变 iframe 内静态文案的呈现投影', () => {
  document.body.innerHTML = '<style>.card:hover { cursor:pointer }</style><iframe></iframe>'
  const body = document.querySelector('iframe')!.contentDocument!.body
  body.innerHTML = '<div role="button" id="panel"><span class="card">保存</span><button>更多</button></div>'
  const panel = body.querySelector('#panel')!
  const config = mergeA11yConfig({ whitelist: [panel] })
  const sources = new WeakMap<Element, Element>()
  const tree = buildA11yTreeWithPresentation(document.body, config, sources)
  expect(tree.yaml).toContain('"保存"')
  const semantics = inspectPresentedRefSemantics(
    panel,
    { config, whitelistSet: new Set([panel]), sensitiveCtx: buildSensitiveTreeContext(document.documentElement) },
    sources.get(panel)
  )
  expect(semantics.name).toBe('保存')
})
