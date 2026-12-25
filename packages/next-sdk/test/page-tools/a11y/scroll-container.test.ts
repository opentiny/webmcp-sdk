import { beforeEach, describe, expect, it } from 'vitest'
import { buildA11yTree } from '../../../page-tools/a11y/build'
import type { ActionContext } from '../../../page-tools/context'
import { handleScroll } from '../../../page-tools/handlers/scroll'

// jsdom 没有布局：用实例属性模拟内容超出可视高度的容器
function makeScrollable(el: HTMLElement, { scrollHeight = 1000, clientHeight = 200, scrollTop = 200 } = {}) {
  el.style.overflowY = 'auto'
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
  Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: scrollTop })
  return el
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('browserState 快照标出可滚动区域', () => {
  it('没有名称的滚动面板也分配编号，并标出上方、下方剩余的屏数', () => {
    const panel = makeScrollable(document.createElement('div'))
    panel.innerHTML = '<p>C-0101 · 客户 1</p><p>C-0102 · 客户 2</p>'
    document.body.append(panel)

    const { yaml, refMap } = buildA11yTree(document.body)

    const line = yaml.split('\n').find((l) => l.includes('scrollable='))
    expect(line).toMatch(/#\d+ \[scrollable=\\?"上方 1\.0 屏，下方 3\.0 屏\\?"\]/)
    expect([...refMap.values()]).toContain(panel)
  })

  it('内容没有超出、或 overflow 不允许滚动的元素不标 scrollable', () => {
    const fits = makeScrollable(document.createElement('div'), { scrollHeight: 200, clientHeight: 200, scrollTop: 0 })
    fits.textContent = '内容未超出'
    const clipped = makeScrollable(document.createElement('div'))
    clipped.style.overflowY = 'hidden'
    clipped.textContent = '只裁剪不滚动'
    document.body.append(fits, clipped)

    expect(buildA11yTree(document.body).yaml).not.toContain('scrollable=')
  })
  it('scroll 传快照里面板的编号，滚动的是这个面板', async () => {
    const panel = makeScrollable(document.createElement('div'), { scrollTop: 0 })
    panel.innerHTML = '<p>C-0101 · 客户 1</p>'
    panel.scrollBy = function (this: HTMLElement, opts?: ScrollToOptions | number) {
      this.scrollTop += typeof opts === 'object' ? (opts.top ?? 0) : 0
      this.dispatchEvent(new Event('scrollend'))
    } as Element['scrollBy']
    document.body.append(panel)
    const { yaml, refMap } = buildA11yTree(document.body)
    const index = Number(/#(\d+) \[scrollable=/.exec(yaml)![1])
    const ctx = {
      signal: new AbortController().signal,
      resolveRefOrError: async (_action: string, i: number) => ({ ok: true, el: refMap.get(i) }),
      buildBrowserStateResponse: async () => ({ content: [{ type: 'text' as const, text: '{}' }] })
    } as unknown as ActionContext

    await handleScroll({ index, down: true, numPages: 1 }, ctx)

    expect(panel.scrollTop).toBe(200)
  })

  // 快照中编号指向 el 的那一行
  const lineOf = (yaml: string, refMap: Map<number, HTMLElement>, el: HTMLElement) => {
    const ref = [...refMap.entries()].find(([, v]) => v === el)?.[0]
    return ref === undefined ? undefined : yaml.split('\n').find((l) => new RegExp(`#${ref}\\b`).test(l))
  }

  it.each([
    [
      '滚动面板里嵌套另一个滚动面板',
      () => {
        const outer = makeScrollable(document.createElement('div'), { scrollTop: 200 })
        const inner = makeScrollable(document.createElement('div'), { scrollTop: 0 })
        inner.innerHTML = '<p>C-0101 · 客户 1</p>'
        outer.append(inner)
        document.body.append(outer)
        return [
          [outer, '上方 1.0 屏'],
          [inner, '上方 0.0 屏']
        ] as const
      }
    ],
    [
      '滚动面板里只有一个可点击行',
      () => {
        const panel = makeScrollable(document.createElement('div'))
        panel.innerHTML = '<div><div style="cursor:pointer">C-0101 · 客户 1</div></div>'
        document.body.append(panel)
        return [[panel, '上方 1.0 屏']] as const
      }
    ],
    [
      '带 tooltip 的外层只包着一个滚动面板',
      () => {
        const wrapper = document.createElement('div')
        wrapper.title = '客户列表'
        const panel = makeScrollable(document.createElement('div'))
        panel.innerHTML = '<p>C-0101 · 客户 1</p>'
        wrapper.append(panel)
        document.body.append(wrapper)
        return [[panel, '上方 1.0 屏']] as const
      }
    ]
  ])('复现：%s；步骤 获取快照；期望每个滚动面板的编号指向它自己，且该行带它自己的 scrollable', (_name, setup) => {
    const panels = setup()

    const { yaml, refMap } = buildA11yTree(document.body)

    for (const [panel, pages] of panels) {
      expect(lineOf(yaml, refMap, panel)).toMatch(new RegExp(`scrollable=\\\\?"${pages}`))
    }
  })

  // RTL 容器的 scrollLeft 取值范围是 [-800, 0]，0 为最右端（初始位置）
  it.each([
    ['向左滚动了 200px（scrollLeft 为 -200）', -200, '左侧 3.0 屏，右侧 1.0 屏'],
    ['停在初始位置最右端（scrollLeft 为 0）', 0, '左侧 4.0 屏，右侧 0.0 屏']
  ])('复现：RTL 容器%s；步骤 获取快照；期望左侧、右侧屏数按物理方向计算', (_name, scrollLeft, pages) => {
    const strip = document.createElement('div')
    strip.dir = 'rtl'
    strip.style.overflowX = 'auto'
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 1000 })
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 200 })
    Object.defineProperty(strip, 'scrollLeft', { configurable: true, value: scrollLeft })
    strip.textContent = '标签栏'
    document.body.append(strip)

    expect(buildA11yTree(document.body).yaml).toContain(`scrollable=\\"${pages}\\"`)
  })
})
