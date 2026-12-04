import { shimUIEventView } from './ui-event-view-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fastClickElement, fastFillElement, fastSelectOptionElement } from '../../page-tools/utils/fast-actions'
import { performClick } from '../../page-tools/handlers/click'
import { setPageAgentToolConfig } from '../../page-tools/tool-config'

beforeEach(shimUIEventView)
afterEach(() => {
  vi.unstubAllGlobals()
})
afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  delete window.__webmcpcli_toolConfig
})
describe('fast DOM 原语', () => {
  it('点击内部 span 的进入路径、父控件焦点与原生 click 冒泡', () => {
    document.body.innerHTML = '<button><span>保存</span></button>'
    const button = document.querySelector('button')!,
      span = document.querySelector('span')!
    document.elementsFromPoint = () => [span, button]
    const events: string[] = []
    for (const type of ['pointerenter', 'mouseenter', 'click'])
      button.addEventListener(type, (e) => {
        events.push(type)
        if (type === 'click') expect(e.target).toBe(span)
      })
    fastClickElement(button)
    expect(events).toEqual(['pointerenter', 'mouseenter', 'click'])
    expect(document.activeElement).toBe(button)
  })
  it('Shadow DOM 点击与 aria-disabled / disconnected 拒绝', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<button>内部</button>'
    const button = root.querySelector('button')!
    document.elementsFromPoint = () => [host]
    root.elementsFromPoint = () => [button]
    const click = vi.fn()
    button.addEventListener('click', click)
    fastClickElement(host)
    expect(click).toHaveBeenCalledOnce()
    host.setAttribute('aria-disabled', 'true')
    expect(() => fastClickElement(button)).toThrow('禁用')
    host.remove()
    expect(() => fastClickElement(button)).toThrow('移除')
  })
  it.each(['input', 'textarea', 'select', 'contenteditable', 'readonly'])(
    '%s 写入、input/change/blur 顺序且无动画定时器',
    (kind) => {
      const el = document.createElement(kind === 'contenteditable' ? 'div' : kind === 'readonly' ? 'input' : kind)
      if (kind === 'contenteditable') {
        el.setAttribute('contenteditable', 'true')
        el.tabIndex = 0
      }
      if (kind === 'readonly') (el as HTMLInputElement).readOnly = true
      if (kind === 'select') el.innerHTML = '<option value="v">名称</option>'
      document.body.append(el)
      const events: string[] = []
      for (const type of ['input', 'change', 'blur']) el.addEventListener(type, () => events.push(type))
      const timer = vi.spyOn(globalThis, 'setTimeout')
      if (kind === 'select') fastSelectOptionElement(el as HTMLSelectElement, (el as HTMLSelectElement).options[0])
      else fastFillElement(el, '新值')
      expect(events).toEqual(['input', 'change', 'blur'])
      expect(timer.mock.calls.every((call) => (call[1] ?? 0) === 0)).toBe(true)
    }
  )
  it('simulated 回退保留原有延时与原生点击', async () => {
    document.body.innerHTML = '<button>按钮</button>'
    Element.prototype.scrollIntoView = () => {}
    const button = document.querySelector('button')!
    document.elementFromPoint = () => button
    const click = vi.fn()
    button.addEventListener('click', click)
    setPageAgentToolConfig({ executionMode: 'simulated' })
    const start = Date.now()
    await performClick(button)
    expect(click).toHaveBeenCalledOnce()
    expect(Date.now() - start).toBeGreaterThanOrEqual(200)
  })
})

it('复现：shadow 内部 span 的 enter 不应在 host 重复触发，显式组合祖先路径各一次', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = '<button><span>保存</span></button>'
  const button = root.querySelector('button')!,
    span = root.querySelector('span')!
  document.elementsFromPoint = () => [host]
  root.elementsFromPoint = () => [span, button]
  const pointer = vi.fn(),
    mouse = vi.fn()
  host.addEventListener('pointerenter', pointer)
  host.addEventListener('mouseenter', mouse)
  fastClickElement(button)
  expect(pointer).toHaveBeenCalledOnce()
  expect(mouse).toHaveBeenCalledOnce()
  expect(pointer.mock.calls[0][0].composed).toBe(false)
})
