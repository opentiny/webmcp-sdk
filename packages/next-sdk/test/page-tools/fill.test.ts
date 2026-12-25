import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ActionContext } from '../../page-tools/context'
import { handleFill } from '../../page-tools/handlers/fill'

let listeners: AbortController
beforeEach(() => {
  listeners = new AbortController()
  // jsdom 没有 scrollIntoView / elementFromPoint，page-controller 的 inputTextElement 会抛错并落入
  // handleFill 的降级分支；补上两者才能覆盖真实浏览器走的主路径。
  Element.prototype.scrollIntoView = () => {}
  document.elementFromPoint = () => document.body.lastElementChild
})

const contextFor = (el: HTMLElement) =>
  ({
    signal: new AbortController().signal,
    resolveRefOrError: async () => ({ ok: true, el }),
    buildBrowserStateResponse: async () => ({ content: [{ type: 'text' as const, text: 'state' }] }),
    actionError: async (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true })
  }) as unknown as ActionContext

afterEach(() => {
  listeners.abort()
  document.body.innerHTML = ''
})

describe('handleFill - 依赖 change / blur 的表单', () => {
  it.each(['input', 'textarea'] as const)(
    '复现：%s 只在 change 时写回模型（Knockout value 绑定）；步骤 fill；期望模型拿到新值',
    async (tag) => {
      const el = document.createElement(tag)
      el.value = '王五'
      document.body.append(el)
      const model = { value: '王五' }
      el.addEventListener('change', () => {
        model.value = el.value
      })

      await handleFill({ index: 0, text: '李四' }, contextFor(el))

      expect(model.value).toBe('李四')
    }
  )

  it('复现：输入框失焦才校验；步骤 fill；期望校验执行一次且读到新值，输入框不再持有焦点', async () => {
    const input = document.createElement('input')
    document.body.append(input)
    const validated: string[] = []
    input.addEventListener('blur', () => validated.push(input.value))

    await handleFill({ index: 0, text: '13800138000' }, contextFor(input))

    expect(validated).toEqual(['13800138000'])
    expect(document.activeElement).not.toBe(input)
  })

  // 委托在 document 上的监听器（如 React 根节点）只能收到 composed 事件，期望看到与用户输入后离开输入框相同的
  // input → change → blur；change 早于 input 时，在 input 时更新模型、在 change 时保存的页面会保存旧值。
  const fillInShadowDom = async (tag: 'input' | 'textarea') => {
    const host = document.createElement('div')
    document.body.append(host)
    const el = document.createElement(tag)
    host.attachShadow({ mode: 'open' }).append(el)
    const outside: string[] = []
    for (const type of ['input', 'change', 'blur']) {
      // blur 不冒泡，捕获阶段才能在 document 上收到
      document.addEventListener(type, () => outside.push(type), { capture: true, signal: listeners.signal })
    }

    await handleFill({ index: 0, text: '李四' }, contextFor(el))

    return outside
  }

  it.each(['input', 'textarea'] as const)(
    '复现：shadow DOM 内的 %s；步骤 fill；期望 shadow 外依次收到 input、change、blur 各一次',
    async (tag) => {
      expect(await fillInShadowDom(tag)).toEqual(['input', 'change', 'blur'])
    }
  )

  it('复现：shadow DOM 内的输入框走降级分支；步骤 fill；期望 shadow 外依次收到 input、change、blur 各一次', async () => {
    // 去掉 scrollIntoView 桩，让 inputTextElement 抛错，handleFill 改用原生 value setter 写值
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView

    expect(await fillInShadowDom('input')).toEqual(['input', 'change', 'blur'])
  })
})

describe('handleFill - 降级写值', () => {
  beforeEach(() => {
    // 去掉 scrollIntoView 桩，让 inputTextElement 抛错，handleFill 改用原生 value setter 写值
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })

  it('复现：继承 HTMLInputElement 的自定义元素在降级分支写不进值 —— 前置：customized built-in 输入框，inputTextElement 失败；步骤：fill；期望：写入新值并返回成功', async () => {
    class PlainInput extends HTMLInputElement {}
    customElements.define('fill-plain-input', PlainInput, { extends: 'input' })
    const input = document.createElement('input', { is: 'fill-plain-input' })
    document.body.append(input)

    const res = await handleFill({ index: 0, text: '杭州' }, contextFor(input))

    expect(input).toBeInstanceOf(PlainInput)
    expect(res.isError).toBeFalsy()
    expect(input.value).toBe('杭州')
  })

  it('iframe 内的输入框在降级分支同样写入新值', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const input = frame.contentDocument!.createElement('textarea')
    frame.contentDocument!.body.append(input)

    const res = await handleFill({ index: 0, text: '杭州' }, contextFor(input as unknown as HTMLElement))

    expect(res.isError).toBeFalsy()
    expect(input.value).toBe('杭州')
  })
})

describe('handleFill - 禁用的输入框', () => {
  it('复现：编号指向滚动面板，面板里只有一个 disabled 输入框；步骤 fill(面板)；期望返回错误，输入框的值不变', async () => {
    const panel = document.createElement('div')
    panel.innerHTML = '<p>备注</p><input disabled value="已锁定">'
    document.body.append(panel)

    const res = await handleFill({ index: 0, text: '改写' }, contextFor(panel))

    expect(res).toMatchObject({ isError: true, content: [{ text: '填写结果: 元素 0 内的输入控件已禁用，不能填写' }] })
    expect(panel.querySelector('input')!.value).toBe('已锁定')
  })

  // WAI-ARIA 1.2：aria-disabled 作用于元素自身及其所有可聚焦后代
  it('复现：编号指向滚动面板，输入框位于 aria-disabled="true" 的容器里；步骤 fill(面板)；期望返回错误，输入框的值不变', async () => {
    const panel = document.createElement('div')
    panel.innerHTML = '<p>备注</p><div aria-disabled="true"><input value="已锁定"></div>'
    document.body.append(panel)

    const res = await handleFill({ index: 0, text: '改写' }, contextFor(panel))

    expect(res).toMatchObject({ isError: true })
    expect(panel.querySelector('input')!.value).toBe('已锁定')
  })

  // aria-disabled 的后代按渲染树计算，shadow root 里的输入框也是外层容器的后代
  it('复现：编号指向自定义输入组件，输入框在它的 shadow root 里，组件位于 aria-disabled="true" 的容器里；步骤 fill(组件)；期望返回错误，输入框的值不变', async () => {
    const group = document.createElement('div')
    group.setAttribute('aria-disabled', 'true')
    const host = document.createElement('div')
    const input = document.createElement('input')
    input.value = '已锁定'
    host.attachShadow({ mode: 'open' }).append(input)
    group.append(host)
    document.body.append(group)

    const res = await handleFill({ index: 0, text: '改写' }, contextFor(host))

    expect(res).toMatchObject({ isError: true })
    expect(input.value).toBe('已锁定')
  })

  it.each([
    [
      'disabled 的 textarea',
      (el: HTMLTextAreaElement) => {
        el.disabled = true
      }
    ],
    ['aria-disabled 的 textarea', (el: HTMLTextAreaElement) => el.setAttribute('aria-disabled', 'true')],
    [
      'disabled fieldset 里的 textarea',
      (el: HTMLTextAreaElement) => {
        const fieldset = document.createElement('fieldset')
        fieldset.disabled = true
        document.body.append(fieldset)
        fieldset.append(el)
      }
    ]
  ])('复现：编号指向%s；步骤 fill；期望返回错误，值不变', async (_name, disable) => {
    const el = document.createElement('textarea')
    el.value = '已锁定'
    document.body.append(el)
    disable(el)

    const res = await handleFill({ index: 0, text: '改写' }, contextFor(el))

    expect(res).toMatchObject({ isError: true, content: [{ text: '填写结果: 元素 0 已禁用，不能填写' }] })
    expect(el.value).toBe('已锁定')
  })
})

describe('handleFill - 同源 iframe 内的输入框', () => {
  it('复现：iframe 内的 input 属于另一个 realm，instanceof 判断失败，不补发 change；步骤 fill；期望只在 change 时写回的表单拿到新值', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const frameDoc = frame.contentDocument!
    // iframe 是另一个 realm，beforeEach 补的 scrollIntoView 不在它的原型链上
    ;(frame.contentWindow as unknown as typeof window).Element.prototype.scrollIntoView = () => {}
    frameDoc.elementFromPoint = () => null
    const input = frameDoc.createElement('input')
    frameDoc.body.append(input)
    let committed = ''
    input.addEventListener('change', () => (committed = input.value))

    await handleFill({ index: 0, text: '杭州某某科技有限公司' }, contextFor(input))

    expect(committed).toBe('杭州某某科技有限公司')
  })
})
