import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ActionContext } from '../../page-tools/context'
import { handleClick } from '../../page-tools/handlers/click'

// jsdom 没有 scrollIntoView；clickElement 会滚动元素和它所在的 iframe
beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  document.body.innerHTML = ''
})

const contextFor = (el: HTMLElement) =>
  ({
    signal: new AbortController().signal,
    resolveRefOrError: async () => ({ ok: true, el }),
    buildBrowserStateResponse: async () => ({ content: [{ type: 'text' as const, text: 'state' }] }),
    actionError: async (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true })
  }) as unknown as ActionContext

describe('handleClick - 同源 iframe 内的元素', () => {
  it('复现：iframe 内的命中元素属于另一个 realm，点击只派发给编号元素本身；步骤 click 卡片；期望挂在卡片内文字上的点击处理器触发', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const frameWin = frame.contentWindow as unknown as typeof window
    const frameDoc = frame.contentDocument!
    // iframe 是另一个 realm，beforeEach 补的 scrollIntoView 不在它的原型链上
    frameWin.Element.prototype.scrollIntoView = () => {}
    frameDoc.body.innerHTML = '<div role="button" tabindex="0"><span>打开发票</span></div>'
    const card = frameDoc.querySelector('div') as HTMLElement
    const label = frameDoc.querySelector('span') as HTMLElement
    frameDoc.elementFromPoint = () => label
    let opened = 0
    label.addEventListener('click', () => opened++)

    await handleClick({ index: 0 }, contextFor(card))

    expect(opened).toBe(1)
  })

  it('iframe 内命中的是按钮里的 SVG 图标时，按钮的点击处理器触发', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const frameWin = frame.contentWindow as unknown as typeof window
    const frameDoc = frame.contentDocument!
    frameWin.Element.prototype.scrollIntoView = () => {}
    frameDoc.body.innerHTML = '<button aria-label="关闭"><svg><path d="M0 0L8 8"></path></svg></button>'
    const button = frameDoc.querySelector('button') as HTMLElement
    const icon = frameDoc.querySelector('path') as Element
    frameDoc.elementFromPoint = () => icon
    let closed = 0
    button.addEventListener('click', () => closed++)

    const res = await handleClick({ index: 0 }, contextFor(button))

    expect(res.isError).toBeFalsy()
    expect(closed).toBe(1)
  })
})
