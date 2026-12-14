import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { buildA11yTree } from '../../../page-tools/a11y/build'
import { ElementRefAllocator } from '../../../page-tools/a11y/ref-allocator'

function setupRoot(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html.trim()
  document.body.appendChild(root)
  return root
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('buildA11yTree - 可操作元素默认保留 id', () => {
  it('可操作元素有 id 时，默认输出 id token，无需 exposedAttributes', () => {
    const root = setupRoot(`<button id="submit-btn">提交</button>`)
    const { yaml, refMap } = buildA11yTree(root)
    const btn = root.querySelector('#submit-btn') as HTMLElement

    expect(Array.from(refMap.values())).toContain(btn)
    // serializeVNode 会把 token 内的 " 转义为 \"
    expect(yaml).toMatch(/button #\d+.*\[.*id=\\"submit-btn\\".*\]/)
  })

  it('静态（不可操作）元素即使有 id，也不输出 id token', () => {
    const root = setupRoot(`<div id="static-panel">纯展示文案</div>`)
    const { yaml, refMap } = buildA11yTree(root)
    const panel = root.querySelector('#static-panel') as HTMLElement

    expect(Array.from(refMap.values())).not.toContain(panel)
    expect(yaml).not.toMatch(/id=\\"static-panel\\"/)
  })

  it('可操作元素无 id 时不输出空 id token', () => {
    const root = setupRoot(`<button>无 id 按钮</button>`)
    const { yaml } = buildA11yTree(root)
    expect(yaml).toMatch(/button #\d+/)
    expect(yaml).not.toMatch(/id=\\"/)
  })

  it('exposedAttributes 已包含 id 时不重复输出', () => {
    const root = setupRoot(`<button id="dup-btn">按钮</button>`)
    const { yaml } = buildA11yTree(root, { exposedAttributes: ['id'] })
    const matches = yaml.match(/id=\\"dup-btn\\"/g) ?? []
    expect(matches).toHaveLength(1)
  })
})

describe('buildA11yTree - 白名单/黑名单', () => {
  it('黑名单：Element 引用会排除该元素及其子树', () => {
    const root = setupRoot(`
      <button id="keep">保留</button>
      <div id="excluded"><button id="child">子按钮</button></div>
    `)
    const excluded = root.querySelector('#excluded') as Element
    const { yaml } = buildA11yTree(root, { blacklist: [excluded] })
    expect(yaml).toContain('保留')
    expect(yaml).not.toContain('子按钮')
  })

  it('黑名单：CSS 选择器字符串（含属性选择器）动态解析排除元素', () => {
    const root = setupRoot(`
      <button data-track="pixel">追踪像素按钮</button>
      <button>正常按钮</button>
    `)
    const { yaml } = buildA11yTree(root, { blacklist: ['[data-track="pixel"]'] })
    expect(yaml).not.toContain('追踪像素按钮')
    expect(yaml).toContain('正常按钮')
  })

  it('白名单：Element 引用强制分配 ref（即使原本不是交互元素）', () => {
    const root = setupRoot(`<div id="card">自定义卡片</div>`)
    const card = root.querySelector('#card') as Element
    const { refMap } = buildA11yTree(root, { whitelist: [card] })
    expect(Array.from(refMap.values())).toContain(card)
  })

  it('白名单：CSS 选择器字符串强制分配 ref', () => {
    const root = setupRoot(`<div class="custom-clickable-card">卡片内容</div>`)
    const { yaml, refMap } = buildA11yTree(root, { whitelist: ['.custom-clickable-card'] })
    expect(refMap.size).toBeGreaterThan(0)
    expect(yaml).toMatch(/#\d+.*"卡片内容"/)
  })

  it('白名单与黑名单混合使用：分别生效且不互相影响', () => {
    const root = setupRoot(`
      <div id="whitelisted">白名单卡片</div>
      <button id="blacklisted">黑名单按钮</button>
    `)
    const whitelisted = root.querySelector('#whitelisted') as Element
    const blacklisted = root.querySelector('#blacklisted') as Element
    const { yaml, refMap } = buildA11yTree(root, { whitelist: [whitelisted], blacklist: [blacklisted] })
    expect(Array.from(refMap.values())).toContain(whitelisted)
    expect(yaml).not.toContain('黑名单按钮')
  })
})

describe('buildA11yTree - 黑名单元素的文字不进入其他节点的名称', () => {
  const blacklist = ['.track']

  it('复现：按钮内的埋点编号命中黑名单仍出现在按钮名称里 —— 前置：button 内含 .track 子元素；步骤：blacklist 传 .track 生成快照；期望：按钮名称只有「保存」', () => {
    const root = setupRoot(`<button>保存<span class="track">埋点编号 X9</span></button>`)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+ "保存"$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：关联 label 与 aria-labelledby 引用的元素内含黑名单子元素 —— 期望：输入框与按钮的名称不含黑名单文字', () => {
    const root = setupRoot(`
      <label for="user">用户名<span class="track">X9</span></label><input id="user">
      <div id="lbl">提交订单<span class="track">X9</span></div><button aria-labelledby="lbl">提交</button>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- generic #\d+ "用户名"$/m)
    expect(yaml).toMatch(/- textbox #\d+ \[id=\\"user\\"\] "用户名"$/m)
    expect(yaml).toMatch(/- button #\d+ "提交订单"$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：关联 label 内含密码框时改用文字收集取名，黑名单文字进入输入框名称 —— 期望：名称只有「用户名」', () => {
    const root = setupRoot(`<label for="u">用户名<span class="track">X9</span><input type="password"></label><input id="u">`)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- textbox #\d+ \[id=\\"u\\"\] "用户名"$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：可点击容器按文字兜底取名时收入黑名单文字 —— 前置：tabindex + cursor:pointer 的 div；期望：名称只有「打开」', () => {
    const root = setupRoot(`<div tabindex="0" style="cursor: pointer">打开<span class="track">X9</span></div>`)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/#\d+.*"打开"$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：按钮与 tab 的内容全部命中黑名单时，兜底把黑名单文字和 title 当作名称 —— 期望：名称为空', () => {
    const root = setupRoot(`
      <button id="text-only"><span class="track">X9</span></button>
      <button id="title-only"><span class="track" title="埋点 X9"></span></button>
      <div role="tab"><span class="track">X9</span></div>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+ \[id=\\"text-only\\"\]$/m)
    expect(yaml).toMatch(/- button #\d+ \[id=\\"title-only\\"\]$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：序列化时静态文字上提与整段折叠收入黑名单文字 —— 期望：父节点与段落名称不含黑名单文字', () => {
    const root = setupRoot(`
      <div><button>确定</button><p>说明<span class="track">X9</span></p></div>
      <p id="note">备注<span class="track">X9</span><em>补充</em></p>
    `)
    const { yaml } = buildA11yTree(root, { blacklist, pruneUnnamed: false })
    expect(yaml).toMatch(/- generic "说明"$/m)
    expect(yaml).toMatch(/- paragraph "备注 补充"$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：aria-labelledby 同时引用黑名单元素与密码框时，黑名单元素的文字没有计入 —— 期望：与不引用密码框时一样，计入被引用元素的文字，跳过其中的黑名单子元素', () => {
    const root = setupRoot(`
      <div id="ref" class="track">提交 <b>订单</b><i class="track">X9</i></div>
      <input id="secret" type="password">
      <button id="with-secret" aria-labelledby="ref secret">确定</button>
      <button id="without-secret" aria-labelledby="ref">确定</button>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+ \[id=\\"with-secret\\"\] "提交 订单"$/m)
    expect(yaml).toMatch(/- button #\d+ \[id=\\"without-secret\\"\] "提交 订单"$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：关联 label 位于黑名单元素内仍作为输入框名称 —— 前置：label 的祖先命中黑名单，含或不含密码框；期望：输入框没有名称', () => {
    const root = setupRoot(`
      <div class="track"><label for="plain">埋点 X9</label></div><input id="plain">
      <div class="track"><label for="tainted">埋点 X9<input type="password"></label></div><input id="tainted">
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- textbox #\d+ \[id=\\"plain\\"\]$/m)
    expect(yaml).toMatch(/- textbox #\d+ \[id=\\"tainted\\"\]$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：label 分配到 shadow root 中黑名单元素内的 slot，仍作为输入框名称 —— 期望：输入框没有名称', () => {
    const root = setupRoot(`<x-host><label for="u">埋点 X9</label></x-host><input id="u">`)
    root.querySelector('x-host')!.attachShadow({ mode: 'open' }).innerHTML = '<div class="track"><slot></slot></div>'
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- textbox #\d+ \[id=\\"u\\"\]$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：aria-owns 引用黑名单元素内的元素，其文字进入名称 —— 前置：被引用元素在按钮外或按钮内；期望：名称只有按钮自身文字', () => {
    const root = setupRoot(`
      <div class="track"><span id="outside">埋点 X9</span></div>
      <div role="button" tabindex="0" id="owns-outside" aria-owns="outside">打开</div>
      <button id="owns-inside" aria-owns="inside">保存 <span class="track"><span id="inside">埋点 X9</span></span></button>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/#\d+ \[id=\\"owns-outside\\"\] "打开"$/m)
    expect(yaml).toMatch(/- button #\d+ \[id=\\"owns-inside\\"\] "保存"$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：子元素分配到 shadow root 中黑名单元素内的 slot，其 title 仍作为按钮名称 —— 期望：按钮没有名称', () => {
    const root = setupRoot(`<x-host role="button" tabindex="0"><span title="埋点 X9"></span></x-host>`)
    root.querySelector('x-host')!.attachShadow({ mode: 'open' }).innerHTML = '<div class="track"><slot></slot></div>'
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+$/m)
    expect(yaml).not.toContain('X9')
  })

  it('复现：子元素分配到 shadow root 中黑名单元素内的 slot，其文字仍作为按钮名称 —— 期望：按钮没有名称', () => {
    const root = setupRoot(`<x-host role="button" tabindex="0"><span>埋点 X9</span></x-host>`)
    root.querySelector('x-host')!.attachShadow({ mode: 'open' }).innerHTML = '<div class="track"><slot></slot></div>'
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+$/m)
    expect(yaml).not.toContain('X9')
  })

  it('aria-labelledby 直接引用分配到黑名单元素内 slot 的元素时，其文字照常计入', () => {
    const root = setupRoot(`<x-host><span id="ref"><i>草稿</i></span></x-host><button aria-labelledby="ref"></button>`)
    root.querySelector('x-host')!.attachShadow({ mode: 'open' }).innerHTML = '<div class="track"><slot></slot></div>'
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+ "草稿"$/m)
  })

  it('复现：名称取下拉框的选中项时，选中项位于黑名单元素内仍计入名称 —— 前置：选中项在黑名单 optgroup、listbox 内的黑名单容器、aria-owns 引用的黑名单弹层内；期望：名称不含选中项文字', () => {
    const root = setupRoot(`
      <select id="native"><optgroup class="track" label="g"><option selected>埋点 X9</option></optgroup><option>其他</option></select>
      <button id="by-native" aria-labelledby="native">确定</button>
      <label for="embedded">城市 <select><optgroup class="track" label="g"><option selected>埋点 X9</option></optgroup></select></label>
      <input id="embedded">
      <div role="listbox" id="aria"><div class="track"><div role="option" aria-selected="true">埋点 X9</div></div></div>
      <button id="by-aria" aria-labelledby="aria">确定</button>
      <div role="combobox" id="combo" aria-owns="popup"></div>
      <div class="track"><div id="popup"><div aria-selected="true">埋点 X9</div></div></div>
      <button id="by-combo" aria-labelledby="combo">确定</button>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+ \[id=\\"by-native\\"\] "确定"$/m)
    expect(yaml).toMatch(/- textbox #\d+ \[id=\\"embedded\\"\] "城市"$/m)
    expect(yaml).toMatch(/- button #\d+ \[id=\\"by-aria\\"\] "确定"$/m)
    expect(yaml).toMatch(/- button #\d+ \[id=\\"by-combo\\"\] "确定"$/m)
    expect(yaml.split('\n').filter((line) => / "[^"]*X9[^"]*"$/.test(line))).toEqual([])
  })

  it('aria-labelledby 直接引用位于黑名单元素内的下拉框或选项分组时，其中的选中项照常计入', () => {
    const root = setupRoot(`
      <div role="listbox"><div class="track"><div id="group"><span role="option" aria-selected="true">草稿</span></div></div></div>
      <button id="by-group" aria-labelledby="group"></button>
      <div class="track"><select id="sel"><option selected>草稿</option></select></div>
      <button id="by-select" aria-labelledby="sel"></button>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+ \[id=\\"by-group\\"\] "草稿"$/m)
    expect(yaml).toMatch(/- button #\d+ \[id=\\"by-select\\"\] "草稿"$/m)
  })

  it('aria-labelledby 直接引用黑名单元素时，其中带 id 的子元素文字照常计入，页面上无关的 aria-owns 不影响结果', () => {
    const root = setupRoot(`
      <div class="track" id="ref">草稿<b id="b1">副本</b><b id="b2">二</b></div>
      <i aria-owns="other"></i><i id="other"></i>
      <button aria-labelledby="ref"></button>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+ "草稿副本二"$/m)
  })

  it('id 以不换行空格开头的黑名单元素被 aria-labelledby 直接引用时，其子元素文字照常计入', () => {
    const root = setupRoot(`
      <div class="track" id="&nbsp;r">草稿<b>副本</b></div>
      <button aria-labelledby="&nbsp;r"></button>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+ "草稿副本"$/m)
  })

  it('黑名单元素内的 label 与 aria-owns 目标被页面上其他元素的 aria-labelledby 引用时，仍不计入名称', () => {
    const root = setupRoot(`
      <div class="track"><div id="r1"><label for="x">埋点 X9</label></div></div>
      <input id="x" title="用户名">
      <div class="track"><div id="r2"><span id="p">埋点 X9</span></div></div>
      <button id="owner" title="打开" aria-owns="p"></button>
      <i aria-labelledby="r1"></i><i aria-labelledby="r2"></i>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- textbox #\d+ \[tooltip=\\"用户名\\" id=\\"x\\"\] "用户名"$/m)
    expect(yaml).toMatch(/- button #\d+ \[tooltip=\\"打开\\" id=\\"owner\\"\] "打开"$/m)
  })

  it('子元素的 aria-labelledby 引用黑名单元素内的元素时，被引用元素的子元素文字照常计入', () => {
    const root = setupRoot(`
      <button>保存 <span aria-labelledby="ref"></span></button>
      <div class="track" id="ref">草稿 <b>副本</b></div>
    `)
    const { yaml } = buildA11yTree(root, { blacklist })
    expect(yaml).toMatch(/- button #\d+ "保存 草稿 副本"$/m)
  })

  it('不配置黑名单时名称照常包含全部子元素文字', () => {
    const root = setupRoot(`<button>保存<span class="track">埋点编号 X9</span></button>`)
    const { yaml } = buildA11yTree(root)
    expect(yaml).toMatch(/- button #\d+ "保存埋点编号 X9"/)
  })
})

describe('buildA11yTree - roles 自定义角色规则', () => {
  it('无 role 属性的 .tab-item 被识别为 tab 并出现在 YAML 输出中', () => {
    const root = setupRoot(`<div class="my-tabs"><div class="tab-item">概览</div></div>`)
    const { yaml } = buildA11yTree(root, {
      roles: [{ role: 'tab', selector: '.tab-item' }]
    })
    expect(yaml).toMatch(/-\s+tab\b.*"概览"/)
  })

  it('显式 role 不会被普通规则覆盖，force:true 时才覆盖', () => {
    const root = setupRoot(`<div class="tab-item" role="button">按钮态Tab</div>`)
    const notForced = buildA11yTree(root, { roles: [{ role: 'tab', selector: '.tab-item' }] })
    expect(notForced.yaml).toContain('button')
    expect(notForced.yaml).not.toMatch(/-\s+tab\b/)

    const forced = buildA11yTree(root, { roles: [{ role: 'tab', selector: '.tab-item', force: true }] })
    expect(forced.yaml).toMatch(/-\s+tab\b/)
  })
})

describe('buildA11yTree - states 自定义状态规则', () => {
  it('aria-disabled 的 role=button 不分配 ref', () => {
    const root = setupRoot(`<div role="button" aria-disabled="true" tabindex="0">禁用</div>`)
    const { refMap } = buildA11yTree(root)
    expect(refMap.size).toBe(0)
  })

  it('按钮组通过 class 判定 selected', () => {
    const root = setupRoot(`<div class="btn-group"><button class="btn is-checked">选中项</button></div>`)
    const { yaml } = buildA11yTree(root, {
      states: { selected: { selector: '.btn-group .btn.is-checked' } }
    })
    expect(yaml).toMatch(/\[selected\]/)
  })

  it('报错元素通过 match 函数判定 error', () => {
    const root = setupRoot(`<div class="err-text">用户名不能为空</div>`)
    const errEl = root.querySelector('.err-text') as HTMLElement
    errEl.style.color = 'rgb(245, 34, 45)'
    const { yaml } = buildA11yTree(root, {
      states: { error: { match: (e) => window.getComputedStyle(e).color === 'rgb(245, 34, 45)' } }
    })
    expect(yaml).toMatch(/\[error\]/)
  })
})

describe('buildA11yTree - 树形状选项回归（不受本次重构影响）', () => {
  it('pruneUnnamed 默认 true：无 ref 且无 name 的容器被透明穿透', () => {
    const root = setupRoot(`<div><div><button>按钮</button></div></div>`)
    const { yaml } = buildA11yTree(root)
    // 外层无意义的 generic 容器被穿透，只剩 button 一行结构
    const lines = yaml.split('\n').filter((l) => l.trim().startsWith('-'))
    expect(lines.some((l) => l.includes('button'))).toBe(true)
    expect(lines.every((l) => !l.includes('generic'))).toBe(true)
  })

  it('preserveRoles 强制保留指定角色，即使无 name 也不穿透', () => {
    const root = setupRoot(`<table><tbody><tr><td>单元格</td></tr></tbody></table>`)
    const { yaml } = buildA11yTree(root, { preserveRoles: ['table', 'row'] })
    expect(yaml).toContain('table')
    expect(yaml).toContain('row')
  })
})

/**
 * 非内容节点与 CSS 噪声过滤
 *
 * 背景（华为云控制台实测）：body 内联 iconfont `<style>@font-face { src: url(data:font/...;base64,...) }</style>`，
 * 若被 textContent / 静态上提吸进 generic name，单行可达数万 token。
 *
 * 规则：
 * - style / script / noscript / template 等不进树
 * - 文本收集跳过上述子树，禁止裸 textContent
 * - 名称若像 @font-face / data:font / 长 base64 则视为噪声丢弃
 */
describe('buildA11yTree - 非内容节点与 CSS 噪声过滤', () => {
  /** 模拟控制台 iconfont 内联样式（base64 截短但仍足够触发噪声检测） */
  const ICONFONT_STYLE = `
    @font-face {
      font-family: iconfont;
      src: url("data:font/woff2;base64,d09GMgABAAAAAAPEAAsAAAAAB/gAAAN2AAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHFQGYACDHAqDIIJ2ATYCJAMQCwoABCAFhGcHSxsBB8gehXEzfcQqKjPbRwsC1KUnyf7/2EHgrYTsFJCm8kQEY8JTYfXRWpt/xGxCOouop7eEncye2R5WCUk0kSmNBCF+oxKiaAKzwvv0p3JGCZ8FQDrGpjlobfxg8QIFqHtarSAbqFdPBbkKsDNYi/wvQQAG2cySr2/cLkH71FE8gGFqMfgC4kIxdZKpQiNvR6spFLgQONCVGmI7OsgN8iWwzf+86CBXuECiK4x9eo5fMeCpmc4GZdkWqJ+4PATkaAnogALSF+YUE+v9o6kJU+nUYJT9ppZCABcuJDTTvKqzwbZJ5ab0LvMvDwQSBcKBke8OQD6VVtCMzUFA8yoOEjobsijgqYx3AU5gLXCCkoT3kEhUXOzYYK0h7hLPja/vC9F01jQ3nQbrlumx6U66/u5LY/6+TQH9FG+VA5TjK64t/7G7/XdvDNwbOH5vU9AMK3i/4b7xggA0A8L3OYVmXTO9Np0Vqu/o64CA6pcB+56AOaB/M8ZF/49935Y+7vtAZ07XjucSD9zz3soVceepcQ+eMR7VHjGeI8JKof9h9WH76dnH4lLP42pn3Ycd2L2rxsPXs9q2eNREgQPhG7rypU6nz8Xm0P8XfQJp6lawCzj50PeTb6t/SM+zf7a7LTng0y+3p82/y/+wf79ti9c7haYiB1mLene8qxHHEtv+tP1IXK/3ulfyqil5D+sVUWTfrjZW/DPwTndjjsVIYCbEWeqWqgXs1T3lDdjUcVX9DcVhX3Vjywiv8n8uUwPgd7dLP/2gTaOb4hsoYPkXMwwFiZoaBk0rU9vKf4Gx4ZITEjBMF3yiHPjyOoTRD84HgQu/GBInYVC4iKU0SSp0THLhwEUFDNJYWW/iR0QNQnMDEjkjIPDmERJPrkHhzQulSarQCeQNDrz5hUF/4bGbSaIYU5eQyslAbRHaY8KAWSbuCy2QmXlqUhSvUJLaZBRlQcpm1yigpI856XxT4XMZstmhj6vseeR5IUazQ4d0LlhzeTQpiqzsKoI+w4clEggVDmGAaJyA2OiEBDCXzNPfV4AwyfBQSUCqkkpIsUnhiIyABFBr+gDquJB9Ug4xUeBwGAgjITI+yCrvJTwlFYJE5cMcCB2OgNUhETGJaJIYqhemN/q3twswMPbThBRKaELHsXCSeqrajePHBWE8MNvmTHQH6VaWkpupNgAAAA==") format("woff2");
    }
  `

  it(
    '场景：body 内联 iconfont <style> 含 @font-face data:font;base64（控制台实测）\n' +
      '问题：style 被当成 generic，整段 CSS/base64 进入 YAML，token 爆炸\n' +
      '期望：style 不进树；交互节点文案保留；无 @font-face / base64 / data:font',
    () => {
      const root = setupRoot(`
        <div>
          <style type="text/css">${ICONFONT_STYLE}</style>
          <a href="/console">云服务器控制台</a>
          <button type="button">包年/包月</button>
        </div>
      `)
      const { yaml, lines } = buildA11yTree(root)

      expect(yaml).not.toMatch(/@font-face/i)
      expect(yaml).not.toMatch(/base64,/i)
      expect(yaml).not.toMatch(/data:font\//i)
      expect(lines.some((l) => /link.*"云服务器控制台"/.test(l))).toBe(true)
      expect(lines.some((l) => /button.*"包年\/包月"/.test(l))).toBe(true)
    }
  )

  it(
    '场景：混合子树中 style 与面包屑/链接并列（对应日志里 generic "@font-face..." 包住整页）\n' +
      '问题：Static-Lift 把 style 文案上提到含交互子树的父 generic name\n' +
      '期望：父级不上提 CSS；面包屑链接正常；YAML 无字体噪声',
    () => {
      const root = setupRoot(`
        <div id="page-root">
          <style type="text/css">${ICONFONT_STYLE}</style>
          <span>/</span>
          <a href="/ecs">云服务器控制台</a>
          <span>/</span>
          <a href="/ecs/list">弹性云服务器</a>
          <span>购买弹性云服务器</span>
        </div>
      `)
      const { yaml, lines } = buildA11yTree(root)

      expect(yaml).not.toMatch(/@font-face/i)
      expect(yaml).not.toMatch(/base64,/i)
      expect(yaml).not.toMatch(/data:font\//i)
      // 父节点 name 不得是 CSS
      expect(lines.every((l) => !/generic\s+"@font-face/.test(l))).toBe(true)
      expect(lines.some((l) => /link.*"云服务器控制台"/.test(l))).toBe(true)
      expect(lines.some((l) => /link.*"弹性云服务器"/.test(l))).toBe(true)
      expect(yaml).toContain('购买弹性云服务器')
    }
  )

  it(
    '场景：<script> 内含业务字符串\n' +
      '问题：script 文本若被收集，会污染 name 且泄露无用源码\n' +
      '期望：script 不进树，YAML 不含脚本内字符串',
    () => {
      const root = setupRoot(`
        <div>
          <script>window.__SECRET_MARKER__ = "should-not-appear-in-a11y"</script>
          <button type="button">提交</button>
        </div>
      `)
      const { yaml, lines } = buildA11yTree(root)

      expect(yaml).not.toContain('should-not-appear-in-a11y')
      expect(yaml).not.toContain('__SECRET_MARKER__')
      expect(lines.some((l) => /button.*"提交"/.test(l))).toBe(true)
    }
  )

  it(
    '场景：<noscript> 降级文案与可见按钮并存\n' +
      '问题：noscript 内容对开启 JS 的 Agent 无意义，却可能被 textContent 吸收\n' +
      '期望：noscript 不进树；按钮文案保留',
    () => {
      const root = setupRoot(`
        <div>
          <noscript>请启用 JavaScript 以使用控制台</noscript>
          <button type="button">立即购买</button>
        </div>
      `)
      const { yaml, lines } = buildA11yTree(root)

      expect(yaml).not.toContain('请启用 JavaScript')
      expect(lines.some((l) => /button.*"立即购买"/.test(l))).toBe(true)
    }
  )

  it(
    '场景：<template> 内含未激活的 DOM 文案\n' +
      '问题：template 内容默认不可见，不应出现在 a11y YAML\n' +
      '期望：template 内文案不出现；页面真实按钮保留',
    () => {
      const root = setupRoot(`
        <div>
          <template><span>模板内隐藏文案-TEMPLATE_MARKER</span></template>
          <button type="button">自定义购买</button>
        </div>
      `)
      const { yaml, lines } = buildA11yTree(root)

      expect(yaml).not.toContain('TEMPLATE_MARKER')
      expect(lines.some((l) => /button.*"自定义购买"/.test(l))).toBe(true)
    }
  )

  it(
    '场景：纯静态折叠时父节点 textContent 含 style（无交互子树）\n' +
      '问题：规则 1 折叠兜底若用裸 textContent，仍会把 @font-face 拼进父 name\n' +
      '期望：折叠后的 option/generic 名称不含 CSS 噪声，只保留可见文案',
    () => {
      const root = setupRoot(`
        <div role="option">
          <style type="text/css">${ICONFONT_STYLE}</style>
          <span>可用区</span>
          <span>随机分配</span>
        </div>
      `)
      const { yaml, lines } = buildA11yTree(root)
      const contentLines = lines.filter((l) => l.trim().startsWith('-'))

      expect(yaml).not.toMatch(/@font-face/i)
      expect(yaml).not.toMatch(/base64,/i)
      expect(contentLines.some((l) => l.includes('可用区'))).toBe(true)
      expect(contentLines.some((l) => l.includes('随机分配'))).toBe(true)
    }
  )
})

/**
 * 父子文字去重与折叠（Static-Lift + Interactive-Keep）
 *
 * 背景（华为云控制台 ECS 快速购买页实测）：
 * AccName 会把 button/link 等子节点文案汇总进 row/cell/generic 父节点，
 * YAML 出现大量「父 name ≈ 全部子文案拼接」的重复，浪费 LLM token。
 *
 * 规则：
 * 1. 子树全静态 → 折叠为一行，文字留在父节点
 * 2. 混合子树 → 静态文案上提到父 name（成功才省略静态子）；交互分支保留；
 *    禁止吸收交互文案；上提失败则静态子独立输出（文字不丢弃）
 */
describe('buildA11yTree - 父子文字去重与折叠', () => {
  it(
    '场景：混合子树——静态标签 + 多个按钮（计费模式）\n' +
      '问题：AccName 汇总成 row/cell "计费模式 包年/包月 按需计费"，与子 button 重复\n' +
      '期望：静态文案上提到 cell，交互按钮保留为子节点：\n' +
      '  - cell "计费模式"\n' +
      '    - button "包年/包月"\n' +
      '    - button "按需计费"',
    () => {
      const root = setupRoot(`
        <div role="row">
          <div role="cell">
            <span>计费模式</span>
            <button type="button">包年/包月</button>
            <button type="button">按需计费</button>
          </div>
        </div>
      `)
      const { yaml, lines } = buildA11yTree(root)

      expect(yaml.split('包年/包月').length - 1).toBe(1)
      expect(yaml.split('按需计费').length - 1).toBe(1)
      expect(yaml.split('计费模式').length - 1).toBe(1)
      expect(yaml).not.toMatch(/"计费模式\s*包年\/包月\s*按需计费"/)
      expect(lines.some((l) => /cell\s+"计费模式"/.test(l))).toBe(true)
      expect(lines.some((l) => /button.*"包年\/包月"/.test(l))).toBe(true)
      expect(lines.some((l) => /button.*"按需计费"/.test(l))).toBe(true)
      // 静态 span 已上提，不应再单独输出一层 generic "计费模式"
      expect(lines.filter((l) => /"计费模式"/.test(l))).toHaveLength(1)
    }
  )

  it(
    '场景：纯文字节点 + 多个按钮\n' +
      '问题：丢失文字节点\n' +
      '期望：文字节点上提到 cell，交互按钮保留为子节点：\n' +
      '  - cell "计费模式"\n' +
      '    - button "包年/包月"\n' +
      '    - button "按需计费"',
    () => {
      const root = setupRoot(`
        <div role="row">
          <div role="cell">
            计费模式
            <button type="button">包年/包月</button>
            <button type="button">按需计费</button>
          </div>
        </div>
      `)
      const { yaml, lines } = buildA11yTree(root)

      // 保字：裸文本「计费模式」不得丢失
      expect(yaml.split('计费模式').length - 1).toBe(1)
      expect(yaml.split('包年/包月').length - 1).toBe(1)
      expect(yaml.split('按需计费').length - 1).toBe(1)
      expect(yaml).not.toMatch(/"计费模式\s*包年\/包月\s*按需计费"/)
      expect(lines.some((l) => /cell\s+"计费模式"/.test(l))).toBe(true)
      expect(lines.some((l) => /button.*"包年\/包月"/.test(l))).toBe(true)
      expect(lines.some((l) => /button.*"按需计费"/.test(l))).toBe(true)
      expect(lines.filter((l) => /"计费模式"/.test(l))).toHaveLength(1)
    }
  )

  it(
    '场景：可交互按钮外包一层同文案的布局容器（如顶栏「打开服务列表」）\n' +
      '问题：修复前输出两层同名节点浪费 token：\n' +
      '  - generic "打开服务列表"\n' +
      '    - button "打开服务列表"\n' +
      '期望：无静态兄弟可上提时父容器穿透，只保留一行 button（文字不丢）',
    () => {
      const root = setupRoot(`
        <div>
          <button type="button" title="打开服务列表">打开服务列表</button>
        </div>
      `)
      const { lines } = buildA11yTree(root)
      const contentLines = lines.filter((l) => l.trim().startsWith('-'))

      expect(contentLines).toHaveLength(1)
      expect(contentLines[0]).toMatch(/button.*"打开服务列表"/)
      expect(yamlHasDuplicateAccessibleName(lines, '打开服务列表')).toBe(false)
    }
  )

  it(
    '场景：纯展示信息的嵌套 option/region/span（如「其他配置 → 可用区 : 随机分配」）\n' +
      '问题：修复前层层重复同一语义：\n' +
      '  - option "可用区 : 随机分配"\n' +
      '    - region "可用区: 随机分配"\n' +
      '      - generic "可用区"\n' +
      '期望：子树无可交互节点时折叠为一行，文字只留在父 option 上',
    () => {
      const root = setupRoot(`
        <div role="option">
          <div role="region" aria-label="可用区: 随机分配">
            <span>可用区</span>
            <span>随机分配</span>
          </div>
        </div>
      `)
      const { lines } = buildA11yTree(root)
      const contentLines = lines.filter((l) => l.trim().startsWith('-'))

      expect(contentLines).toHaveLength(1)
      expect(contentLines[0]).toMatch(/option/)
      expect(contentLines[0]).toMatch(/可用区/)
      expect(contentLines[0]).toMatch(/随机分配/)
      expect(contentLines.some((l) => l.includes('region'))).toBe(false)
    }
  )

  it(
    '场景：带 aria-label 的 region 内仅含交互控件（如「基础配置」）\n' +
      '问题：若父节点吸收子按钮文案，会变成 "基础配置 包年/包月"\n' +
      '期望：父保留 aria-label，子 button 独立保留文案',
    () => {
      const root = setupRoot(`
        <section aria-label="基础配置">
          <button type="button">包年/包月</button>
        </section>
      `)
      const { yaml, lines } = buildA11yTree(root)

      expect(lines.some((l) => /region.*"基础配置"/.test(l))).toBe(true)
      expect(lines.some((l) => /button.*"包年\/包月"/.test(l))).toBe(true)
      expect(yaml).not.toMatch(/"基础配置\s*包年\/包月"/)
    }
  )

  it(
    '场景：aria-label 与额外静态说明并存（声明名 ≠ 说明文案）\n' +
      '问题：若因有 aria-label 而丢弃说明 span，AI 会丢失业务提示\n' +
      '期望：region 保留「基础配置」，说明「以下选项创建后不可更改」仍作为子节点输出，按钮独立',
    () => {
      const root = setupRoot(`
        <section aria-label="基础配置">
          <span>以下选项创建后不可更改</span>
          <button type="button">包年/包月</button>
        </section>
      `)
      const { yaml, lines } = buildA11yTree(root)

      expect(lines.some((l) => /region.*"基础配置"/.test(l))).toBe(true)
      expect(lines.some((l) => l.includes('以下选项创建后不可更改'))).toBe(true)
      expect(lines.some((l) => /button.*"包年\/包月"/.test(l))).toBe(true)
      expect(yaml).not.toMatch(/"基础配置\s*以下选项/)
      expect(yaml).not.toMatch(/"基础配置\s*包年\/包月"/)
    }
  )

  it(
    '场景：可点击父容器内再嵌套可点击子节点（如用户头像菜单 GT-zzcr）\n' +
      '问题：修复前父子同名：\n' +
      '  - generic #15 [cursor=pointer] "GT-zzcr"\n' +
      '    - menuitem #16 "GT-zzcr"\n' +
      '期望：父节点可保留 ref，但不输出从子节点吸收的同名文案；「GT-zzcr」只出现在子交互节点上',
    () => {
      const root = setupRoot(`
        <div id="user-menu">
          <button type="button">GT-zzcr</button>
        </div>
      `)
      const userMenu = root.querySelector('#user-menu') as Element
      const { lines } = buildA11yTree(root, { whitelist: [userMenu] })
      const namedLines = lines.filter((l) => /"GT-zzcr"/.test(l))

      expect(namedLines).toHaveLength(1)
      expect(namedLines[0]).toMatch(/button.*"GT-zzcr"/)
      const parentWithRef = lines.find((l) => /^\s*- generic #\d+/.test(l))
      expect(parentWithRef).toBeTruthy()
      expect(parentWithRef!).not.toMatch(/"GT-zzcr"/)
    }
  )

  it(
    '场景：混合子树——标签 + combobox + 说明 + 链接（区域行）\n' +
      '问题：cell AccName 把交互文案也拼进长 name，与子节点重复且浪费 token\n' +
      '期望：静态文案全部上提到 cell（文字不丢），交互节点保留为子级：\n' +
      '  - cell "区域 云服务器创建后无法更改区域。"\n' +
      '    - combobox "华北-北京四"\n' +
      '    - link "如何选择区域"',
    () => {
      const root = setupRoot(`
        <div role="row">
          <div role="cell">
            <span>区域</span>
            <div role="combobox" tabindex="0" aria-label="华北-北京四">华北-北京四</div>
            <span>云服务器创建后无法更改区域。</span>
            <a href="/help">如何选择区域</a>
          </div>
        </div>
      `)
      const { yaml, lines } = buildA11yTree(root)

      // 保字：两段静态文案都必须出现
      expect(yaml).toContain('区域')
      expect(yaml).toContain('云服务器创建后无法更改区域。')
      expect(lines.some((l) => /combobox.*"华北-北京四"/.test(l))).toBe(true)
      expect(lines.some((l) => /link.*"如何选择区域"/.test(l))).toBe(true)
      // 上提后挂在 cell 上，且不得吸收交互文案
      expect(lines.some((l) => /cell\s+"区域\s+云服务器创建后无法更改区域。"/.test(l))).toBe(true)
      expect(yaml).not.toMatch(/cell\s+"[^"]*华北-北京四[^"]*"/)
      expect(yaml).not.toMatch(/cell\s+"[^"]*如何选择区域[^"]*"/)
    }
  )
})

/**
 * 通用 cursor:pointer 可点击元素识别
 *
 * 背景（华为云控制台实测）：Angular/自定义组件中大量「无 role、无 tabindex、仅靠 (click) 绑定」的
 * 可点击卡片（如 <div id="resource-card" class="card-wrapper">），此前因 role=generic 被漏判为不可交互。
 *
 * 规则（对齐 browser-use 等业界 DOM 提取器）：cursor:pointer 是可点击性的通用兜底信号；
 * 但 CSS cursor 会向子孙继承，故以「自身声明指针手势」（元素为 pointer 且父级非 pointer）
 * 定位真正的可点击边界元素，避免容器把 ref 传染给全部子孙。
 */
describe('buildA11yTree - 通用 cursor:pointer 可点击元素识别', () => {
  it(
    '场景：无 role / 无 tabindex 的自定义可点击卡片（cursor:pointer）\n' +
      '问题：role=generic 被漏判为不可交互，卡片拿不到 ref\n' +
      '期望：卡片自身分配 ref，且带 cursor=pointer token 与内容名',
    () => {
      const root = setupRoot(`
        <div class="card-list">
          <div id="resource-card" class="card-wrapper">
            <span class="image-ECS"></span>
            <div class="info">
              <div class="info-title">弹性云服务器 ECS</div>
              <div class="info-content">
                <span class="instance-number">1</span>
                <span class="service-name">云服务器</span>
              </div>
            </div>
          </div>
        </div>
      `)
      const card = root.querySelector('#resource-card') as HTMLElement
      card.style.cursor = 'pointer'

      const { yaml, refMap } = buildA11yTree(root)

      expect(Array.from(refMap.values())).toContain(card)
      expect(yaml).toMatch(/#\d+.*cursor=pointer.*"[^"]*弹性云服务器 ECS[^"]*"/)
    }
  )

  it(
    '场景：可点击卡片内部子孙继承 cursor:pointer\n' +
      '问题：若仅凭 computed cursor 判定，父容器可点击性会传染给全部子孙，产生大量误报 ref\n' +
      '期望：只有自身声明 pointer 的卡片拿到 ref，仅继承 pointer 的内部子节点不再各自分配 ref',
    () => {
      const root = setupRoot(`
        <div class="card-list">
          <div id="resource-card" class="card-wrapper">
            <div id="inner-info" class="info">
              <div class="info-title">弹性云服务器 ECS</div>
            </div>
          </div>
        </div>
      `)
      const card = root.querySelector('#resource-card') as HTMLElement
      const inner = root.querySelector('#inner-info') as HTMLElement
      // 卡片与子节点的 computed cursor 都是 pointer（模拟继承），但只有卡片是"自身声明"边界
      card.style.cursor = 'pointer'
      inner.style.cursor = 'pointer'

      const { refMap } = buildA11yTree(root)
      const refElements = Array.from(refMap.values())

      expect(refElements).toContain(card)
      expect(refElements).not.toContain(inner)
    }
  )

  it(
    '场景：无 name 的 tp-icon.common-icon 箭头图标（父级 cursor=auto，自身 cursor=pointer）\n' +
      '问题：虽是真正可点击边界，但因 role=generic 且无 name 被漏判\n' +
      '期望：tp-icon 分配 ref，并通过 exposedAttributes 输出 data-qa-id token',
    () => {
      const root = setupRoot(`
        <div class="ti-container-head">
          <span class="suite-icon-container">
            <span>
              <tp-icon class="common-icon" data-qa-id="ecm.ecs-dashboard.b" id="arrow-icon">
                <svg><path d="M15 11"/></svg>
              </tp-icon>
            </span>
          </span>
        </div>
      `)
      const icon = root.querySelector('#arrow-icon') as HTMLElement
      icon.style.cursor = 'pointer'

      const { yaml, refMap } = buildA11yTree(root, {
        roles: [{ role: 'button', selector: 'tp-icon.common-icon' }],
        exposedAttributes: ['data-qa-id']
      })

      expect(Array.from(refMap.values())).toContain(icon)
      expect(yaml).toMatch(/button #\d+.*cursor=pointer.*data-qa-id=.*ecm\.ecs-dashboard\.b/)
    }
  )

  it('场景：普通静态 generic 容器（无 cursor:pointer）\n' + '期望：不因本次改动误判为可交互（无 ref）', () => {
    const root = setupRoot(`
        <div class="plain-card">
          <div class="title">纯展示卡片</div>
        </div>
      `)
    const plain = root.querySelector('.plain-card') as HTMLElement

    const { refMap } = buildA11yTree(root)
    expect(Array.from(refMap.values())).not.toContain(plain)
  })

  it(
    '场景（华为云控制台实测）：卡片的 cursor:pointer 定义在 :hover 伪类上\n' +
      '问题：静止态 getComputedStyle 读到 auto，仅凭 computed cursor 会漏判这类可点击卡片\n' +
      '期望：扫描样式表识别 :hover 手势，卡片自身分配 ref；仅继承的子孙不分配',
    () => {
      const root = setupRoot(`
        <style>
          .container-wrapper .shadow:hover { cursor: pointer; }
        </style>
        <div class="container-wrapper">
          <div id="resource-card" class="shadow card-wrapper">
            <span class="mr20 image-ECS"></span>
            <div class="info">
              <div class="info-title">弹性云服务器 ECS</div>
              <div class="info-content">
                <span class="instance-number">1</span>
                <span class="service-name">云服务器</span>
              </div>
            </div>
          </div>
        </div>
      `)
      const card = root.querySelector('#resource-card') as HTMLElement
      const info = root.querySelector('.info') as HTMLElement

      const { yaml, refMap } = buildA11yTree(root)
      const refElements = Array.from(refMap.values())

      expect(refElements).toContain(card)
      expect(refElements).not.toContain(info)
      expect(yaml).toMatch(/#\d+.*"[^"]*弹性云服务器 ECS[^"]*"/)
    }
  )

  it('场景：:focus 伪类下声明 cursor:pointer\n' + '期望：同样识别为可点击（覆盖 focus/active 等交互态手势）', () => {
    const root = setupRoot(`
        <style>
          .focusable-tile:focus { cursor: pointer; }
        </style>
        <div class="focusable-tile">可聚焦磁贴</div>
      `)
    const tile = root.querySelector('.focusable-tile') as HTMLElement

    const { refMap } = buildA11yTree(root)
    expect(Array.from(refMap.values())).toContain(tile)
  })
})

describe('buildA11yTree - contenteditable 编辑宿主分配 ref', () => {
  it('复现：div[contenteditable] 在 browserState 中无 ref，fill 无法寻址 —— 前置无 role 的富文本框；步骤 buildA11yTree；期望 textbox + ref + contenteditable token', () => {
    const root = setupRoot(`<div id="editor" contenteditable="true">正文草稿</div>`)
    const editor = root.querySelector('#editor') as HTMLElement
    const { yaml, refMap } = buildA11yTree(root)

    expect(Array.from(refMap.values())).toContain(editor)
    expect(yaml).toMatch(/textbox #\d+/)
    expect(yaml).toMatch(/contenteditable/)
    expect(yaml).toMatch(/value=\\"正文草稿\\"/)
  })

  it('空编辑宿主仍分配 ref，便于向空白富文本框 fill', () => {
    const root = setupRoot(`<div id="empty-editor" contenteditable="true"></div>`)
    const editor = root.querySelector('#empty-editor') as HTMLElement
    const { yaml, refMap } = buildA11yTree(root)

    expect(Array.from(refMap.values())).toContain(editor)
    expect(yaml).toMatch(/textbox #\d+/)
  })

  it('只给编辑宿主分配 ref，继承可编辑的内部 p/span 不各自占 ref', () => {
    const root = setupRoot(`
      <div id="host" contenteditable="true">
        <p id="para">段落</p>
        <span id="inner">片段</span>
      </div>
    `)
    const host = root.querySelector('#host') as HTMLElement
    const para = root.querySelector('#para') as HTMLElement
    const inner = root.querySelector('#inner') as HTMLElement
    const { refMap } = buildA11yTree(root)
    const values = Array.from(refMap.values())

    expect(values).toContain(host)
    expect(values).not.toContain(para)
    expect(values).not.toContain(inner)
  })

  it('contenteditable=false 不因可编辑性获得 ref', () => {
    const root = setupRoot(`<div id="locked" contenteditable="false">只读块</div>`)
    const locked = root.querySelector('#locked') as HTMLElement
    const { refMap } = buildA11yTree(root)
    expect(Array.from(refMap.values())).not.toContain(locked)
  })

  it('plaintext-only 编辑宿主同样分配 ref', () => {
    const root = setupRoot(`<div id="plain" contenteditable="plaintext-only">纯文本</div>`)
    const plain = root.querySelector('#plain') as HTMLElement
    const { yaml, refMap } = buildA11yTree(root)
    expect(Array.from(refMap.values())).toContain(plain)
    expect(yaml).toMatch(/contenteditable=plaintext-only/)
  })

  it('显式 role 保留，但仍分配 ref 并标记 contenteditable', () => {
    const root = setupRoot(`<div id="combo" role="combobox" contenteditable="true">可搜</div>`)
    const combo = root.querySelector('#combo') as HTMLElement
    const { yaml, refMap } = buildA11yTree(root)
    expect(Array.from(refMap.values())).toContain(combo)
    expect(yaml).toMatch(/combobox #\d+/)
    expect(yaml).toMatch(/contenteditable/)
  })

  it('aria-disabled 的编辑宿主不分配 ref', () => {
    const root = setupRoot(`<div id="off" contenteditable="true" aria-disabled="true">禁用编辑</div>`)
    const off = root.querySelector('#off') as HTMLElement
    const { refMap } = buildA11yTree(root)
    expect(Array.from(refMap.values())).not.toContain(off)
  })

  it('复现：aria-disabled 编辑宿主带 title 时仍被 tooltip 分支分配 ref —— 前置 contenteditable + aria-disabled + title；步骤 buildA11yTree；期望不进 refMap', () => {
    const root = setupRoot(
      `<div id="locked-tip" contenteditable="true" aria-disabled="true" title="已锁定">禁用编辑</div>`,
    )
    const locked = root.querySelector('#locked-tip') as HTMLElement
    const { refMap } = buildA11yTree(root)
    expect(Array.from(refMap.values())).not.toContain(locked)
  })
})

describe('buildA11yTree - ElementRefAllocator 稳定元素编号绑定', () => {
  it('复现：页面顶部插入新元素后下方所有元素编号全部 +1 —— 传入同一 ElementRefAllocator 时，既有元素 #ref 保持不变，新增元素分配递增新 #ref', () => {
    const allocator = new ElementRefAllocator()
    const root = setupRoot(`
      <button id="btn-0">product-0 包年包月</button>
      <button id="btn-1">product-1 包年包月</button>
      <button id="btn-2">product-2 包年包月</button>
    `)

    const first = buildA11yTree(root, { refAllocator: allocator })
    expect(first.lines).toEqual([
      '- button #0 [id=\\"btn-0\\"] "product-0 包年包月"',
      '- button #1 [id=\\"btn-1\\"] "product-1 包年包月"',
      '- button #2 [id=\\"btn-2\\"] "product-2 包年包月"',
    ])

    // 在第一个节点前插入新按钮
    const prepended = document.createElement('button')
    prepended.id = 'filter-tag'
    prepended.textContent = '筛选标签-A'
    root.insertBefore(prepended, root.firstChild)

    const second = buildA11yTree(root, { refAllocator: allocator })
    expect(second.lines).toEqual([
      '- button #3 [id=\\"filter-tag\\"] "筛选标签-A"',
      '- button #0 [id=\\"btn-0\\"] "product-0 包年包月"',
      '- button #1 [id=\\"btn-1\\"] "product-1 包年包月"',
      '- button #2 [id=\\"btn-2\\"] "product-2 包年包月"',
    ])
  })

  it('移除元素后旧 #ref 从最新 refMap 中消失，且后续新增元素绝不复用旧编号；reset() 后重新从 #0 开始', () => {
    const allocator = new ElementRefAllocator()
    const root = setupRoot(`
      <button id="a">A</button>
      <button id="b">B</button>
    `)

    const r1 = buildA11yTree(root, { refAllocator: allocator })
    expect(Array.from(r1.refMap.keys())).toEqual([0, 1])

    // 移除 #0 元素，再新增 C
    root.querySelector('#a')!.remove()
    const btnC = document.createElement('button')
    btnC.id = 'c'
    btnC.textContent = 'C'
    root.appendChild(btnC)

    const r2 = buildA11yTree(root, { refAllocator: allocator })
    expect(r2.refMap.has(0)).toBe(false)
    expect(Array.from(r2.refMap.keys())).toEqual([1, 2])

    // 会话重置后重新从 #0 分配
    allocator.reset()
    const r3 = buildA11yTree(root, { refAllocator: allocator })
    expect(Array.from(r3.refMap.keys())).toEqual([0, 1])
  })

  it('复现：单子节点折叠合并输出时，refMap 应指向子元素 inner 且剔除未输出的父级幽灵 #ref', () => {
    const root = setupRoot(`
      <div id="outer-card">
        <div id="inner-action">唯一点击区</div>
      </div>
    `)
    const outer = root.querySelector('#outer-card') as HTMLElement
    const inner = root.querySelector('#inner-action') as HTMLElement
    // 借助白名单让父子同时成为候选 ref 节点，触发 serializeVNode 的 singleChild generic 合并分支
    const { lines, refMap, interactiveCount } = buildA11yTree(root, {
      whitelist: [outer, inner],
    })

    expect(lines).toHaveLength(1)
    expect(interactiveCount).toBe(1)
    expect(refMap.size).toBe(1)
    const refMatch = lines[0].match(/#(\d+)/)
    expect(refMatch).not.toBeNull()
    const onlyEmittedRef = Number(refMatch![1])
    expect(refMap.get(onlyEmittedRef)).toBe(inner)
    expect(Array.from(refMap.values())).not.toContain(outer)
  })

  it('复现：contenteditable 编辑宿主包含白名单 contenteditable="false" 子节点时，不得将宿主 textbox ref 替换为不可编辑子节点', () => {
    const root = setupRoot(`
      <div id="editor" contenteditable="true">
        <span id="badge" contenteditable="false">不可编辑徽章</span>
      </div>
    `)
    const editor = root.querySelector('#editor') as HTMLElement
    const badge = root.querySelector('#badge') as HTMLElement
    const { lines, refMap } = buildA11yTree(root, { whitelist: [badge] })

    const editorLine = lines.find((l) => l.includes('textbox') && l.includes('contenteditable'))
    expect(editorLine).toBeDefined()
    const editorRef = Number(editorLine!.match(/#(\d+)/)![1])
    expect(refMap.get(editorRef)).toBe(editor)
    expect(Array.from(refMap.values())).toContain(badge)
  })

  it('复现：多词 ARIA role（如 role="button link"）序列化后其 #ref 不应被误从 refMap 删除', () => {
    const root = setupRoot(`<button id="multi-role" role="button link">Save</button>`)
    const btn = root.querySelector('#multi-role') as HTMLElement
    const { lines, refMap } = buildA11yTree(root)

    expect(lines[0]).toContain('- button link #0')
    expect(refMap.get(0)).toBe(btn)
  })
})

/** 统计某 accessible name 是否在多行 YAML 中重复出现（父子同名的典型信号） */
function yamlHasDuplicateAccessibleName(lines: string[], name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`"${escaped}"`)
  return lines.filter((l) => re.test(l)).length > 1
}

describe('buildA11yTree - Shadow DOM slot 分配内容', () => {
  it('复现：同源 iframe 文档内 shadow host 的 slot 分配内容未进入无障碍树', () => {
    const iframe = document.createElement('iframe')
    document.body.appendChild(iframe)
    const doc = iframe.contentDocument!
    doc.body.innerHTML = '<div id="host"><input aria-label="用户名" value="iframe-user"></div>'
    doc.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML = '<button>提交</button><slot></slot>'

    const { yaml } = buildA11yTree(doc.body)

    expect(yaml).toMatch(/button #\d+ "提交"/)
    expect(yaml).toMatch(/textbox #\d+ \[value=\\"iframe-user\\"\] "用户名"/)
  })
})

describe('buildA11yTree - 行内子元素全部隐藏时保留行文字', () => {
  it('复现：文件行的操作按钮只在 :hover 时显示 —— 前置：行内只有文件名文本和 display:none 的按钮组；步骤：生成快照；期望：每行文件名都在快照里，隐藏按钮不出现', () => {
    const root = setupRoot(`
      <style>.row .actions { display: none } .row:hover .actions { display: inline }</style>
      <div class="row">季度报告.pdf<span class="actions"><button>下载</button><button>删除</button></span></div>
      <div class="row">合同扫描件.pdf<span class="actions"><button>下载</button><button>删除</button></span></div>
    `)
    const { yaml, refMap } = buildA11yTree(root)

    expect(yaml).toMatch(/- generic "季度报告\.pdf"/)
    expect(yaml).toMatch(/- generic "合同扫描件\.pdf"/)
    expect(yaml).not.toContain('下载')
    expect(refMap.size).toBe(0)
  })

  it('子元素以 hidden 属性、aria-hidden、visibility:hidden 隐藏时，行文字同样保留', () => {
    const root = setupRoot(`
      <div>甲.txt<span hidden><button>删除</button></span></div>
      <div>乙.txt<span aria-hidden="true">图标</span></div>
      <div>丙.txt<button style="visibility: hidden">删除</button></div>
    `)
    const { lines } = buildA11yTree(root)

    expect(lines).toEqual(['- generic "甲.txt"', '- generic "乙.txt"', '- generic "丙.txt"'])
  })

  it('还有可见子元素时由子元素输出文字，隐藏子元素的文字不进入快照', () => {
    const root = setupRoot(`<div><span>可见说明</span><span style="display: none">隐藏说明</span></div>`)
    const { yaml } = buildA11yTree(root)

    expect(yaml.split('可见说明').length - 1).toBe(1)
    expect(yaml).not.toContain('隐藏说明')
  })

  it('复现：行内唯一的子元素命中黑名单 —— 前置：行内只有文件名文本和黑名单中的埋点元素；步骤：生成快照；期望：行保留文件名，黑名单元素的文字不进入名称', () => {
    const root = setupRoot(`<div class="row">季度报告.pdf<span class="track">埋点编号 X9</span></div>`)
    const { lines } = buildA11yTree(root, { blacklist: ['.track'] })

    expect(lines).toEqual(['- generic "季度报告.pdf"'])
  })

  /** 行元素带 open shadow root：light 为宿主的子内容，shadow 为 shadow root 的内容 */
  function setupShadowRow(light: string, shadow: string): HTMLElement {
    const root = setupRoot(`<div class="row">${light}</div>`)
    root.querySelector('.row')!.attachShadow({ mode: 'open' }).innerHTML = shadow
    return root
  }

  it('复现：shadow root 里只有隐藏元素、没有 slot —— 前置：宿主的 light DOM 有文字但未分配到 slot，页面不显示；步骤：生成快照；期望：这段文字不进入快照', () => {
    const { lines } = buildA11yTree(setupShadowRow('未分配的文字', '<span hidden>操作</span>'))

    expect(lines).toEqual([])
  })

  it('shadow root 里有隐藏元素和 slot 时，输出分配到 slot 的文字', () => {
    const { lines } = buildA11yTree(setupShadowRow('季度报告.pdf', '<slot></slot><span hidden>操作</span>'))

    expect(lines).toEqual(['- generic "季度报告.pdf"'])
  })

  it('shadow root 里只有文本时，输出 shadow root 中显示的文字，不输出未分配的 light DOM 文字', () => {
    const { lines } = buildA11yTree(setupShadowRow('未分配的文字', '组件内文字'))

    expect(lines).toEqual(['- generic "组件内文字"'])
  })

  it('嵌套 slot 的内层被隐藏时，内层的默认内容不进入快照', () => {
    const { lines } = buildA11yTree(setupShadowRow('', '<slot><slot hidden>隐藏的默认内容</slot></slot>'))

    expect(lines).toEqual([])
  })
})
