import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ActionContext } from '../../page-tools/context'
import { handleScroll } from '../../page-tools/handlers/scroll'

// jsdom 没有布局：用实例属性模拟「内容高于可视高度、overflow:auto」的容器，scrollBy 桩按位移改 scrollTop
function makeScrollable(el: HTMLElement, { scrollHeight = 2000, clientHeight = 200 } = {}) {
  el.style.overflowY = 'auto'
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
  Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: 0 })
  return el
}

beforeEach(() => {
  Element.prototype.scrollBy = function (this: Element, opts?: ScrollToOptions | number) {
    const top = typeof opts === 'object' ? (opts.top ?? 0) : 0
    const max = this.scrollHeight - this.clientHeight
    this.scrollTop = Math.max(0, Math.min(max, this.scrollTop + top))
    // handleScroll 在 scrollBy 之后才订阅 scrollend，事件放到微任务里派发，避免每个用例等满超时
    queueMicrotask(() => this.dispatchEvent(new Event('scrollend')))
  } as Element['scrollBy']
  // 文档本身不可滚动（jsdom 下 scrollHeight 为 0），window.scrollBy 不产生位移；文档滚动的 scrollend 派发到 document
  window.scrollBy = (() => queueMicrotask(() => document.dispatchEvent(new Event('scrollend')))) as typeof window.scrollBy
})

afterEach(() => {
  document.body.innerHTML = ''
  // 用例直接在 document 上桩命中测试，还原为 jsdom 原状（未实现）
  Reflect.deleteProperty(document, 'elementsFromPoint')
})

const contextFor = (refs: HTMLElement[]) =>
  ({
    signal: new AbortController().signal,
    resolveRefOrError: async (_action: string, index: number) => ({ ok: true, el: refs[index] }),
    buildBrowserStateResponse: async () => ({ content: [{ type: 'text' as const, text: '{"content":"state"}' }] }),
    errContent: async (msg: string) => ({ content: [{ type: 'text' as const, text: msg }] })
  }) as unknown as ActionContext

describe('handleScroll - 内容在内部滚动容器里', () => {
  it('复现：编号指向容器里的一行；步骤 scroll(index=行)；期望滚动它最近的可滚动祖先并注明容器', async () => {
    const box = makeScrollable(document.createElement('div'))
    box.setAttribute('aria-label', '工单')
    const row = document.createElement('p')
    row.textContent = '工单 #4031'
    box.append(row)
    document.body.append(box)

    const res = await handleScroll({ index: 0, down: true, pixels: 300 }, contextFor([row]))

    expect(box.scrollTop).toBe(300)
    expect(res.content[0].text).toContain('垂直滚动 300px')
    expect(res.content[0].text).toContain('滚动的是所在容器 <div>')
  })

  it('编号指向 shadow root 里的一行时，跨过 shadow host 滚动外层容器', async () => {
    const scroller = makeScrollable(document.createElement('div'))
    scroller.id = 'outer'
    const host = document.createElement('my-list')
    scroller.append(host)
    document.body.append(scroller)
    const row = document.createElement('p')
    host.attachShadow({ mode: 'open' }).append(row)
    expect(row.parentElement).toBeNull()

    const res = await handleScroll({ index: 0, down: true, pixels: 300 }, contextFor([row]))

    expect(scroller.scrollTop).toBe(300)
    expect(res.content[0].text).toContain('滚动的是所在容器 <div#outer>')
  })

  it('编号指向分配到 slot 的一行时，滚动 shadow root 里包着该 slot 的容器', async () => {
    const host = document.createElement('my-panel')
    document.body.append(host)
    const inner = makeScrollable(document.createElement('div'))
    inner.id = 'inner'
    inner.append(document.createElement('slot'))
    host.attachShadow({ mode: 'open' }).append(inner)
    const row = document.createElement('p')
    host.append(row)

    const res = await handleScroll({ index: 0, down: true, pixels: 300 }, contextFor([row]))

    expect(inner.scrollTop).toBe(300)
    expect(res.content[0].text).toContain('滚动的是所在容器 <div#inner>')
  })

  it('编号指向 overflow:hidden 但内容超出的容器、页面和祖先都不能滚动时，滚动该容器本身', async () => {
    const carousel = makeScrollable(document.createElement('div'))
    carousel.style.overflowY = 'hidden'
    document.body.append(carousel)

    const res = await handleScroll({ index: 0, down: true, pixels: 300 }, contextFor([carousel]))

    expect(carousel.scrollTop).toBe(300)
    expect(res.content[0].text).toContain('垂直滚动 300px')
  })

  it('编号指向的行自身 overflow:hidden 且内容被截断时，滚动外层可滚动面板而不是行内文本', async () => {
    const panel = makeScrollable(document.createElement('div'))
    const row = makeScrollable(document.createElement('p'), { scrollHeight: 540, clientHeight: 45 })
    row.style.overflowY = 'hidden'
    panel.append(row)
    document.body.append(panel)

    await handleScroll({ index: 0, down: true, pixels: 300 }, contextFor([row]))

    expect(panel.scrollTop).toBe(300)
    expect(row.scrollTop).toBe(0)
  })

  it('复现：body 不能滚动、内容在面板里；步骤 scroll 不带编号；期望滚动视口中央所在的可滚动容器', async () => {
    const box = makeScrollable(document.createElement('div'))
    box.id = 'feed'
    const row = document.createElement('p')
    box.append(row)
    document.body.append(box)
    document.elementsFromPoint = () => [row]

    const res = await handleScroll({ down: true, pixels: 300 }, contextFor([]))

    expect(box.scrollTop).toBe(300)
    expect(res.content[0].text).toContain('垂直滚动 300px')
    expect(res.content[0].text).toContain('页面本身不能滚动')
    expect(res.content[0].text).toContain('#feed')
  })

  it.each([
    ['操作遮罩', 'page-agent-runtime_simulator-mask'],
    ['高亮层', 'webmcpcli-highlight-container']
  ])('视口中央最上层是 SDK %s时，滚动遮罩下面那一行所在的容器，不按面积另选容器', async (_name, overlayId) => {
    const feed = makeScrollable(document.createElement('div'), { scrollHeight: 2000, clientHeight: 200 })
    feed.id = 'feed'
    const row = document.createElement('p')
    feed.append(row)
    const sidebar = makeScrollable(document.createElement('div'), { scrollHeight: 5000, clientHeight: 600 })
    sidebar.id = 'sidebar'
    const overlay = document.createElement('div')
    overlay.id = overlayId
    const overlayChild = document.createElement('span')
    overlay.append(overlayChild)
    document.body.append(feed, sidebar, overlay)
    document.elementsFromPoint = () => [overlayChild, overlay, row, feed]

    const res = await handleScroll({ down: true, pixels: 300 }, contextFor([]))

    expect(feed.scrollTop).toBe(300)
    expect(sidebar.scrollTop).toBe(0)
    expect(res.content[0].text).toContain('#feed')
  })

  it('视口中央命中 shadow host 时，进入 shadow root 取中央元素所在的容器，不按面积另选容器', async () => {
    const host = document.createElement('my-feed')
    const sidebar = makeScrollable(document.createElement('div'), { scrollHeight: 5000, clientHeight: 600 })
    sidebar.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
    const mask = document.createElement('div')
    mask.id = 'page-agent-runtime_simulator-mask'
    document.body.append(host, sidebar, mask)
    const inner = makeScrollable(document.createElement('div'))
    inner.id = 'inner'
    const row = document.createElement('p')
    inner.append(row)
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.append(inner)
    // 文档级命中测试对 shadow root 内的节点只返回 host；shadow root 的命中测试也包含 light DOM 的遮罩
    document.elementsFromPoint = () => [mask, host]
    shadow.elementsFromPoint = () => [mask, row, inner, host]

    const res = await handleScroll({ down: true, pixels: 300 }, contextFor([]))

    expect(inner.scrollTop).toBe(300)
    expect(sidebar.scrollTop).toBe(0)
    expect(res.content[0].text).toContain('滚动的是容器 <div#inner>')
  })

  it('视口中央不在任何滚动容器内时，滚动视口里可见面积最大的可滚动容器', async () => {
    const small = makeScrollable(document.createElement('div'), { scrollHeight: 500, clientHeight: 100 })
    const large = makeScrollable(document.createElement('div'))
    small.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100)
    large.getBoundingClientRect = () => new DOMRect(0, 120, 800, 200)
    const blank = document.createElement('p')
    document.body.append(small, large, blank)
    document.elementsFromPoint = () => [blank]

    const res = await handleScroll({ down: true, pixels: 300 }, contextFor([]))

    expect(large.scrollTop).toBe(300)
    expect(small.scrollTop).toBe(0)
    expect(res.content[0].text).toContain('垂直滚动 300px')
  })

  it('视口中央的容器已在底部时，结果只说明滚动目标是该容器，不声称已滚动', async () => {
    const box = makeScrollable(document.createElement('div'), { scrollHeight: 2000, clientHeight: 200 })
    box.id = 'feed'
    box.scrollTop = 1800
    const row = document.createElement('p')
    box.append(row)
    document.body.append(box)
    document.elementsFromPoint = () => [row]

    const res = await handleScroll({ down: true, pixels: 300 }, contextFor([]))

    expect(res.content[0].text).toContain('已到达底部')
    expect(res.content[0].text).toContain('页面本身不能滚动，滚动的是容器 <div#feed>')
    expect(res.content[0].text).not.toContain('已滚动')
  })

  it('按面积回落时也查找 shadow root 里的可滚动容器', async () => {
    const host = document.createElement('my-feed')
    const blank = document.createElement('p')
    document.body.append(host, blank)
    const inner = makeScrollable(document.createElement('div'))
    inner.getBoundingClientRect = () => new DOMRect(0, 0, 800, 200)
    host.attachShadow({ mode: 'open' }).append(inner)
    document.elementsFromPoint = () => [blank]

    await handleScroll({ down: true, pixels: 300 }, contextFor([]))

    expect(inner.scrollTop).toBe(300)
  })

  it('按面积回落时跳过 visibility:hidden 的容器', async () => {
    const hidden = makeScrollable(document.createElement('div'))
    hidden.style.visibility = 'hidden'
    hidden.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
    const visible = makeScrollable(document.createElement('div'))
    visible.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100)
    const blank = document.createElement('p')
    document.body.append(hidden, visible, blank)
    document.elementsFromPoint = () => [blank]

    await handleScroll({ down: true, pixels: 300 }, contextFor([]))

    expect(visible.scrollTop).toBe(300)
    expect(hidden.scrollTop).toBe(0)
  })

  it('按面积回落时按祖先裁剪后的可见面积排序，跳过被 overflow:hidden 祖先完全裁掉的容器', async () => {
    // 折叠成 0×0 的宿主裁掉了 shadow root 里的大容器，但大容器自身的 getBoundingClientRect 仍是 800×600
    const collapsed = document.createElement('my-drawer')
    collapsed.style.display = 'block'
    // jsdom 的计算样式不把 overflow 简写展开到 overflowX / overflowY，分别设置
    collapsed.style.overflowX = 'hidden'
    collapsed.style.overflowY = 'hidden'
    collapsed.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
    const clipped = makeScrollable(document.createElement('div'))
    clipped.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
    collapsed.attachShadow({ mode: 'open' }).append(clipped)
    const visible = makeScrollable(document.createElement('div'))
    visible.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100)
    const blank = document.createElement('p')
    document.body.append(collapsed, visible, blank)
    document.elementsFromPoint = () => [blank]

    await handleScroll({ down: true, pixels: 300 }, contextFor([]))

    expect(visible.scrollTop).toBe(300)
    expect(clipped.scrollTop).toBe(0)
  })

  it.each(['contents', 'inline'])(
    '按面积回落时不按 display:%s 祖先的矩形裁剪，overflow 对它不生效',
    async (display) => {
      const wrapper = document.createElement('div')
      wrapper.style.display = display
      wrapper.style.overflowX = 'hidden'
      wrapper.style.overflowY = 'hidden'
      wrapper.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
      const panel = makeScrollable(document.createElement('div'))
      panel.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100)
      wrapper.append(panel)
      const blank = document.createElement('p')
      document.body.append(wrapper, blank)
      document.elementsFromPoint = () => [blank]

      await handleScroll({ down: true, pixels: 300 }, contextFor([]))

      expect(panel.scrollTop).toBe(300)
    }
  )

  it('numPages 按实际滚动容器的可视高度换算', async () => {
    const box = makeScrollable(document.createElement('div'), { scrollHeight: 2000, clientHeight: 200 })
    const row = document.createElement('p')
    box.append(row)
    document.body.append(box)

    await handleScroll({ index: 0, down: true, numPages: 1 }, contextFor([row]))

    expect(box.scrollTop).toBe(200)
  })

  it('页面上没有任何可滚动区域时，如实返回已到达底部', async () => {
    const p = document.createElement('p')
    document.body.append(p)
    document.elementsFromPoint = () => [p]

    const res = await handleScroll({ down: true, pixels: 300 }, contextFor([]))

    expect(res.content[0].text).toContain('已到达底部')
  })

  it('复现：RTL 容器从 scrollLeft -200 向右滚到最右端；步骤 scroll(right)；期望结果注明已到达右边界', async () => {
    const strip = document.createElement('div')
    strip.dir = 'rtl'
    strip.style.overflowX = 'auto'
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 1000 })
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 200 })
    Object.defineProperty(strip, 'scrollLeft', { configurable: true, writable: true, value: -200 })
    // RTL 下 scrollLeft 的取值范围是 [-800, 0]，0 为最右端
    strip.scrollBy = function (this: HTMLElement, opts?: ScrollToOptions | number) {
      const left = typeof opts === 'object' ? (opts.left ?? 0) : 0
      this.scrollLeft = Math.max(-800, Math.min(0, this.scrollLeft + left))
      queueMicrotask(() => this.dispatchEvent(new Event('scrollend')))
    } as Element['scrollBy']
    document.body.append(strip)

    const res = await handleScroll({ index: 0, right: true, pixels: 300 }, contextFor([strip]))

    expect(strip.scrollLeft).toBe(0)
    expect(res.content[0].text).toContain('水平滚动 200px，已到达右边界')
  })

  it('复现：LTR 页面里 flex-direction: row-reverse 的横向条带停在最右端；步骤 scroll(right=false, pixels=300)；期望不报已到达左边界', async () => {
    const strip = document.createElement('div')
    strip.style.overflowX = 'auto'
    strip.style.display = 'flex'
    strip.style.flexDirection = 'row-reverse'
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 1000 })
    Object.defineProperty(strip, 'clientWidth', { configurable: true, value: 200 })
    Object.defineProperty(strip, 'scrollLeft', { configurable: true, writable: true, value: 0 })
    // Chromium 159 / Firefox 148 实测：主轴从右往左时 scrollLeft 的取值范围是 [-800, 0]，0 为最右端
    strip.scrollBy = function (this: HTMLElement, opts?: ScrollToOptions | number) {
      const left = typeof opts === 'object' ? (opts.left ?? 0) : 0
      this.scrollLeft = Math.max(-800, Math.min(0, this.scrollLeft + left))
      queueMicrotask(() => this.dispatchEvent(new Event('scrollend')))
    } as Element['scrollBy']
    document.body.append(strip)

    const res = await handleScroll({ index: 0, right: false, pixels: 300 }, contextFor([strip]))

    expect(res.content[0].text).toContain('水平滚动 -300px')
    expect(res.content[0].text).not.toContain('已到达左边界')
  })
})

describe('handleScroll - 自行处理滚轮的区域', () => {
  it('页面与容器都不能原生滚动时，在视口中央的元素上派发滚轮事件，页面自绘的滚动区随之移动', async () => {
    const timeline = document.createElement('div')
    timeline.id = 'timeline'
    timeline.style.overflowY = 'hidden'
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 468 })
    const row = document.createElement('p')
    row.textContent = '请求 R-0001'
    timeline.append(row)
    let offset = 0
    timeline.addEventListener('wheel', (e) => {
      e.preventDefault()
      offset += e.deltaY
      row.textContent = `请求 R-${String(Math.floor(offset / 36) + 1).padStart(4, '0')}`
    })
    document.body.append(timeline)
    document.elementsFromPoint = () => [row]

    const res = await handleScroll({ down: true }, contextFor([]))

    expect(row.textContent).toBe('请求 R-0014')
    expect(res.content[0].text).toContain('已向 <div#timeline> 内的 <p> 派发滚轮事件（deltaY=468）')
  })

  it('派发滚轮事件后页面没有任何变化时如实说明', async () => {
    const plain = document.createElement('p')
    document.body.append(plain)
    document.elementsFromPoint = () => [plain]

    const res = await handleScroll({ down: true }, contextFor([]))

    expect(res.content[0].text).toContain('已到达底部')
    expect(res.content[0].text).toContain('派发滚轮事件后页面也没有变化')
  })

  it('视口中央最上层是 SDK 操作遮罩时，滚轮事件派发给遮罩下面的页面元素', async () => {
    const timeline = document.createElement('div')
    timeline.id = 'timeline'
    timeline.style.overflowY = 'hidden'
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 360 })
    let moved = 0
    timeline.addEventListener('wheel', (e) => {
      e.preventDefault()
      moved += e.deltaY
    })
    const mask = document.createElement('div')
    mask.id = 'page-agent-runtime_simulator-mask'
    const cursor = document.createElement('span')
    mask.append(cursor)
    // 遮罩自己的光标动画在派发期间也会改动 DOM，不能算作页面响应
    mask.addEventListener('wheel', () => cursor.setAttribute('data-frame', '1'))
    document.body.append(timeline, mask)
    document.elementsFromPoint = () => [cursor, mask, timeline]

    const res = await handleScroll({ down: true }, contextFor([]))

    expect(moved).toBe(360)
    expect(res.content[0].text).toContain('已向 <div#timeline> 派发滚轮事件')
  })

  it('带编号时在该元素上派发滚轮事件，距离按它最近的裁剪祖先换算', async () => {
    const map = document.createElement('div')
    map.id = 'map'
    map.style.overflowY = 'hidden'
    Object.defineProperty(map, 'clientHeight', { configurable: true, value: 300 })
    const tile = document.createElement('span')
    map.append(tile)
    const deltas: number[] = []
    map.addEventListener('wheel', (e) => {
      e.preventDefault()
      deltas.push(e.deltaY)
    })
    document.body.append(map)

    const res = await handleScroll({ index: 0, down: false, numPages: 2 }, contextFor([tile]))

    expect(deltas).toEqual([-600])
    expect(res.content[0].text).toContain('已向 <div#map> 内的 <span> 派发滚轮事件（deltaY=-600）')
  })
  it('派发期间只有 SDK 遮罩自己的 DOM 有变化时，不算页面响应', async () => {
    const plain = document.createElement('p')
    const mask = document.createElement('div')
    mask.id = 'page-agent-runtime_simulator-mask'
    const cursor = document.createElement('span')
    mask.append(cursor)
    document.body.append(plain, mask)
    // 模拟遮罩的光标动画：派发滚轮事件的同时改动遮罩内的节点
    document.addEventListener('wheel', () => cursor.setAttribute('data-frame', '1'), { once: true })
    document.elementsFromPoint = () => [cursor, mask, plain]

    const res = await handleScroll({ down: true }, contextFor([]))

    expect(res.content[0].text).not.toContain('页面内容有变化')
    expect(res.content[0].text).toContain('派发滚轮事件后页面也没有变化')
  })

  it('复现：自绘列表已滚到末尾，滚轮处理仍调用 preventDefault 但不再更新内容；步骤 scroll(down)；期望提示可能已到达底部而不是报成功', async () => {
    const timeline = document.createElement('div')
    timeline.id = 'timeline'
    timeline.style.overflowY = 'hidden'
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 400 })
    timeline.addEventListener('wheel', (e) => e.preventDefault())
    document.body.append(timeline)
    document.elementsFromPoint = () => [timeline]

    const res = await handleScroll({ down: true }, contextFor([]))

    expect(res.content[0].text).toContain(
      '[滚动结果] 页面和容器都不能原生滚动，已向 <div#timeline> 派发滚轮事件（deltaY=400），页面拦截了滚轮事件，但内容没有变化，该区域可能已到达底部'
    )
    expect(res.content[0].text).not.toContain('页面内容有变化')
  })

  it('复现：等待期间另一个调用刷新、移除并重建高亮层；步骤 scroll(down)；期望不算页面响应', async () => {
    const plain = document.createElement('p')
    const highlight = document.createElement('div')
    highlight.id = 'webmcpcli-highlight-container'
    highlight.append(document.createElement('div'))
    document.body.append(plain, highlight)
    document.addEventListener(
      'wheel',
      () => {
        // highlight() 清空已有高亮层；resetSession() 移除高亮层；下一次 highlight() 在 body 下重建
        highlight.innerHTML = ''
        highlight.remove()
        const rebuilt = document.createElement('div')
        rebuilt.id = 'webmcpcli-highlight-container'
        document.body.append(rebuilt)
      },
      { once: true }
    )
    document.elementsFromPoint = () => [plain]

    const res = await handleScroll({ down: true }, contextFor([]))

    expect(res.content[0].text).toContain('派发滚轮事件后页面也没有变化')
  })

  it('复现：虚拟列表的行是 web component；步骤 scroll(index=列表) 且滚轮处理只更新各行 shadow DOM、不调用 preventDefault；期望报页面内容有变化', async () => {
    const list = document.createElement('div')
    list.id = 'virtual-list'
    list.style.overflowY = 'hidden'
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 400 })
    // 行元素复用不变，滚动时只改写每行 shadow root 里的文本
    const labels = [1, 2, 3].map((n) => {
      const row = document.createElement('log-row')
      const label = document.createElement('span')
      label.textContent = `第 ${n} 条`
      row.attachShadow({ mode: 'open' }).append(label)
      list.append(row)
      return label
    })
    list.addEventListener('wheel', (e) => labels.forEach((label, i) => (label.textContent = `第 ${i + 1 + e.deltaY / 40} 条`)))
    document.body.append(list)

    const res = await handleScroll({ index: 0, down: true }, contextFor([list]))

    expect(labels[0].textContent).toBe('第 11 条')
    expect(res.content[0].text).toContain('页面内容有变化')
  })
})

describe('handleScroll - percent 跳到指定位置', () => {
  // 仿浏览器：位置同步更新，只有位置变化时才派发 scrollend；记录每次调用的 behavior
  function stubScrollTo(el: HTMLElement) {
    const behaviors: (ScrollBehavior | undefined)[] = []
    el.scrollTo = function (this: HTMLElement, opts?: ScrollToOptions | number) {
      const options = typeof opts === 'object' ? opts : {}
      behaviors.push(options.behavior)
      const prev = this.scrollTop
      this.scrollTop = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, options.top ?? 0))
      if (this.scrollTop !== prev) queueMicrotask(() => this.dispatchEvent(new Event('scrollend')))
    } as Element['scrollTo']
    return behaviors
  }

  it('percent 直接跳到容器的指定位置，不需要方向参数，结果报告当前位置的百分比', async () => {
    const box = makeScrollable(document.createElement('div'))
    const behaviors = stubScrollTo(box)
    const row = document.createElement('p')
    box.append(row)
    document.body.append(box)

    const res = await handleScroll({ index: 0, percent: 74 }, contextFor([row]))

    // (scrollHeight 2000 - clientHeight 200) × 74% = 1332
    expect(box.scrollTop).toBe(1332)
    // 不传 behavior 时按 auto 处理，会沿用容器 CSS 的 scroll-behavior: smooth
    expect(behaviors).toEqual(['instant'])
    expect(res.content[0].text).toContain('垂直滚动 1332px')
    expect(res.content[0].text).toContain('位置 74%')
  })

  it('复现：容器已在 50% 处；步骤 scroll(percent=50)；期望说明已在目标位置，不报已到达底部，也不等 scrollend 超时', async () => {
    const box = makeScrollable(document.createElement('div'))
    box.scrollTop = 900
    stubScrollTo(box)
    const row = document.createElement('p')
    box.append(row)
    document.body.append(box)

    const start = Date.now()
    const res = await handleScroll({ index: 0, percent: 50 }, contextFor([row]))

    expect(res.content[0].text).toContain('已在目标位置')
    expect(res.content[0].text).not.toContain('已到达')
    expect(res.content[0].text).toContain('位置 50%')
    // 位置没有变化时浏览器不派发 scrollend，waitForScrollEnd 的兜底超时为 2000ms
    expect(Date.now() - start).toBeLessThan(1000)
  })

  it('没有可以原生滚动的页面或容器时，不报已到达底部，说明无法按百分比定位', async () => {
    const plain = document.createElement('div')
    plain.style.overflowY = 'hidden'
    document.body.append(plain)
    document.elementsFromPoint = () => [plain]

    const res = await handleScroll({ percent: 75 }, contextFor([]))

    expect(res.content[0].text).not.toContain('已到达底部')
    expect(res.content[0].text).not.toContain('派发滚轮事件')
    expect(res.content[0].text).toContain('没有可按百分比定位的滚动区域')
  })

  // 仿浏览器的向上溢出容器（默认 column-reverse）：scrollTop 从 0（视觉底部）向负值增长，范围 [-(scrollHeight - clientHeight), 0]
  function makeReverseScrollable(css: Partial<CSSStyleDeclaration> = { display: 'flex', flexDirection: 'column-reverse' }) {
    const box = makeScrollable(document.createElement('div'))
    Object.assign(box.style, css)
    const clamp = (top: number) => Math.max(box.clientHeight - box.scrollHeight, Math.min(0, top))
    const move = (top: number) => {
      const prev = box.scrollTop
      box.scrollTop = clamp(top)
      if (box.scrollTop !== prev) queueMicrotask(() => box.dispatchEvent(new Event('scrollend')))
    }
    box.scrollBy = ((opts: ScrollToOptions) => move(box.scrollTop + (opts.top ?? 0))) as Element['scrollBy']
    box.scrollTo = ((opts: ScrollToOptions) => move(opts.top ?? 0)) as Element['scrollTo']
    const row = document.createElement('p')
    box.append(row)
    document.body.append(box)
    return { box, row }
  }

  it('复现：聊天窗口为 column-reverse，从视觉底部向上滚 450px；步骤 scroll(down=false)；期望报位置 75%，不报已到达顶部', async () => {
    const { row } = makeReverseScrollable()

    const res = await handleScroll({ index: 0, down: false, pixels: 450 }, contextFor([row]))

    // 范围 1800px，到视觉顶部还剩 1350px：1350 / 1800 = 75%
    expect(res.content[0].text).toContain('垂直滚动 -450px')
    expect(res.content[0].text).toContain('位置 75%')
    expect(res.content[0].text).not.toContain('已到达顶部')
  })

  it('复现：聊天窗口为 column-reverse，停在视觉底部；步骤 scroll(percent=50)；期望跳到视觉中部 scrollTop=-900', async () => {
    const { box, row } = makeReverseScrollable()

    const res = await handleScroll({ index: 0, percent: 50 }, contextFor([row]))

    expect(box.scrollTop).toBe(-900)
    expect(res.content[0].text).toContain('垂直滚动 -900px')
    expect(res.content[0].text).toContain('位置 50%')
  })

  it('复现：纵向书写模式且 direction: rtl 的容器停在视觉底部；步骤 scroll(percent=50)；期望跳到视觉中部 scrollTop=-900', async () => {
    // Chromium 159 / Firefox 148 实测：纵向书写模式下行内轴竖直，rtl 让行内方向从下往上，scrollTop 取值 [-1800, 0]
    const { box, row } = makeReverseScrollable({ writingMode: 'vertical-rl', direction: 'rtl' })

    const res = await handleScroll({ index: 0, percent: 50 }, contextFor([row]))

    expect(box.scrollTop).toBe(-900)
    expect(res.content[0].text).toContain('位置 50%')
  })

  it('复现：纵向书写模式下 flex-wrap: wrap-reverse 的容器停在顶部；步骤 scroll(percent=50)；期望跳到 scrollTop=900，不误判为向上溢出', async () => {
    // 纵向书写模式下 row 的交叉轴是水平方向，wrap-reverse 只反转水平方向，纵向仍从上往下，scrollTop 取值 [0, 1800]
    const box = makeScrollable(document.createElement('div'))
    Object.assign(box.style, { writingMode: 'vertical-rl', display: 'flex', flexWrap: 'wrap-reverse' })
    stubScrollTo(box)
    const row = document.createElement('p')
    box.append(row)
    document.body.append(box)

    const res = await handleScroll({ index: 0, percent: 50 }, contextFor([row]))

    expect(box.scrollTop).toBe(900)
    expect(res.content[0].text).toContain('位置 50%')
  })

  it('复现：页面有 15px 高的横向滚动条；步骤 scroll(percent=100)；期望滚到文档真实底部', async () => {
    // Chromium 158 实测：innerHeight 776 含横向滚动条，scrollingElement.clientHeight 761 不含；文档高 5000
    const saved = (['innerHeight', 'scrollY', 'scrollTo'] as const).map(
      (key) => [key, Object.getOwnPropertyDescriptor(window, key)] as const
    )
    const root = document.documentElement
    Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 5000 })
    Object.defineProperty(root, 'clientHeight', { configurable: true, value: 761 })
    Object.defineProperty(document, 'scrollingElement', { configurable: true, value: root })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 776 })
    let scrollY = 0
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY })
    window.scrollTo = ((opts: ScrollToOptions) => {
      const prev = scrollY
      scrollY = Math.max(0, Math.min(5000 - 761, opts.top ?? 0))
      if (scrollY !== prev) queueMicrotask(() => document.dispatchEvent(new Event('scrollend')))
    }) as typeof window.scrollTo
    try {
      const res = await handleScroll({ percent: 100 }, contextFor([]))

      expect(scrollY).toBe(5000 - 761)
      expect(res.content[0].text).toContain('位置 100%')
    } finally {
      for (const [key, desc] of saved) if (desc) Object.defineProperty(window, key, desc)
      for (const key of ['scrollHeight', 'clientHeight']) Reflect.deleteProperty(root, key)
      Reflect.deleteProperty(document, 'scrollingElement')
    }
  })

  it('普通滚动的结果也附带当前位置的百分比', async () => {
    const box = makeScrollable(document.createElement('div'))
    const row = document.createElement('p')
    box.append(row)
    document.body.append(box)

    const res = await handleScroll({ index: 0, down: true, pixels: 450 }, contextFor([row]))

    // 450 / (2000 - 200) = 25%
    expect(res.content[0].text).toContain('位置 25%')
  })
})
