import { beforeEach, describe, expect, it } from 'vitest'
import { buildA11yTree } from '../../../page-tools/a11y/build'
import { resolveA11yStates } from '../../../page-tools/a11y/config'
import { searchA11yTree } from '../../../page-tools/a11y/search'

function setupRoot(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html.trim()
  document.body.appendChild(root)
  return root
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('browserState 快照不输出敏感输入框的值', () => {
  it.each([
    [
      '密码框',
      '<label for="f">登录密码</label><input id="f" type="password" value="hunter2-secret">',
      'hunter2-secret'
    ],
    [
      '大写密码框 TYPE=PASSWORD',
      '<label for="f">登录密码</label><input id="f" TYPE="PASSWORD" value="upper-pwd-secret">',
      'upper-pwd-secret'
    ],
    [
      '当前密码 current-password',
      '<label for="f">当前密码</label><input id="f" autocomplete="current-password" value="curr-pass-secret">',
      'curr-pass-secret'
    ],
    [
      '新密码 new-password',
      '<label for="f">新密码</label><input id="f" autocomplete="new-password" value="N3w-pass">',
      'N3w-pass'
    ],
    [
      '短信验证码 one-time-code',
      '<label for="f">验证码</label><input id="f" autocomplete="one-time-code" value="864213">',
      '864213'
    ],
    [
      '卡号 cc-number',
      '<label for="f">卡号</label><input id="f" autocomplete="cc-number" value="4111111111111111">',
      '4111111111111111'
    ],
    ['安全码 cc-csc', '<label for="f">CVV</label><input id="f" autocomplete="cc-csc" value="737">', '737'],
    ['有效期 cc-exp', '<label for="f">有效期</label><input id="f" autocomplete="cc-exp" value="12/30">', '12/30'],
    [
      '有效期月 cc-exp-month',
      '<label for="f">有效期月</label><input id="f" autocomplete="cc-exp-month" value="09">',
      '09'
    ],
    [
      '有效期年 cc-exp-year',
      '<label for="f">有效期年</label><input id="f" autocomplete="cc-exp-year" value="2031">',
      '2031'
    ],
    [
      '带 section/shipping 前缀的 cc-number',
      '<label for="f">卡号</label><input id="f" autocomplete="section-pay shipping cc-number webauthn" value="5500111122223333">',
      '5500111122223333'
    ],
    [
      '大小写混合 CC-NUMBER',
      '<label for="f">卡号</label><input id="f" autocomplete="Section-Pay CC-NUMBER" value="6222000011112222">',
      '6222000011112222'
    ]
  ])('%s：快照保留标签和「已填写」标记，不含原值', (_, html, secret) => {
    const root = setupRoot(html)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain(secret)
    expect(yaml).toMatch(
      /textbox #\d+ .*value=\\"\[已脱敏\]\\".*"(登录密码|当前密码|新密码|验证码|卡号|CVV|有效期|有效期月|有效期年)"/
    )
  })

  it('复现：select[autocomplete=cc-exp-month] 与多选 select —— 前置带 label 或 aria-label 的银行卡有效期下拉；期望输出脱敏占位且不展开泄露选中值', () => {
    const root = setupRoot(`
      <label for="m1">有效期月</label>
      <select id="m1" autocomplete="cc-exp-month">
        <option value="05" selected>05</option>
        <option value="06">06</option>
      </select>
      <select aria-label="有效期年" autocomplete="cc-exp-year">
        <option value="2031" selected>2031</option>
        <option value="2032">2032</option>
      </select>
      <label for="m2">多选有效期</label>
      <select id="m2" multiple autocomplete="cc-exp-month">
        <option value="" selected>请选择</option>
        <option value="11" selected>11</option>
      </select>
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('05')
    expect(yaml).not.toContain('2031')
    expect(yaml).toMatch(/listbox #\d+ \[value=\\"\[已脱敏\]\\" id=\\"m1\\"\] "有效期月"/)
    expect(yaml).toMatch(/listbox #\d+ \[value=\\"\[已脱敏\]\\"\] "有效期年"/)
    expect(yaml).toMatch(/listbox #\d+ \[value=\\"\[已脱敏\]\\" id=\\"m2\\"\] "多选有效期"/)
  })

  it('空的密码框不输出 value，填写后才出现占位', () => {
    const root = setupRoot('<label for="f">登录密码</label><input id="f" type="password">')
    expect(buildA11yTree(root).yaml).not.toContain('value=')
    root.querySelector('input')!.value = 'hunter2-secret'
    expect(buildA11yTree(root).yaml).toContain('value=\\"\[已脱敏\]\\"')
  })

  it('复现：autocomplete="section-cc-number name" 与普通输入框 —— 非独立敏感 token 不误脱敏，照常输出原值', () => {
    const root = setupRoot(`
      <label for="n1">姓名</label><input id="n1" autocomplete="name" value="张三">
      <label for="n2">持卡人</label><input id="n2" autocomplete="section-cc-number name" value="李四">
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).toContain('value=\\"张三\\"')
    expect(yaml).toContain('value=\\"李四\\"')
    expect(yaml).not.toContain('[已脱敏]')
  })

  it('复现：无 label 的敏感 textarea —— 兜底名称收集不得将初始文本写入 YAML，有 label 时仍保留真实标签', () => {
    const root = setupRoot(`
      <textarea autocomplete="current-password">textarea-secret-1</textarea>
      <label for="t2">私钥</label>
      <textarea id="t2" autocomplete="new-password">textarea-secret-2</textarea>
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('textarea-secret-1')
    expect(yaml).not.toContain('textarea-secret-2')
    expect(yaml).toMatch(/textbox #\d+ \[value=\\"\[已脱敏\]\\"\]/)
    expect(yaml).toMatch(/textbox #\d+ \[value=\\"\[已脱敏\]\\" id=\\"t2\\"\] "私钥"/)
  })

  it('复现：容器内含 disabled 敏感 textarea —— Static-Lift 不得把敏感初始文本上提成父节点名称，普通静态文案照常保留', () => {
    const root = setupRoot(`
      <div>
        <button>提交</button>
        <span>安全说明</span>
        <textarea disabled autocomplete="current-password">lifted-secret</textarea>
      </div>
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('lifted-secret')
    expect(yaml).toContain('安全说明')
    expect(yaml).toContain('提交')
  })

  it('复现：exposedAttributes 包含 value / VALUE / aria-valuenow / aria-valuetext 且存在 aria-valuenow —— 敏感字段跳过暴露，普通字段照常暴露', () => {
    const root = setupRoot(`
      <label for="p1">登录密码</label>
      <input id="p1" type="password" value="attr-secret" data-qa="pwd-box">
      <label for="p2">空密码但残留属性</label>
      <input id="p2" type="password" value="stale-attr-secret">
      <label for="y1">有效期年</label>
      <input id="y1" type="number" autocomplete="cc-exp-year" value="2031" aria-valuenow="2031" aria-valuetext="2031年">
      <label for="n1">普通数字</label>
      <input id="n1" type="number" value="42" aria-valuenow="42" aria-valuetext="42件">
    `)
    const emptyPwd = root.querySelector('#p2') as HTMLInputElement
    emptyPwd.value = ''

    const { yaml } = buildA11yTree(root, {
      exposedAttributes: ['value', 'VALUE', 'aria-valuenow', 'aria-valuetext', 'data-qa']
    })
    expect(yaml).not.toContain('attr-secret')
    expect(yaml).not.toContain('stale-attr-secret')
    expect(yaml).not.toContain('2031')
    expect(yaml).toContain('data-qa=\\"pwd-box\\"')
    expect(yaml).not.toMatch(/id=\\"p2\\".*value=/)
    expect(yaml).toContain('valuenow=\\"42\\"')
    expect(yaml).toContain('valuetext=\\"42件\\"')
    expect(resolveA11yStates(emptyPwd, { exposedAttributes: ['value', 'VALUE'] })).toEqual([])
  })

  it('复现：普通 contenteditable 编辑宿主内嵌敏感 textarea —— 保留外层前缀且不吸收内嵌敏感文本', () => {
    const root = setupRoot(`
      <div contenteditable="true">
        前缀正文
        <textarea autocomplete="current-password">nested-ce-secret</textarea>
      </div>
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('nested-ce-secret')
    expect(yaml).toContain('value=\\"前缀正文\\"')
  })

  it('复现：aria-describedby 与框架 tp-helptip 引用敏感 textarea —— 过滤敏感内容同时保留隐藏描述文本', () => {
    const root = setupRoot(`
      <div id="desc-box" style="display:none">
        安全提示：密码长度至少8位
        <textarea autocomplete="current-password">hidden-desc-secret</textarea>
      </div>
      <button aria-describedby="desc-box">帮助</button>
      <tp-helptip>
        <span class="tp-helptip-label">气泡说明<textarea autocomplete="one-time-code">tip-secret</textarea></span>
      </tp-helptip>
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('hidden-desc-secret')
    expect(yaml).not.toContain('tip-secret')
    expect(yaml).toContain('tooltip=\\"安全提示：密码长度至少8位\\"')
    expect(yaml).toContain('气泡说明')
  })

  it('复现：AccName Step 2E 旁路（自引用 aria-labelledby、引用含敏感控件容器、多控件 label、td 包裹 disabled 敏感控件）—— 不输出原值并保留安全标签与 ref', () => {
    const root = setupRoot(`
      <span id="col-label">信用卡号</span>
      <input id="cc1" aria-labelledby="cc1" autocomplete="cc-number" value="4111222233334444">
      <input id="cc2" aria-labelledby="col-label cc2" autocomplete="cc-number" value="5555666677778888">
      <span id="wrap-label">外层标签 <input autocomplete="cc-csc" value="987"></span>
      <input id="cc3" aria-labelledby="wrap-label" value="普通值">
      <label>主卡 <input id="a1" autocomplete="cc-number" value="4000111122223333"> 副卡 <input id="a2" autocomplete="cc-number" value="4000999988887777"></label>
      <table>
        <tr>
          <td>账户密码</td>
          <td><input disabled type="password" role="textbox" value="cell-pwd-secret"></td>
          <td><input disabled autocomplete="cc-number" value="cell-cc-secret"></td>
        </tr>
      </table>
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('4111222233334444')
    expect(yaml).not.toContain('5555666677778888')
    expect(yaml).not.toContain('987')
    expect(yaml).not.toContain('4000111122223333')
    expect(yaml).not.toContain('4000999988887777')
    expect(yaml).not.toContain('cell-pwd-secret')
    expect(yaml).not.toContain('cell-cc-secret')
    expect(yaml).toMatch(/textbox #\d+ \[value=\\"\[已脱敏\]\\" id=\\"cc1\\"\]/)
    expect(yaml).toMatch(/textbox #\d+ \[value=\\"\[已脱敏\]\\" id=\\"cc2\\"\] "信用卡号"/)
    expect(yaml).toContain('账户密码')
  })

  it('复现：searchA11yTree 搜索敏感输入框 —— 命中结果不含敏感原值', () => {
    const root = setupRoot('<label for="f">登录密码</label><input id="f" type="password" value="search-secret">')
    const result = searchA11yTree('登录密码', root)
    expect(result.text).not.toContain('search-secret')
    expect(result.text).toContain('[已脱敏]')
  })
})
