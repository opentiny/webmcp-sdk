import { afterEach, describe, expect, it } from 'vitest'
import { buildA11yTree } from '../../../page-tools/a11y/build'

function setupRoot(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html.trim()
  document.body.appendChild(root)
  return root
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('buildA11yTree - 原生 select 列出选项', () => {
  it('复现：原生 select 只输出 value，选项被折叠丢失 —— 期望选项逐行列在下拉框下，选中项带 [selected]，选项不分配编号', () => {
    const root = setupRoot(`
      <label>配送城市
        <select><option value="beijing">北京</option><option value="shanghai" selected>上海</option><option value="hangzhou">杭州</option></select>
      </label>
    `)
    const select = root.querySelector('select')!
    const { lines, refMap } = buildA11yTree(root)

    const selectLine = lines.findIndex((l) => /#\d+/.test(l) && l.includes('配送城市'))
    expect(selectLine).toBeGreaterThanOrEqual(0)
    const indent = lines[selectLine].indexOf('-')
    expect(lines.slice(selectLine + 1, selectLine + 4)).toEqual([
      `${' '.repeat(indent + 2)}- option "北京"`,
      `${' '.repeat(indent + 2)}- option [selected] "上海"`,
      `${' '.repeat(indent + 2)}- option "杭州"`
    ])
    expect(Array.from(refMap.values())).toEqual([select])
  })

  it('选项文字只出现一次，optgroup 内的选项按顺序列出，禁用选项带 [disabled]', () => {
    const root = setupRoot(`
      <select aria-label="套餐">
        <optgroup label="包月"><option>基础版</option><option disabled>专业版</option></optgroup>
        <optgroup label="包年"><option>旗舰版</option></optgroup>
      </select>
    `)
    const { lines } = buildA11yTree(root)

    // 下拉框行的 value token 带选中项文字，选项名称只出现在选项行
    expect(lines.filter((l) => l.includes('"基础版"'))).toHaveLength(1)
    expect(lines.filter((l) => l.includes('- option')).map((l) => l.trim())).toEqual([
      '- option [selected] "基础版"',
      '- option [disabled] "专业版"',
      '- option "旗舰版"'
    ])
  })

  it('选项超过 30 个时只列出前 30 个与选中项，并写出总数', () => {
    const options = Array.from(
      { length: 50 },
      (_, i) => `<option value="c${i}"${i === 40 ? ' selected' : ''}>城市 ${i}</option>`
    )
    const root = setupRoot(`<select aria-label="城市">${options.join('')}</select>`)
    const { lines } = buildA11yTree(root)

    const optionLines = lines.filter((l) => l.includes('- option'))
    expect(optionLines).toHaveLength(31)
    expect(optionLines[29].trim()).toBe('- option "城市 29"')
    expect(optionLines[30].trim()).toBe('- option [selected] "城市 40"')
    expect(
      lines.some((l) => l.trim() === '- text "共 50 个选项，未列出 19 个；select 可按选项文字或 value 选择"')
    ).toBe(true)
  })
})

describe('buildA11yTree - 禁用的原生 select', () => {
  it('复现：有名称的禁用下拉框整段消失 —— 前置：下拉框 disabled 且有 aria-label；步骤：生成快照；期望：输出下拉框行（含当前值）和选项', () => {
    const root = setupRoot(`
      <p>说明</p>
      <select disabled aria-label="套餐"><option selected>基础版</option><option>专业版</option></select>
    `)
    const { lines } = buildA11yTree(root)

    expect(lines).toEqual([
      '- paragraph "说明"',
      String.raw`- listbox [disabled value=\"基础版\"] "套餐"`,
      '  - option [selected] "基础版"',
      '  - option "专业版"'
    ])
  })

  it('没有名称的禁用下拉框输出下拉框行和选项', () => {
    const root = setupRoot(
      `<p>说明</p><select disabled><option selected>基础版</option><option>专业版</option></select>`
    )
    const { lines } = buildA11yTree(root)

    expect(lines.slice(1)).toEqual([
      String.raw`- listbox [disabled value=\"基础版\"]`,
      '  - option [selected] "基础版"',
      '  - option "专业版"'
    ])
  })

  it('label 包裹的禁用下拉框在 label 文字的下一级输出，不被并入 label 文字', () => {
    const root = setupRoot(
      `<p>说明</p><label>套餐 <select disabled><option selected>基础版</option><option>专业版</option></select></label>`
    )
    const { lines } = buildA11yTree(root)

    expect(lines.slice(1)).toEqual([
      '- generic "套餐"',
      String.raw`  - listbox [disabled value=\"基础版\"] "套餐"`,
      '    - option [selected] "基础版"',
      '    - option "专业版"'
    ])
  })

  it('没有可列出选项的禁用下拉框仍输出下拉框行', () => {
    const root = setupRoot(`<p>说明</p><select disabled aria-label="套餐"></select>`)
    const { lines } = buildA11yTree(root)

    expect(lines.slice(1)).toEqual(['- listbox [disabled] "套餐"'])
  })

  it('编号元素内唯一的子节点是 role="generic" 的禁用下拉框时，不与编号元素合并为一行', () => {
    const root = setupRoot(`
      <div role="button" tabindex="0">付款方式 <select disabled role="generic"><option>银行卡</option><option>余额</option></select></div>
    `)
    const { lines } = buildA11yTree(root)

    expect(lines).toEqual([
      '- button #0 "付款方式"',
      String.raw`  - generic [disabled value=\"银行卡\"]`,
      '    - option [selected] "银行卡"',
      '    - option "余额"'
    ])
  })
})

describe('buildA11yTree - 选项的禁用标记', () => {
  it('复现：aria-disabled 与 a11yConfig.states.disabled 标记的选项不带 [disabled] —— 前置：选项带 aria-disabled="true"，或命中 states.disabled 规则；步骤：生成快照；期望：这些选项带 [disabled]，其他选项不带', () => {
    const root = setupRoot(`
      <select aria-label="套餐">
        <option>基础版</option>
        <option aria-disabled="true">专业版</option>
        <option class="sold-out">旗舰版</option>
      </select>
    `)
    const { lines } = buildA11yTree(root, { states: { disabled: { selector: '.sold-out' } } })

    expect(lines.filter((l) => l.includes('- option')).map((l) => l.trim())).toEqual([
      '- option [selected] "基础版"',
      '- option [disabled] "专业版"',
      '- option [disabled] "旗舰版"'
    ])
  })
})

describe('buildA11yTree - 隐藏与黑名单中的选项', () => {
  it('复现：用户在下拉里看不到的选项被列出 —— 前置：选项所在 optgroup 带 hidden，或选项 display:none、aria-hidden、hidden；步骤：生成快照；期望：这些选项不列出', () => {
    const root = setupRoot(`
      <select aria-label="城市">
        <option>北京</option>
        <optgroup label="停用" hidden><option>天津</option></optgroup>
        <option style="display: none">重庆</option>
        <option aria-hidden="true">成都</option>
        <option hidden>西安</option>
      </select>
    `)
    const { lines } = buildA11yTree(root)

    expect(lines.filter((l) => l.includes('- option')).map((l) => l.trim())).toEqual(['- option [selected] "北京"'])
  })

  it('命中黑名单的选项与黑名单 optgroup 内的选项不列出', () => {
    const root = setupRoot(`
      <select aria-label="城市">
        <option>北京</option>
        <option class="internal">测试城市</option>
        <optgroup label="内部" class="internal"><option>灰度城市</option></optgroup>
      </select>
    `)
    const { lines } = buildA11yTree(root, { blacklist: ['.internal'] })

    expect(lines.filter((l) => l.includes('- option')).map((l) => l.trim())).toEqual(['- option [selected] "北京"'])
  })
})

describe('buildA11yTree - 敏感 select 列出打码后的选项', () => {
  it('复现：有效期下拉框不列选项，Agent 不知道选项格式 —— 期望选项逐行列出，含数字的词打码，不标选中项', () => {
    const root = setupRoot(`
      <select aria-label="有效期月" autocomplete="cc-exp-month">
        <option value="">月份</option>
        <option value="01">01 - 一月</option>
        <option value="05" selected>05 - 五月</option>
        <option value="13" disabled>13 - 无效</option>
      </select>
    `)
    const { lines, yaml } = buildA11yTree(root)

    expect(lines.filter((l) => l.includes('- option')).map((l) => l.trim())).toEqual([
      '- option "月份"',
      '- option "## - 一月"',
      '- option "## - 五月"',
      '- option [disabled] "## - 无效"'
    ])
    expect(yaml).not.toContain('05')
    expect(yaml).not.toContain('[selected]')
  })

  it('打码只替换含数字的词中的 ASCII 字母与数字，其他字符保留', () => {
    const root = setupRoot(`
      <select aria-label="付款卡" autocomplete="cc-number">
        <option>Visa •••• 1234</option>
        <option>A7X9Q2</option>
        <option>2027年</option>
      </select>
    `)
    const { lines } = buildA11yTree(root)

    expect(lines.filter((l) => l.includes('- option')).map((l) => l.trim())).toEqual([
      '- option "Visa •••• ####"',
      '- option "######"',
      '- option "####年"'
    ])
  })

  it('复现：全角数字不打码 —— 前置：敏感下拉框的选项文字为全角数字；步骤：生成快照；期望：全角数字与 ASCII 数字一样替换为 #', () => {
    const root = setupRoot(`
      <select aria-label="有效期" autocomplete="cc-exp">
        <option>１２/２８</option>
        <option>０５ - 五月</option>
      </select>
    `)
    const { lines, yaml } = buildA11yTree(root)

    expect(lines.filter((l) => l.includes('- option')).map((l) => l.trim())).toEqual([
      '- option "##/##"',
      '- option "## - 五月"'
    ])
    expect(yaml).not.toMatch(/[０-９]/)
  })

  it('选项超过 30 个时只列出前 30 个，排在后面的选中项不额外列出', () => {
    const options = Array.from(
      { length: 40 },
      (_, i) => `<option value="${2026 + i}"${i === 35 ? ' selected' : ''}>${2026 + i}</option>`
    )
    const root = setupRoot(`<select aria-label="有效期年" autocomplete="cc-exp-year">${options.join('')}</select>`)
    const { lines } = buildA11yTree(root)

    const optionLines = lines.filter((l) => l.includes('- option'))
    expect(optionLines).toHaveLength(30)
    expect(optionLines.every((l) => l.trim() === '- option "####"')).toBe(true)
    expect(
      lines.some((l) => l.trim() === '- text "共 40 个选项，未列出 10 个；select 可按选项文字或 value 选择"')
    ).toBe(true)
  })
})

describe('buildA11yTree - 自定义下拉展开后的选项', () => {
  it('复现：点击展开的自定义下拉，选项被折叠进触发器一行 —— 期望每个选项单独一行并带编号', () => {
    const root = setupRoot(`
      <div>所在城市：
        <span id="city" style="cursor: pointer"><span>请选择城市</span>
          <ul class="options"><li>北京</li><li>上海</li></ul>
        </span>
      </div>
    `)
    const items = Array.from(root.querySelectorAll('li'))
    const { lines, refMap } = buildA11yTree(root)

    expect(lines.some((l) => /- listitem #\d+ (\[[^\]]*\] )*"北京"$/.test(l))).toBe(true)
    expect(lines.some((l) => /- listitem #\d+ (\[[^\]]*\] )*"上海"$/.test(l))).toBe(true)
    expect(Array.from(refMap.values())).toEqual(expect.arrayContaining(items))
  })

  it('普通正文列表的列表项不分配编号', () => {
    const root = setupRoot(`<ul><li>第一条说明</li><li>第二条说明</li></ul>`)
    const { lines, refMap } = buildA11yTree(root)

    expect(refMap.size).toBe(0)
    expect(lines.some((l) => l.includes('第一条说明'))).toBe(true)
  })

  it('role="option" 的元素分配编号，禁用的选项不分配', () => {
    const root = setupRoot(`
      <div role="listbox" aria-label="水果">
        <div role="option">苹果</div>
        <div role="option" aria-disabled="true">香蕉</div>
      </div>
    `)
    const { lines } = buildA11yTree(root)

    expect(lines.some((l) => /- option #\d+ "苹果"/.test(l))).toBe(true)
    expect(lines.some((l) => /- option \[disabled\] "香蕉"/.test(l))).toBe(true)
  })
})

describe('serializeVNode - 折叠全静态子树时不丢字', () => {
  it('复现：可点击卡片内的禁用按钮被折叠进卡片名称后丢失 —— 期望未被卡片名称覆盖的静态子节点单独输出', () => {
    const root = setupRoot(`
      <div style="cursor: pointer">限量款 T 恤<button disabled>已售罄</button></div>
    `)
    const { lines } = buildA11yTree(root)

    expect(lines[0]).toMatch(/^- generic #\d+ \[cursor=pointer\] "限量款 T 恤"$/)
    expect(lines[1]).toMatch(/^ {2}- button \[disabled[^\]]*\] "已售罄"$/)
  })

  it('名称已覆盖子节点文字时仍折叠为一行', () => {
    const root = setupRoot(`<div style="cursor: pointer"><span>商品</span><span>详情</span></div>`)
    const { lines } = buildA11yTree(root)

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/"商品 详情"$/)
  })
})
