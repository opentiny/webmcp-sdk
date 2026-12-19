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

it('复现：fast 点击与 hover 提供主鼠标指针属性', async () => {
  const { performHover } = await import('../../page-tools/handlers/hover')
  document.body.innerHTML = '<button>保存</button>'
  const button = document.querySelector('button')!
  document.elementsFromPoint = () => [button]
  const events: PointerEvent[] = []
  button.onpointerover = (event) => events.push(event)
  fastClickElement(button)
  await performHover(button)
  expect(events).toHaveLength(2)
  for (const event of events) expect(event).toMatchObject({ pointerId: 1, pointerType: 'mouse', isPrimary: true })
})

it('复现：fast 在同源 iframe 内使用局部命中坐标、外层光标坐标和所属文档的输入框原型', () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  try {
    frame.getBoundingClientRect = () => new DOMRect(50, 80, 300, 200)
    const doc = frame.contentDocument!
    doc.body.innerHTML = '<button><span>确认</span></button><input>'
    const button = doc.querySelector('button')!
    button.getBoundingClientRect = () => new DOMRect(10, 20, 20, 20)
    const label = doc.querySelector('span')!
    doc.elementFromPoint = vi.fn(() => label)
    const clicked = vi.fn()
    label.onclick = clicked
    const pointer = vi.fn()
    window.addEventListener('PageAgent::MovePointerTo', pointer, { once: true })
    fastClickElement(button)
    expect(doc.elementFromPoint).toHaveBeenCalledWith(20, 30)
    expect(clicked).toHaveBeenCalledOnce()
    expect(pointer.mock.calls[0][0].detail).toEqual({ x: 70 + frame.clientLeft, y: 110 + frame.clientTop })
    const input = doc.querySelector('input')!
    fastFillElement(input, '新值')
    expect(input.value).toBe('新值')
  } finally {
    frame.remove()
  }
})

it('复现：fast 保留 SVG 命中目标并聚焦按钮', () => {
  document.body.innerHTML = '<button><svg><path/></svg></button>'
  const path = document.querySelector('path')!
  const button = document.querySelector('button')!
  document.elementsFromPoint = () => [path, button]
  const click = vi.fn()
  path.addEventListener('click', click)
  fastClickElement(button)
  expect(click).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(button)
})

it('复现：focus 后禁用输入框或重建选项时禁止继续写入', () => {
  document.body.innerHTML = '<input><select><option>A</option><option>B</option></select>'
  const field = document.querySelector('input')!
  field.onfocus = () => { field.disabled = true }
  expect(() => fastFillElement(field, 'value')).toThrow()
  expect(field.value).toBe('')
  const select = document.querySelector('select')!
  select.onfocus = () => { select.innerHTML = '<option>C</option>' }
  const change = vi.fn()
  select.addEventListener('change', change)
  expect(() => fastSelectOptionElement(select, select.options[1])).toThrow()
  expect(change).not.toHaveBeenCalled()
})

it('复现：hover 的 enter 留在影子根，over 仍穿透', async () => {
  const { performHover } = await import('../../page-tools/handlers/hover')
  const host = document.body.appendChild(document.createElement('div'))
  host.attachShadow({ mode: 'open' }).innerHTML = '<button>保存</button>'
  const events: string[] = []
  for (const name of ['mouseenter', 'pointerenter', 'mouseover', 'pointerover'])
    host.addEventListener(name, () => events.push(name))
  await performHover(host)
  expect(events).toEqual(['pointerover', 'mouseover'])
})
