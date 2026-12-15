import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

/**
 * REQ-20261215-action-element-selectors：
 * 依赖 index 的动作（click/fill/select/hover 及带 index 的 scroll）返回值统一附带
 * actionElement: { mainSelector, secondSelector }。
 * - mainSelector：@medv/finder 生成，优先 ID / class / 自定义属性，最优最短；
 * - secondSelector：body 起的 DOM 结构路径（:nth-of-type / :nth-child）。
 */

// jsdom 无 WebGL2，避免 SimulatorMask → ai-motion 初始化刷 stderr（与 page-agent-tool.test.ts 一致）
vi.mock('../../page-tools/page-agent-mask/SimulatorMask', () => ({
  SimulatorMask: class SimulatorMask {
    shown = false
    show() {
      this.shown = true
    }
    hide() {
      this.shown = false
    }
    dispose() {}
    removeBorderElement() {}
    borderElement() {}
    setCursorPosition() {}
  },
}))

import { buildActionElement, withActionElement } from '../../page-tools/utils/selector'
import { registerPageAgentTool } from '../../page-tools/page-agent-tool'
import { initializeBuiltinWebMCP } from '../../page-tools/initialize-builtin-WebMCP'
import type { PageAgentToolInput } from '../../page-tools/schema'

// ─── 单元：buildActionElement / withActionElement ─────────────────────────

describe('buildActionElement - 主/候补选择器生成', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('有 ID 时主选择器优先用 #id，且唯一命中', () => {
    document.body.innerHTML = '<div id="app"><button id="save-button">保存</button></div>'
    const btn = document.querySelector('#save-button')!
    const sel = buildActionElement(btn)!
    expect(sel.mainSelector).toBe('#save-button')
    expect(document.querySelectorAll(sel.mainSelector)).toHaveLength(1)
    expect(document.querySelector(sel.mainSelector)).toBe(btn)
    expect(document.querySelector(sel.secondSelector)).toBe(btn)
  })

  it('无 ID 有 class 时主选择器优先用 class（penalty 低于属性与标签）', () => {
    document.body.innerHTML =
      '<form><button class="submit-btn" data-testid="submit-login">提交</button><button>取消</button></form>'
    const btn = document.querySelector('.submit-btn')!
    const sel = buildActionElement(btn)!
    expect(sel.mainSelector).toBe('.submit-btn')
    expect(document.querySelector(sel.mainSelector)).toBe(btn)
    expect(document.querySelector(sel.secondSelector)).toBe(btn)
  })

  it('无 ID/class 时用自定义 data-* 属性生成主选择器', () => {
    document.body.innerHTML = '<div><button data-testid="submit-login">提交</button><button>取消</button></div>'
    const btn = document.querySelector('[data-testid]')!
    const sel = buildActionElement(btn)!
    expect(sel.mainSelector).toBe('[data-testid="submit-login"]')
    expect(document.querySelector(sel.mainSelector)).toBe(btn)
    expect(document.querySelector(sel.secondSelector)).toBe(btn)
  })

  it('无稳定标识时主选择器退化仍可唯一命中；候补选择器为 nth-of-type 结构路径', () => {
    document.body.innerHTML = '<div><ul><li>一</li><li>二</li><li>三</li></ul></div>'
    const target = document.querySelectorAll('li')[1]
    const sel = buildActionElement(target)!
    expect(document.querySelectorAll(sel.mainSelector)).toHaveLength(1)
    expect(document.querySelector(sel.mainSelector)).toBe(target)
    expect(sel.secondSelector).toContain(':nth-of-type(2)')
    expect(sel.secondSelector.startsWith('body > ')).toBe(true)
    expect(sel.secondSelector).toContain(' > ')
    expect(document.querySelector(sel.secondSelector)).toBe(target)
  })

  it('同级混排其他标签时，候补选择器叠加 :nth-child 强化结构定位', () => {
    document.body.innerHTML =
      '<div><span>标签A</span><button>甲</button><span>标签B</span><button>乙</button></div>'
    const target = document.querySelectorAll('button')[1]
    const sel = buildActionElement(target)!
    // 第 2 个 button（nth-of-type(2)），整体第 4 个子元素（nth-child(4)）
    expect(sel.secondSelector).toContain('button:nth-of-type(2):nth-child(4)')
    expect(document.querySelector(sel.secondSelector)).toBe(target)
    expect(document.querySelector(sel.mainSelector)).toBe(target)
  })

  it('主选择器不输出 value 等可能携带敏感值的属性', () => {
    document.body.innerHTML = '<form><input value="secret123"><input value="other456"></form>'
    const target = document.querySelector('input')!
    const sel = buildActionElement(target)!
    expect(sel.mainSelector).not.toContain('secret123')
    expect(sel.mainSelector).not.toContain('value')
    expect(document.querySelector(sel.mainSelector)).toBe(target)
    expect(document.querySelector(sel.secondSelector)).toBe(target)
  })

  it('shadow DOM 内元素：主选择器降级为宿主选择器，候补选择器为空字符串', () => {
    document.body.innerHTML = '<div id="container"></div>'
    const host = document.createElement('my-widget')
    host.id = 'my-host'
    document.querySelector('#container')!.append(host)
    const inner = document.createElement('button')
    inner.textContent = '内部按钮'
    host.attachShadow({ mode: 'open' }).append(inner)

    const sel = buildActionElement(inner)!
    expect(document.querySelector(sel.mainSelector)).toBe(host)
    expect(sel.secondSelector).toBe('')
  })

  it('元素脱离文档时返回 undefined，不抛错', () => {
    const el = document.createElement('button')
    expect(buildActionElement(el)).toBeUndefined()
  })

  it('is-active / is-hover 等临时状态类不作为主选择器候选，优先稳定 class', () => {
    document.body.innerHTML =
      '<div><button class="submit-btn is-active is-hover">提交</button><button>取消</button></div>'
    const btn = document.querySelector('.submit-btn')!
    const sel = buildActionElement(btn)!
    expect(sel.mainSelector).toBe('.submit-btn')
    expect(sel.mainSelector).not.toContain('is-active')
    expect(sel.mainSelector).not.toContain('is-hover')
    expect(document.querySelector(sel.mainSelector)).toBe(btn)
  })

  it('只有临时状态类（is-* / has-* / 裸状态词）时不依赖它们，退化为结构定位仍唯一命中', () => {
    document.body.innerHTML =
      '<div><button class="is-active">甲</button><button class="active hover selected">乙</button><button class="has-error">丙</button></div>'
    for (const btn of Array.from(document.querySelectorAll('button'))) {
      const sel = buildActionElement(btn)!
      expect(sel.mainSelector).not.toContain('is-active')
      expect(sel.mainSelector).not.toContain('has-error')
      expect(sel.mainSelector).not.toContain('.active')
      expect(sel.mainSelector).not.toContain('.hover')
      expect(sel.mainSelector).not.toContain('.selected')
      expect(document.querySelectorAll(sel.mainSelector)).toHaveLength(1)
      expect(document.querySelector(sel.mainSelector)).toBe(btn)
      expect(document.querySelector(sel.secondSelector)).toBe(btn)
    }
  })

  it('候补选择器以最近稳定锚点为前缀补局部层级，不从 body 建立全路径', () => {
    document.body.innerHTML =
      '<div><section class="toolbar-panel"><div><span>标签</span><button>甲</button><button>乙</button></div></section></div>'
    const target = document.querySelectorAll('button')[1]
    const sel = buildActionElement(target)!
    expect(sel.secondSelector.startsWith('.toolbar-panel > ')).toBe(true)
    expect(sel.secondSelector).not.toContain('body')
    expect(sel.secondSelector).toContain('button:nth-of-type(2)')
    expect(document.querySelectorAll(sel.secondSelector)).toHaveLength(1)
    expect(document.querySelector(sel.secondSelector)).toBe(target)
  })

  it('候补锚点排除临时状态类与非唯一 class，取更上层的稳定 ID', () => {
    document.body.innerHTML = `
      <div id="outer-panel">
        <section class="is-active"><button>甲</button></section>
        <section class="row"><button>乙</button></section>
        <section class="row"><button>丙</button></section>
      </div>`
    // is-active 是临时类不能作锚点；.row 非唯一不能作锚点；回落 #outer-panel
    const target = document.querySelectorAll('button')[2]
    const sel = buildActionElement(target)!
    expect(sel.secondSelector.startsWith('#outer-panel > ')).toBe(true)
    expect(sel.secondSelector).not.toContain('is-active')
    expect(sel.secondSelector).not.toContain('.row')
    expect(document.querySelectorAll(sel.secondSelector)).toHaveLength(1)
    expect(document.querySelector(sel.secondSelector)).toBe(target)
  })

  it('敏感控件把密码镜像进 data-* 属性时，主选择器不输出该属性值（按敏感原值比对封堵）', () => {
    document.body.innerHTML =
      '<form><input type="password" data-secret="hunter-two-secret" value="hunter-two-secret"><input type="password" value="hunter-two-secret"></form>'
    const target = document.querySelector('[data-secret]')!
    const sel = buildActionElement(target)!
    expect(sel.mainSelector).not.toContain('hunter-two-secret')
    expect(sel.mainSelector).not.toContain('data-secret')
    expect(document.querySelector(sel.mainSelector)).toBe(target)
    expect(document.querySelector(sel.secondSelector)).toBe(target)
  })

  it('普通元素把文档内敏感控件原值拷进 data-* / id / class 时，这些候选一律拒绝', () => {
    document.body.innerHTML = `
      <form>
        <input type="password" value="hunter-two-secret">
        <button data-token="hunter-two-secret">甲</button>
        <button id="hunter-two-secret">乙</button>
        <button class="hunter-two-secret">丙</button>
      </form>`
    for (const btn of Array.from(document.querySelectorAll('button'))) {
      const sel = buildActionElement(btn)!
      expect(sel.mainSelector).not.toContain('hunter-two-secret')
      expect(document.querySelector(sel.mainSelector)).toBe(btn)
      expect(document.querySelector(sel.secondSelector)).toBe(btn)
    }
  })

  it('href 不作为主选择器候选：纯路径片段可能携带 session/token', () => {
    document.body.innerHTML = '<nav><a href="user-session">会话</a><a href="other-page">其他</a></nav>'
    const target = document.querySelector('a')!
    const sel = buildActionElement(target)!
    expect(sel.mainSelector).not.toContain('href')
    expect(sel.mainSelector).not.toContain('user-session')
    expect(document.querySelector(sel.mainSelector)).toBe(target)
    expect(document.querySelector(sel.secondSelector)).toBe(target)
  })

  it('ARIA 属性仅 aria-label 可作为主选择器候选，aria-describedby 等不放行', () => {
    document.body.innerHTML =
      '<div><button aria-label="submit-login">提交</button><button aria-describedby="help-text">帮助</button></div>'
    const labelled = document.querySelector('[aria-label]')!
    const described = document.querySelector('[aria-describedby]')!
    const sel1 = buildActionElement(labelled)!
    expect(sel1.mainSelector).toBe('[aria-label="submit-login"]')
    const sel2 = buildActionElement(described)!
    expect(sel2.mainSelector).not.toContain('aria-describedby')
    expect(document.querySelector(sel2.mainSelector)).toBe(described)
    expect(document.querySelector(sel2.secondSelector)).toBe(described)
  })

  it('SVG 驼峰标签（foreignObject / linearGradient）在候补选择器中保留大小写并唯一命中', () => {
    document.body.innerHTML =
      '<svg><foreignObject><input id="svg-input"></foreignObject><linearGradient></linearGradient></svg>'
    const input = document.querySelector('#svg-input')!
    const sel = buildActionElement(input)!
    expect(sel.secondSelector).toContain('foreignObject')
    expect(sel.secondSelector).not.toContain('foreignobject')
    expect(document.querySelectorAll(sel.secondSelector)).toHaveLength(1)
    expect(document.querySelector(sel.secondSelector)).toBe(input)
    const gradient = document.querySelector('linearGradient')!
    const sel2 = buildActionElement(gradient)!
    // finder 无法为 SVG 驼峰标签生成可匹配选择器：主选择器退化为保留大小写的结构路径
    expect(sel2.mainSelector).toContain('linearGradient')
    expect(document.querySelector(sel2.mainSelector)).toBe(gradient)
    expect(document.querySelector(sel2.secondSelector)).toBe(gradient)
  })

  it('iframe 导航后旧文档元素仍 isConnected，但文档已非当前文档：返回 undefined', () => {
    const el = document.createElement('button')
    document.body.append(el)
    const doc = el.ownerDocument
    // 模拟 iframe 导航后的旧文档：元素仍连接，但窗口的 document 已换成新文档
    const view = doc.defaultView!
    const original = Object.getOwnPropertyDescriptor(view, 'document')
    Object.defineProperty(view, 'document', { configurable: true, value: {} as Document })
    try {
      expect(el.isConnected).toBe(true)
      expect(buildActionElement(el)).toBeUndefined()
    } finally {
      if (original) Object.defineProperty(view, 'document', original)
      else Reflect.deleteProperty(view, 'document')
    }
    // 恢复后正常生成
    expect(buildActionElement(el)).toBeTruthy()
  })
})

describe('withActionElement - 统一合并', () => {
  beforeEach(() => {
    document.body.innerHTML = '<button id="merge-target">按钮</button>'
  })
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('JSON 返回文本平铺合并 actionElement 快照，保留既有字段', () => {
    const el = document.querySelector('#merge-target')!
    const selectors = buildActionElement(el)!
    const result = { content: [{ type: 'text' as const, text: '{"kind":"diff","rev":3}' }] }
    const merged = withActionElement(result, selectors)
    const parsed = JSON.parse(merged.content[0].text)
    expect(parsed.kind).toBe('diff')
    expect(parsed.rev).toBe(3)
    expect(parsed.actionElement.mainSelector).toBe('#merge-target')
    expect(document.querySelector(parsed.actionElement.secondSelector)).toBe(el)
  })

  it('非 JSON 文本原样返回，不破坏既有返回', () => {
    const el = document.querySelector('#merge-target')!
    const result = { content: [{ type: 'text' as const, text: '纯文本结果' }] }
    expect(withActionElement(result, buildActionElement(el)).content[0].text).toBe('纯文本结果')
  })

  it('快照为 undefined（未解析到元素或生成失败）时原样返回', () => {
    const result = { content: [{ type: 'text' as const, text: '{"kind":"full"}' }] }
    expect(withActionElement(result, undefined).content[0].text).toBe('{"kind":"full"}')
  })

  it('合并只读取快照：采集后 DOM 变化不影响已合并的选择器', () => {
    const el = document.querySelector('#merge-target')!
    const selectors = buildActionElement(el)!
    // 采集后元素改 id / 加临时类，模拟动作后的 DOM 变化
    el.id = 'renamed-target'
    el.classList.add('is-active')
    const result = { content: [{ type: 'text' as const, text: '{"kind":"diff"}' }] }
    const parsed = JSON.parse(withActionElement(result, selectors).content[0].text)
    expect(parsed.actionElement.mainSelector).toBe('#merge-target')
    expect(parsed.actionElement).toEqual(selectors)
  })
})

// ─── 集成：executePageAgentTool 统一出口 ──────────────────────────────────

type Execute = (args: PageAgentToolInput) => Promise<{ content: Array<{ type: string; text: string }> }>

function captureExecute(): Execute {
  initializeBuiltinWebMCP()
  const mcp = (document as any).modelContext
  let execute: Execute | null = null
  const original = mcp.registerTool.bind(mcp)
  mcp.registerTool = (tool: any, options?: unknown) => {
    if (tool?.name === 'page-agent-tool' && typeof tool.execute === 'function') {
      execute = tool.execute.bind(tool)
    }
    return original(tool, options)
  }
  try {
    registerPageAgentTool()
  } finally {
    mcp.registerTool = original
  }
  if (!execute) throw new Error('failed to capture page-agent-tool execute')
  return execute
}

function args(partial: Record<string, unknown>): PageAgentToolInput {
  return { contextLines: 2, maxMatches: 20, ...partial } as PageAgentToolInput
}

/** 先取全量状态建立 refMap，再从 YAML 中按正则提取目标元素的 #N */
async function refFromState(execute: Execute, pattern: RegExp): Promise<number> {
  const res = await execute(args({ action: 'browserState', responseMode: 'full' }))
  const state = JSON.parse(res.content[0].text)
  const m = String(state.content).match(pattern)
  if (!m) throw new Error(`未在页面树中找到目标：${pattern}\n${state.content}`)
  return Number(m[1])
}

function expectUniqueHit(selector: string, target: Element) {
  expect(selector).toBeTruthy()
  expect(document.querySelectorAll(selector)).toHaveLength(1)
  expect(document.querySelector(selector)).toBe(target)
}

const FIXTURE = `
  <form id="login-form">
    <input id="username" type="text" aria-label="用户名">
    <button type="button" class="submit-btn" data-testid="submit-login">提交</button>
    <select id="city" aria-label="城市">
      <option value="bj">北京</option>
      <option value="sh">上海</option>
    </select>
  </form>
`

describe('page-agent-tool 依赖 index 的动作统一返回 actionElement', () => {
  let execute: Execute

  beforeEach(() => {
    document.body.innerHTML = FIXTURE
    // jsdom 未实现 PointerEvent，hover 的 pointer 事件序列用 MouseEvent 代位
    ;(globalThis as any).PointerEvent ??= MouseEvent
    // jsdom 没有布局：scrollBy 桩派发 scrollend，避免每个用例等满超时（与 scroll.test.ts 一致）
    Element.prototype.scrollBy = function (this: Element) {
      queueMicrotask(() => this.dispatchEvent(new Event('scrollend')))
    } as Element['scrollBy']
    window.scrollBy = (() =>
      queueMicrotask(() => document.dispatchEvent(new Event('scrollend')))) as typeof window.scrollBy
    // jsdom 未实现命中测试：scroll 不带 index 时视口中央命中返回空
    ;(document as any).elementsFromPoint = () => []
    execute = captureExecute()
  })

  afterEach(() => {
    window.__nextSdkPageAgentToolEventCleanup?.()
    document.body.innerHTML = ''
    Reflect.deleteProperty(document, 'elementsFromPoint')
    delete (window as any).__webmcpcli_toolConfig
    delete (window as any).__webmcpcli_beforeGetBrowserState
  })

  it('click 成功后返回 actionElement，主/候补选择器均唯一命中被点击元素', async () => {
    const index = await refFromState(execute, /button #(\d+)[^\n]*"提交"/)
    const res = await execute(args({ action: 'click', index }))
    const state = JSON.parse(res.content[0].text)
    const target = document.querySelector('.submit-btn')!
    expect(state.actionElement).toBeTruthy()
    expectUniqueHit(state.actionElement.mainSelector, target)
    expectUniqueHit(state.actionElement.secondSelector, target)
    // 主选择器依赖 class / 自定义属性，不含结构链
    expect(state.actionElement.mainSelector).not.toContain('nth')
  })

  it('采集时机：click 执行后目标改 id / 加临时类 / 结构重排，返回的仍是动作前采集的选择器快照', async () => {
    const index = await refFromState(execute, /button #(\d+)[^\n]*"提交"/)
    const target = document.querySelector('.submit-btn')!
    // 动作前记录选择器基准（与 handler 内 setActionElement 同一时刻的 DOM 形态）
    const before = buildActionElement(target)!
    // 点击处理器模拟动作后的 DOM 变化：改 id、加临时状态类、在前方插入兄弟改变 nth 序号
    target.addEventListener('click', () => {
      target.id = 'renamed-after-click'
      target.classList.add('is-active')
      target.parentElement!.insertBefore(document.createElement('button'), target)
    })
    const res = await execute(args({ action: 'click', index }))
    const state = JSON.parse(res.content[0].text)
    // 返回的选择器与动作前快照完全一致，不随动作后的 DOM 变化漂移
    expect(state.actionElement).toEqual(before)
    expect(state.actionElement.mainSelector).toBe('.submit-btn')
    // 快照描述的是动作时刻的元素：改 id 后主选择器仍按原 class 命中同一元素
    expect(document.querySelector(state.actionElement.mainSelector)).toBe(target)
  })

  it('fill 成功后返回 actionElement，指向实际写入的 input', async () => {
    const index = await refFromState(execute, /textbox #(\d+)[^\n]*"用户名"/)
    const res = await execute(args({ action: 'fill', index, text: '张三' }))
    const state = JSON.parse(res.content[0].text)
    const target = document.querySelector('#username')!
    expect(state.actionElement).toBeTruthy()
    expectUniqueHit(state.actionElement.mainSelector, target)
    expectUniqueHit(state.actionElement.secondSelector, target)
  })

  it('select 成功后返回 actionElement，指向 <select>', async () => {
    const index = await refFromState(execute, /(?:combobox|listbox) #(\d+)[^\n]*"城市"/)
    const res = await execute(args({ action: 'select', index, text: '上海' }))
    const state = JSON.parse(res.content[0].text)
    const target = document.querySelector('#city')!
    expect((target as HTMLSelectElement).value).toBe('sh')
    expect(state.actionElement).toBeTruthy()
    expectUniqueHit(state.actionElement.mainSelector, target)
    expectUniqueHit(state.actionElement.secondSelector, target)
  })

  it('hover 成功后返回 actionElement，指向悬浮目标', async () => {
    const index = await refFromState(execute, /button #(\d+)[^\n]*"提交"/)
    const res = await execute(args({ action: 'hover', index }))
    const state = JSON.parse(res.content[0].text)
    const target = document.querySelector('.submit-btn')!
    expect(state.actionElement).toBeTruthy()
    expectUniqueHit(state.actionElement.mainSelector, target)
    expectUniqueHit(state.actionElement.secondSelector, target)
  })

  it('scroll 带 index 时返回 actionElement，指向 index 元素', async () => {
    const index = await refFromState(execute, /button #(\d+)[^\n]*"提交"/)
    const res = await execute(args({ action: 'scroll', index, down: true, pixels: 100 }))
    const state = JSON.parse(res.content[0].text)
    const target = document.querySelector('.submit-btn')!
    expect(state.actionElement).toBeTruthy()
    expectUniqueHit(state.actionElement.mainSelector, target)
    expectUniqueHit(state.actionElement.secondSelector, target)
    // 既有字段不受影响
    expect(state.scrollResult).toBeTruthy()
  })

  it('scroll 不带 index 时不返回 actionElement', async () => {
    await refFromState(execute, /button #(\d+)[^\n]*"提交"/)
    const res = await execute(args({ action: 'scroll', down: true, pixels: 100 }))
    const state = JSON.parse(res.content[0].text)
    expect(state.actionElement).toBeUndefined()
    expect(state.scrollResult).toBeTruthy()
  })

  it('select 无匹配选项失败时，错误返回同样含 actionElement（index 已解析到元素）', async () => {
    const index = await refFromState(execute, /(?:combobox|listbox) #(\d+)[^\n]*"城市"/)
    const res = await execute(args({ action: 'select', index, text: '广州' }))
    expect((res as any).isError).toBe(true)
    const state = JSON.parse(res.content[0].text)
    expect(state.error).toContain('没有与「广州」匹配的选项')
    const target = document.querySelector('#city')!
    expect(state.actionElement).toBeTruthy()
    expectUniqueHit(state.actionElement.mainSelector, target)
    expectUniqueHit(state.actionElement.secondSelector, target)
  })

  it('click 缺少 index 早退时不返回 actionElement', async () => {
    await refFromState(execute, /button #(\d+)[^\n]*"提交"/)
    const res = await execute(args({ action: 'click' }))
    const state = JSON.parse(res.content[0].text)
    expect(state.error).toContain('缺少元素索引')
    expect(state.actionElement).toBeUndefined()
  })

  it('不依赖 index 的动作（browserState/searchTree/executeJavascript）不返回 actionElement', async () => {
    const stateRes = await execute(args({ action: 'browserState', responseMode: 'full' }))
    expect(JSON.parse(stateRes.content[0].text).actionElement).toBeUndefined()

    const searchRes = await execute(args({ action: 'searchTree', query: '提交' }))
    const searchText = searchRes.content[0].text
    try {
      expect(JSON.parse(searchText).actionElement).toBeUndefined()
    } catch {
      expect(searchText).not.toContain('actionElement')
    }

    const jsRes = await execute(args({ action: 'executeJavascript', script: 'return 1+1' }))
    expect(jsRes.content[0].text).not.toContain('actionElement')
  })

  it('click 解析到 shadow host 内部按钮时，actionElement 主选择器降级为宿主选择器', async () => {
    document.body.innerHTML = '<div id="shadow-area"></div>'
    const host = document.createElement('my-widget')
    host.id = 'shadow-host'
    host.setAttribute('role', 'button')
    host.setAttribute('aria-label', '影子按钮')
    document.querySelector('#shadow-area')!.append(host)
    const inner = document.createElement('button')
    inner.textContent = '内部按钮'
    host.attachShadow({ mode: 'open' }).append(inner)

    const index = await refFromState(execute, /#(\d+)[^\n]*"影子按钮"/)
    const res = await execute(args({ action: 'click', index }))
    const state = JSON.parse(res.content[0].text)
    expect(state.actionElement).toBeTruthy()
    expectUniqueHit(state.actionElement.mainSelector, host)
    expect(state.actionElement.secondSelector).toBe('')
  })
})