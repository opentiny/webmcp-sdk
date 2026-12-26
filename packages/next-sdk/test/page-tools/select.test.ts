import { afterEach, describe, expect, it } from 'vitest'

import type { ActionContext } from '../../page-tools/context'
import { handleSelect } from '../../page-tools/handlers/select'

const contextFor = (el: HTMLElement) =>
  ({
    signal: new AbortController().signal,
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
      content: [{ text: '选择结果: 元素 3 中没有与「深圳」匹配的选项。可选项：北京（value=bj）、上海（value=sh）' }]
    })
    expect(select.value).toBe('bj')
  })

  it('复现：用户在下拉里看不到的选项能被选中 —— 前置：选项在 hidden 的 optgroup 内；步骤：select 该选项；期望：返回未找到，可选项不含隐藏选项，选中项不变', async () => {
    const select = setup(
      '<option>北京</option><option>上海</option><optgroup label="停用" hidden><option>天津</option></optgroup>'
    )

    const res = await handleSelect({ index: 0, text: '天津' }, contextFor(select))

    expect(res).toMatchObject({
      isError: true,
      content: [{ text: '选择结果: 元素 0 中没有与「天津」匹配的选项。可选项：北京、上海' }]
    })
    expect(select.value).toBe('北京')
  })

  it('多个选项文字相同时返回错误，列出文字与 value', async () => {
    const select = setup('<option value="a">标准</option><option value="b">标准</option>')

    const res = await handleSelect({ index: 0, text: '标准' }, contextFor(select))

    expect(res).toMatchObject({
      isError: true,
      content: [{ text: '选择结果: 元素 0 中有 2 个选项与「标准」匹配，未选择：标准（value=a）、标准（value=b）' }]
    })
    expect(select.value).toBe('a')
  })

  it('复现：两个选项文字都是 A，value 分别为 B 和 A；按提示改用 value 仍报歧义 —— 期望选中 value 为 A 的选项', async () => {
    const select = setup('<option value="B">A</option><option value="A">A</option>')

    const res = await handleSelect({ index: 0, text: 'A' }, contextFor(select))

    expect(res).not.toHaveProperty('isError')
    expect(select.selectedIndex).toBe(1)
  })

  it('文字与 value 都相同的多个选项视为同一个选项，选中第一个', async () => {
    const select = setup(
      '<option value="">请选择</option><option value="sh">上海</option><option value="sh">上海</option>'
    )

    const res = await handleSelect({ index: 0, text: '上海' }, contextFor(select))

    expect(res).not.toHaveProperty('isError')
    expect(select.selectedIndex).toBe(1)
  })

  it('匹配到的选项被禁用时返回错误，选中项不变', async () => {
    const select = setup('<option>北京</option><option disabled>上海</option>')

    const res = await handleSelect({ index: 0, text: '上海' }, contextFor(select))

    expect(res).toMatchObject({ isError: true, content: [{ text: '选择结果: 元素 0 的选项「上海」已禁用，不能选择' }] })
    expect(select.value).toBe('北京')
  })

  it('复现：敏感下拉框匹配失败时错误信息列出选项文字和 value —— 期望只列出打码后的选项文字', async () => {
    const select = setup(
      '<option value="">月份</option><option value="01">01 - 一月</option><option value="02">02 - 二月</option>'
    )
    select.setAttribute('autocomplete', 'cc-exp-month')

    const res = await handleSelect({ index: 0, text: '十三月' }, contextFor(select))

    expect(res).toMatchObject({
      isError: true,
      content: [
        {
          text: '选择结果: 元素 0 中没有与「十三月」匹配的选项。可选项（含数字的部分已打码）：月份、## - 一月、## - 二月'
        }
      ]
    })
  })

  it('敏感下拉框匹配到多个选项时只列出打码后的选项文字', async () => {
    const select = setup('<option value="p1">Visa 1111</option><option value="p2">Visa 1111</option>')
    select.setAttribute('autocomplete', 'cc-number')

    const res = await handleSelect({ index: 1, text: 'Visa 1111' }, contextFor(select))

    expect(res).toMatchObject({
      isError: true,
      content: [
        {
          text: '选择结果: 元素 1 中有 2 个选项与「Visa 1111」匹配，未选择（含数字的部分已打码）：Visa ####、Visa ####'
        }
      ]
    })
  })

  it('敏感下拉框按 value 命中禁用选项时，错误信息中的选项文字打码', async () => {
    const select = setup('<option value="01">01 - 一月</option><option value="02" disabled>02 - 二月</option>')
    select.setAttribute('autocomplete', 'cc-exp-month')

    const res = await handleSelect({ index: 0, text: '02' }, contextFor(select))

    expect(res).toMatchObject({
      isError: true,
      content: [{ text: '选择结果: 元素 0 的选项「## - 二月」已禁用，不能选择' }]
    })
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

describe('handleSelect - 同源 iframe 内的下拉框', () => {
  it('复现：iframe 内的 <select> 属于另一个 realm，instanceof 判断失败后报错；步骤 select；期望选中对应选项', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const select = frame.contentDocument!.createElement('select')
    select.innerHTML = '<option>华北</option><option>华南</option>'
    frame.contentDocument!.body.append(select)

    const res = await handleSelect({ index: 0, text: '华南' }, contextFor(select))

    expect(res).not.toHaveProperty('isError', true)
    expect(select.value).toBe('华南')
  })

  it('复现：iframe 内 shadow DOM 中的下拉框，change 不穿透 shadow 边界 —— 期望宿主外的监听者收到 change', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const doc = frame.contentDocument!
    const host = doc.createElement('div')
    doc.body.append(host)
    const select = doc.createElement('select')
    select.innerHTML = '<option>华北</option><option>华南</option>'
    host.attachShadow({ mode: 'open' }).append(select)
    const events: string[] = []
    doc.body.addEventListener('change', () => events.push('change'))

    await handleSelect({ index: 0, text: '华南' }, contextFor(select))

    expect(select.value).toBe('华南')
    expect(events).toEqual(['change'])
  })
})
