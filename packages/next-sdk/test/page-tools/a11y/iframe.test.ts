import { afterEach, describe, expect, it } from 'vitest'
import { buildA11yTree } from '../../../page-tools/a11y/build'

function setupRoot(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html.trim()
  document.body.appendChild(root)
  return root
}

/** 不设 src 的 iframe 是同源的 about:blank 文档，直接写入 body（jsdom 中带 src 的 iframe 没有 body） */
function fillFrame(frame: HTMLIFrameElement, html: string): Document {
  const doc = frame.contentDocument!
  doc.body.innerHTML = html.trim()
  return doc
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('buildA11yTree - 同源 iframe', () => {
  it('复现：同源 iframe 内的表单不在快照里，只输出一行 iframe —— 期望 iframe 行下列出输入框和按钮并带编号', () => {
    // iframe 在浏览器中默认可聚焦，jsdom 的 tabbable 判断不到；用 cursor: pointer 满足分配编号的条件
    const root = setupRoot(`<h2>申请开票</h2><iframe title="开票表单" style="cursor: pointer"></iframe>`)
    const doc = fillFrame(
      root.querySelector('iframe')!,
      `<form><label>发票抬头 <input name="title"></label><button type="submit">提交开票申请</button></form>`
    )
    const { lines, refMap } = buildA11yTree(root)

    const frameLine = lines.findIndex((l) => l.includes('- iframe'))
    expect(lines[frameLine]).toBe('- iframe [cursor=pointer] "开票表单"')
    const inside = lines.slice(frameLine + 1)
    expect(inside.every((l) => l.startsWith('  '))).toBe(true)
    expect(inside.some((l) => /textbox #\d+ .*"发票抬头"/.test(l))).toBe(true)
    expect(inside.some((l) => /button #\d+ "提交开票申请"/.test(l))).toBe(true)
    expect(Array.from(refMap.values())).toEqual(
      expect.arrayContaining([doc.querySelector('input'), doc.querySelector('button')])
    )
    expect(Array.from(refMap.values())).not.toContain(root.querySelector('iframe'))
  })

  it('iframe 内只有静态文字时，文字在 iframe 行下输出，不被外层带名称的节点折叠丢失', () => {
    const root = setupRoot(`<ul><li>附件预览<iframe></iframe></li></ul>`)
    fillFrame(root.querySelector('iframe')!, `<p>发票金额 ¥399</p>`)
    const { lines } = buildA11yTree(root)

    const frameLine = lines.findIndex((l) => l.includes('- iframe'))
    expect(lines[frameLine].trim()).toBe('- iframe')
    expect(lines[frameLine + 1]).toMatch(/^\s+- paragraph "发票金额 ¥399"$/)
    expect(lines[frameLine + 1].indexOf('-')).toBeGreaterThan(lines[frameLine].indexOf('-'))
  })

  it('复现：iframe 的 body 只有文字、没有子元素时文字丢失 —— 期望文字在 iframe 行下输出', () => {
    const root = setupRoot(`<ul><li>附件预览<iframe></iframe></li></ul>`)
    root.querySelector('iframe')!.contentDocument!.body.textContent = '发票金额 ¥399'
    const { lines } = buildA11yTree(root)

    const frameLine = lines.findIndex((l) => l.includes('- iframe'))
    expect(lines[frameLine].trim()).toBe('- iframe')
    expect(lines[frameLine + 1]).toMatch(/^\s+- .*"发票金额 ¥399"$/)
  })

  it('复现：iframe 的 body 隐藏时其中的按钮仍分配编号 —— 前置：iframe 文档的 body 带 hidden；步骤：生成快照；期望：iframe 行下没有内容，按钮不进入 refMap', () => {
    const root = setupRoot(`<h2>申请开票</h2><iframe title="开票表单"></iframe>`)
    const frame = root.querySelector('iframe')!
    const doc = fillFrame(frame, `<button>提交</button>`)
    doc.body.hidden = true
    const { lines, refMap } = buildA11yTree(root)

    expect(lines).toEqual(['- heading [level=2] "申请开票"', '- iframe "开票表单"'])
    expect(refMap.size).toBe(0)
  })

  it('跨源 iframe 读不到文档时，输出带来源与 cross-origin 的 iframe 行，来源不含查询串与 hash 且标出省略处，不分配编号', () => {
    const root = setupRoot(`<iframe title="支付" src="https://pay.example.com/checkout?token=abc123#step2"></iframe>`)
    Object.defineProperty(root.querySelector('iframe')!, 'contentDocument', { get: () => null })
    const { lines, refMap } = buildA11yTree(root)

    expect(lines).toEqual(['- iframe [src=\\"https://pay.example.com/checkout?…#…\\" cross-origin] "支付"'])
    expect(refMap.size).toBe(0)
  })

  it('跨源 iframe 的 src 无法解析时，来源为 [无效地址]，不含原文中的用户名与密码', () => {
    const root = setupRoot(`<iframe title="支付" src="http://user:secret@bad host/a?x"></iframe>`)
    Object.defineProperty(root.querySelector('iframe')!, 'contentDocument', { get: () => null })
    const { lines } = buildA11yTree(root)

    expect(lines).toEqual(['- iframe [src=\\"[无效地址]\\" cross-origin] "支付"'])
  })

  it('iframe 内的敏感输入框按同样规则脱敏，原值不进入快照', () => {
    const root = setupRoot(`<iframe title="登录"></iframe>`)
    fillFrame(
      root.querySelector('iframe')!,
      `<label>密码 <input type="password" value="s3cret-pass"></label><span id="hint">当前：<input autocomplete="one-time-code" value="864213"></span><button aria-labelledby="hint">确认</button>`
    )
    const { yaml } = buildA11yTree(root)

    expect(yaml).toContain('[已脱敏]')
    expect(yaml).not.toContain('s3cret-pass')
    expect(yaml).not.toContain('864213')
  })

  it('iframe 内的 contenteditable 编辑宿主与 label for 关联的复选框按 iframe 自身的文档识别', () => {
    const root = setupRoot(`<iframe title="编辑器"></iframe>`)
    fillFrame(
      root.querySelector('iframe')!,
      `<div contenteditable="true">正文</div><label for="agree" style="cursor: pointer">同意条款</label><input type="checkbox" id="agree" checked>`
    )
    const { lines } = buildA11yTree(root)

    expect(lines.some((l) => /textbox #\d+ \[contenteditable/.test(l))).toBe(true)
    expect(lines.some((l) => /#\d+ \[checked[^\]]*\] "同意条款"/.test(l))).toBe(true)
  })
})
