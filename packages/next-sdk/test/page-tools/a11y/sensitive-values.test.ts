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

  it('复现：按钮 aria-owns 指向敏感验证码框 —— 按钮名称只保留自身文本，不含验证码', () => {
    const root = setupRoot(
      '<button aria-owns="otp">确认</button><input id="otp" autocomplete="one-time-code" value="864213">'
    )
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('864213')
    expect(yaml).toMatch(/button #\d+ "确认"/)
  })

  it('复现：aria-describedby / aria-labelledby 引用敏感 select 内的 option —— tooltip 与名称不含选中项文本', () => {
    const root = setupRoot(`
      <select aria-label="有效期月" autocomplete="cc-exp-month"><option id="opt" selected>05-secret</option><option>06</option></select>
      <button aria-describedby="opt">提交</button>
      <button aria-labelledby="opt" aria-label="备用名">确认</button>
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('05-secret')
    expect(yaml).toMatch(/button #\d+ "提交"/)
    expect(yaml).toMatch(/button #\d+ "备用名"/)
  })

  it('复现：局部构树根内的按钮 aria-labelledby 引用根外敏感框 —— 名称不含验证码', () => {
    setupRoot(`
      <div id="panel"><span id="tip">请输入</span><button aria-labelledby="tip otp">确认</button></div>
      <input id="otp" autocomplete="one-time-code" value="864213">
    `)
    const { yaml } = buildA11yTree(document.getElementById('panel')!)
    expect(yaml).not.toContain('864213')
    expect(yaml).toMatch(/button #\d+ "请输入"/)
  })

  it('复现：空 aria-label 或无效 aria-labelledby 的按钮内嵌敏感框 —— 不退回内容汇总读取卡号', () => {
    const root = setupRoot(`
      <button aria-label=""><input disabled autocomplete="cc-number" value="4111-empty-label"></button>
      <button aria-labelledby="missing"><input disabled autocomplete="cc-number" value="4111-missing-ref"></button>
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('4111-empty-label')
    expect(yaml).not.toContain('4111-missing-ref')
    expect(yaml.match(/button #\d+/g)).toHaveLength(2)
  })

  it('复现：多跳与成环 aria-labelledby 最终引用敏感框 —— 名称不含验证码并保留安全文本', () => {
    const root = setupRoot(`
      <button aria-labelledby="outer">x</button>
      <span id="outer">验证码 <span aria-labelledby="otp">内层</span></span>
      <input id="otp" autocomplete="one-time-code" value="864213">
      <button aria-labelledby="a">循环</button>
      <span id="a" aria-labelledby="b">甲</span><span id="b" aria-labelledby="a otp2">乙</span>
      <input id="otp2" autocomplete="one-time-code" value="775533">
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('864213')
    expect(yaml).not.toContain('775533')
    expect(yaml).toMatch(/button #\d+ "x"/)
  })

  it('复现：敏感 input[type=button|submit|reset] —— 不把 value 属性当作按钮名称', () => {
    const root = setupRoot(`
      <input type="button" autocomplete="one-time-code" value="btn-secret">
      <input type="submit" autocomplete="cc-number" value="submit-secret" aria-label="提交卡号">
      <input type="reset" autocomplete="cc-csc" value="reset-secret">
      <input type="button" value="普通按钮">
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('btn-secret')
    expect(yaml).not.toContain('submit-secret')
    expect(yaml).not.toContain('reset-secret')
    expect(yaml).toContain('"提交卡号"')
    expect(yaml).toContain('"普通按钮"')
  })

  it('复现：敏感控件有两个关联 label，其中一个包裹该控件 —— 名称只含两个 label 的文字', () => {
    const root = setupRoot(`
      <label role="button">主 <input id="c" autocomplete="cc-number" value="4111-two-labels"></label>
      <label for="c">副<input autocomplete="cc-csc" value="321"></label>
    `)
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('4111-two-labels')
    expect(yaml).not.toContain('321')
    expect(yaml).toMatch(/textbox #\d+ \[value=\\"\[已脱敏\]\\" id=\\"c\\"\] "主 副"/)
  })

  it('复现：Shadow DOM 内按钮 aria-labelledby 引用分配了敏感框的 slot —— 名称不含验证码', () => {
    const root = setupRoot('<div id="host"><input autocomplete="one-time-code" value="slot-secret"></div>')
    const shadow = root.querySelector('#host')!.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<button aria-labelledby="s" aria-label="确认">x</button><slot id="s"></slot>'
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('slot-secret')
    expect(yaml).toMatch(/button #\d+ "确认"/)
  })

  it('复现：同源 iframe 文档作为构树根，按钮引用分配了敏感框的 slot —— 名称不含验证码', () => {
    const iframe = document.createElement('iframe')
    document.body.appendChild(iframe)
    const doc = iframe.contentDocument!
    doc.body.innerHTML = '<div id="host"><input autocomplete="one-time-code" value="iframe-secret"></div>'
    const shadow = doc.getElementById('host')!.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<button aria-labelledby="s" aria-label="确认">x</button><slot id="s"></slot>'
    const { yaml } = buildA11yTree(doc.body)
    expect(yaml).not.toContain('iframe-secret')
    expect(yaml).toMatch(/button #\d+ "确认"/)
    expect(yaml).toMatch(/textbox #\d+ \[value=\\"\[已脱敏\]\\"\]/)
  })

  it('复现：以敏感 select 或其 option 作为 buildA11yTree / searchA11yTree 的根 —— 不输出选项原文', () => {
    const root = setupRoot(
      '<select id="s" autocomplete="cc-exp-month"><optgroup id="g" label="上半年"><option selected>05-secret</option><option>06</option></optgroup></select>'
    )
    const select = root.querySelector('#s')!
    expect(buildA11yTree(select).yaml).not.toContain('05-secret')
    expect(buildA11yTree(root.querySelector('#g')!).yaml).not.toContain('05-secret')
    expect(searchA11yTree('05', select).text).not.toContain('05-secret')
  })

  it('复现：带手型光标的敏感 select 无名称，option 带 title —— title 兜底不读取选项', () => {
    const root = setupRoot(
      '<select autocomplete="cc-exp-month" style="cursor:pointer"><option title="title-secret" selected>05</option></select><span tabindex="0" style="cursor:pointer"><i title="图标说明"></i></span>'
    )
    const { yaml } = buildA11yTree(root)
    expect(yaml).not.toContain('title-secret')
    expect(yaml).toContain('"图标说明"')
  })

  it('复现：searchA11yTree 搜索敏感输入框 —— 命中结果不含敏感原值', () => {
    const root = setupRoot('<label for="f">登录密码</label><input id="f" type="password" value="search-secret">')
    const result = searchA11yTree('登录密码', root)
    expect(result.text).not.toContain('search-secret')
    expect(result.text).toContain('[已脱敏]')
  })
})
