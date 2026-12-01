import { afterEach, describe, expect, it } from 'vitest'

import type { ActionContext } from '../../page-tools/context'
import { handleSelect } from '../../page-tools/handlers/select'

const contextFor = (el: HTMLElement) =>
  ({
    resolveRefOrError: async () => ({ ok: true, el }),
    buildBrowserStateResponse: async () => ({ content: [{ type: 'text' as const, text: 'state' }] }),
    actionError: async (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true })
  }) as unknown as ActionContext

afterEach(() => {
  document.body.innerHTML = ''
})

describe('handleSelect - 禁用的下拉框', () => {
  it('复现：编号指向滚动面板，面板里只有一个 disabled 下拉框；步骤 select(面板)；期望返回错误，选中项不变', async () => {
    const panel = document.createElement('div')
    panel.innerHTML = '<p>地区</p><select disabled><option>华北</option><option>华南</option></select>'
    document.body.append(panel)

    const res = await handleSelect({ index: 0, text: '华南' }, contextFor(panel))

    expect(res).toMatchObject({ isError: true, content: [{ text: '选择结果: 元素 0 内的 <select> 已禁用，不能选择' }] })
    expect(panel.querySelector('select')!.value).toBe('华北')
  })

  it('编号指向未禁用的下拉框时照常选中', async () => {
    const select = document.createElement('select')
    select.innerHTML = '<option>华北</option><option>华南</option>'
    document.body.append(select)

    await handleSelect({ index: 0, text: '华南' }, contextFor(select))

    expect(select.value).toBe('华南')
  })
})
