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

describe('handleSelect - 选项匹配与失败提示', () => {
  const setup = (html: string) => {
    const select = document.createElement('select')
    select.innerHTML = html
    document.body.append(select)
    return select
  }

  it('按选项文字选择，文字中的多余空白不影响匹配', async () => {
    const select = setup('<option value="bj">北京</option><option value="sh">\n  上海  </option>')

    await handleSelect({ index: 0, text: '上海' }, contextFor(select))

    expect(select.value).toBe('sh')
  })

  it('选项文字没有匹配时按 value 选择', async () => {
    const select = setup('<option value="bj">北京</option><option value="sh">上海</option>')

    await handleSelect({ index: 0, text: 'sh' }, contextFor(select))

    expect(select.value).toBe('sh')
  })

  it('选项文字优先于 value：文字为「1」的选项被选中，而不是 value 为 1 的选项', async () => {
    const select = setup('<option value="2">1</option><option value="1">2</option>')

    await handleSelect({ index: 0, text: '1' }, contextFor(select))

    expect(select.value).toBe('2')
  })

  it('复现：没有匹配的选项时只报未找到 —— 期望返回错误并列出可选项，选中项不变', async () => {
    const select = setup('<option value="bj">北京</option><option value="sh">上海</option>')

    const res = await handleSelect({ index: 3, text: '深圳' }, contextFor(select))

    expect(res).toMatchObject({
      isError: true,
      content: [{ text: '选择结果: 元素 3 中没有与「深圳」匹配的选项。可选项：北京（value=bj）、上海（value=sh）' }],
    })
    expect(select.value).toBe('bj')
  })

  it('多个选项文字相同时返回错误，提示改用 value', async () => {
    const select = setup('<option value="a">标准</option><option value="b">标准</option>')

    const res = await handleSelect({ index: 0, text: '标准' }, contextFor(select))

    expect(res).toMatchObject({
      isError: true,
      content: [{ text: '选择结果: 元素 0 中有 2 个选项与「标准」匹配，请改用 value 指定：标准（value=a）、标准（value=b）' }],
    })
    expect(select.value).toBe('a')
  })

  it('匹配到的选项被禁用时返回错误，选中项不变', async () => {
    const select = setup('<option>北京</option><option disabled>上海</option>')

    const res = await handleSelect({ index: 0, text: '上海' }, contextFor(select))

    expect(res).toMatchObject({ isError: true, content: [{ text: '选择结果: 元素 0 的选项「上海」已禁用，不能选择' }] })
    expect(select.value).toBe('北京')
  })

  it('选中后依次派发一次 input 与一次 change，两者都冒泡', async () => {
    const select = setup('<option>北京</option><option>上海</option>')
    const events: string[] = []
    document.body.addEventListener('input', () => events.push('input'))
    document.body.addEventListener('change', () => events.push('change'))

    await handleSelect({ index: 0, text: '上海' }, contextFor(select))

    expect(events).toEqual(['input', 'change'])
  })
})
