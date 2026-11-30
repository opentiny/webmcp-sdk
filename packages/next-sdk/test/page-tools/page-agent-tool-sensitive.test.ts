import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// jsdom 无 WebGL2，避免 SimulatorMask → ai-motion 初始化刷 stderr
vi.mock('../../page-tools/page-agent-mask/SimulatorMask', () => ({
  SimulatorMask: class SimulatorMask {
    shown = false
    show() {
      this.shown = true
    }
    hide() {
      this.shown = false
    }
    dispose() {}
    removeBorderElement() {}
    borderElement() {}
    setCursorPosition() {}
  }
}))

import { registerPageAgentTool } from '../../page-tools/page-agent-tool'
import { initializeBuiltinWebMCP } from '../../page-tools/initialize-builtin-WebMCP'
import type { PageAgentToolInput } from '../../page-tools/schema'

type ToolExecResult = {
  isError?: boolean
  error?: string
  content: Array<{ type: string; text: string }>
}

function captureTool() {
  initializeBuiltinWebMCP()
  const mcp = (document as any).modelContext
  let capturedExecute: ((args: any) => Promise<ToolExecResult>) | null = null
  const originalRegister = mcp.registerTool.bind(mcp)

  mcp.registerTool = (tool: any, options?: any) => {
    if (tool?.name === 'page-agent-tool') {
      capturedExecute = tool.execute.bind(tool)
    }
    return originalRegister(tool, options)
  }

  let handle
  try {
    handle = registerPageAgentTool()
  } finally {
    mcp.registerTool = originalRegister
  }

  if (!capturedExecute) {
    throw new Error('Failed to capture page-agent-tool execute')
  }
  const fn = capturedExecute
  return {
    execute: (args: Partial<PageAgentToolInput> & { action: PageAgentToolInput['action'] }) =>
      fn({
        contextLines: 2,
        maxMatches: 20,
        responseMode: 'diff',
        ...args
      }),
    handle
  }
}

// 足够多的稳定行，避免 Diff 体积熔断偶然回退 full 而掩盖漏检
const STABLE_LINES = Array.from({ length: 12 }, (_, i) => `<p>说明段落 ${i}</p><button>按钮 ${i}</button>`).join('')

describe('page-agent-tool 敏感值脱敏端到端集成测试', () => {
  const originalScrollIntoView = Element.prototype.scrollIntoView
  const originalElementFromPoint = document.elementFromPoint

  beforeEach(() => {
    document.body.innerHTML = ''
    delete window.__webmcpcli_toolConfig
    delete window.__webmcpcli_beforeGetBrowserState
    // 消除 jsdom 中 inputTextElement 缺失原型方法导致走降级分支前后的差异
    Element.prototype.scrollIntoView = () => {}
  })

  afterEach(() => {
    Element.prototype.scrollIntoView = originalScrollIntoView
    document.elementFromPoint = originalElementFromPoint
    window.__nextSdkPageAgentToolEventCleanup?.()
    if ((window as any).__pageAgentToolAbortController) {
      try {
        ;(window as any).__pageAgentToolAbortController.abort()
      } catch {
        // ignore abort rejection
      }
      delete (window as any).__pageAgentToolAbortController
    }
    document.body.innerHTML = ''
  })

  it('复现：真实 fill 敏感密码框 —— 空值到有值产生 Diff 且含 [已脱敏]，已有值再次 fill 无 Diff 且绝不回显明文', async () => {
    document.body.innerHTML = `
      <main aria-label="登录表单">
        <h1>账号登录</h1>
        <label for="user">用户名</label>
        <input id="user" autocomplete="username" value="alice">
        <label for="pwd">密码</label>
        <input id="pwd" type="password">
        <button type="button">登录</button>
        <button type="button">忘记密码</button>
        <p>请使用公司统一账号登录系统控制台</p>
      </main>
    `
    const input = document.getElementById('pwd') as HTMLInputElement
    document.elementFromPoint = () => input

    const { execute } = captureTool()

    const r1 = await execute({ action: 'browserState' })
    const s1 = JSON.parse(r1.content[0].text)
    expect(s1.kind).toBe('full')
    expect(s1.content).toContain('value=\\"alice\\"')
    expect(s1.content).not.toMatch(/id=\\"pwd\\".*value=/)

    const refMatch = s1.content.match(/textbox #(\d+) \[id=\\"pwd\\"\]/)
    expect(refMatch).not.toBeNull()
    const pwdRef = Number(refMatch![1])

    const r2 = await execute({ action: 'fill', index: pwdRef, text: 'hunter2-secret' })
    const s2 = JSON.parse(r2.content[0].text)
    expect(input.value).toBe('hunter2-secret')
    expect(s2.kind).toBe('diff')
    expect(s2.content).toMatch(new RegExp(`^\\+\\s+- textbox #${pwdRef} \\[value=\\\\"\\[已脱敏\\]\\\\"`, 'm'))
    expect(s2.content).not.toContain('hunter2-secret')

    // 已有值再次 fill（其他状态不变）时前后均为 [已脱敏]，Diff 为 # (no changes)
    const r3 = await execute({ action: 'fill', index: pwdRef, text: 'second-secret' })
    const s3 = JSON.parse(r3.content[0].text)
    expect(input.value).toBe('second-secret')
    expect(s3.kind).toBe('diff')
    expect(s3.content).toBe('# (no changes)')
    expect(s3.content).not.toContain('hunter2-secret')
    expect(s3.content).not.toContain('second-secret')
  })

  it('复现：dialogs / validationErrors / tooltips 容器内含敏感 textarea —— browserState 与 searchTree 独立字段均不泄漏初始文本', async () => {
    document.body.innerHTML = `
      <div role="dialog" style="position:fixed;left:0;top:0;width:500px;height:400px;z-index:200">
        确认修改密码
        <textarea autocomplete="current-password">dialog-secret</textarea>
        <button>确定</button>
      </div>
      <div class="el-form-item__error">
        请输入合法验证码
        <textarea autocomplete="one-time-code">error-secret</textarea>
      </div>
      <div role="tooltip">
        动态悬浮说明
        <textarea autocomplete="cc-csc">tooltip-secret</textarea>
      </div>
    `

    // jsdom getBoundingClientRect 默认全 0，给模态框/报错/tooltip 补几何尺寸以触发检测
    for (const selector of ['[role="dialog"]', '.el-form-item__error', '[role="tooltip"]']) {
      const node = document.querySelector(selector) as HTMLElement
      node.getBoundingClientRect = () =>
        ({
          left: 10,
          top: 10,
          right: 600,
          bottom: 500,
          width: 590,
          height: 490,
          x: 10,
          y: 10,
          toJSON: () => ({})
        }) as DOMRect
    }

    const { execute } = captureTool()

    const stateRes = await execute({ action: 'browserState' })
    const stateJson = JSON.parse(stateRes.content[0].text)
    expect(stateJson.dialogs?.[0]?.text).toContain('确认修改密码')
    expect(stateJson.dialogs?.[0]?.text).not.toContain('dialog-secret')
    expect(stateJson.validationErrors?.[0]).toContain('请输入合法验证码')
    expect(stateJson.validationErrors?.[0]).not.toContain('error-secret')
    expect(stateJson.tooltips?.[0]).toContain('动态悬浮说明')
    expect(stateJson.tooltips?.[0]).not.toContain('tooltip-secret')

    const searchRes = await execute({ action: 'searchTree', query: '确定' })
    const searchText = searchRes.content[0].text
    expect(searchText).toContain('确认修改密码')
    expect(searchText).not.toContain('dialog-secret')
    expect(searchText).not.toContain('error-secret')
  })

  it('复现：跨快照字段由普通输入框切换为敏感字段 —— 自动回退 full 快照且 Diff 删除行不再输出旧明文', async () => {
    document.body.innerHTML = '<label for="otp">验证码</label><input id="otp" value="864213">'
    const input = document.getElementById('otp') as HTMLInputElement

    const { execute } = captureTool()

    const r1 = await execute({ action: 'browserState', responseMode: 'diff' })
    const s1 = JSON.parse(r1.content[0].text)
    expect(s1.kind).toBe('full')
    expect(s1.content).toContain('value=\\"864213\\"')

    // 动态补充敏感 autocomplete 后，下一次 diff 与 both 响应均不得在 `-` 行重复吐出 864213
    input.setAttribute('autocomplete', 'one-time-code')
    const r2 = await execute({ action: 'browserState', responseMode: 'diff' })
    const s2 = JSON.parse(r2.content[0].text)
    expect(s2.kind).toBe('full')
    expect(s2.content).toContain('value=\\"[已脱敏]\\"')
    expect(s2.content).not.toContain('864213')

    // 若从头开始走 responseMode: 'both' 的切换场景，同样不得在增量部分吐出旧明文
    document.body.innerHTML = '<label for="otp2">动态密码</label><input id="otp2" value="998877">'
    const input2 = document.getElementById('otp2') as HTMLInputElement
    const tool2 = captureTool()
    const b1 = JSON.parse((await tool2.execute({ action: 'browserState', responseMode: 'diff' })).content[0].text)
    expect(b1.content).toContain('value=\\"998877\\"')
    input2.setAttribute('autocomplete', 'one-time-code')
    const b2 = JSON.parse((await tool2.execute({ action: 'browserState', responseMode: 'both' })).content[0].text)
    expect(b2.kind).toBe('full')
    expect(b2.content).toContain('value=\\"[已脱敏]\\"')
    expect(b2.content).not.toContain('998877')
  })

  it('复现：普通输入框转为敏感字段的同时被隐藏 —— 返回 full 且不输出旧明文', async () => {
    document.body.innerHTML = `<main>${STABLE_LINES}<label for="c">验证码</label><input id="c" value="864213"></main>`
    const { execute } = captureTool()
    const s1 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s1.content).toContain('864213')

    const input = document.getElementById('c')!
    input.setAttribute('autocomplete', 'one-time-code')
    input.style.display = 'none'
    const s2 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s2.kind).toBe('full')
    expect(s2.content).not.toContain('864213')
  })

  it('复现：框架把普通输入框替换为新的敏感输入框元素 —— 返回 full 且不输出旧明文', async () => {
    document.body.innerHTML = `<main>${STABLE_LINES}<label for="c">验证码</label><input id="c" value="864213"></main>`
    const { execute } = captureTool()
    const s1 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s1.content).toContain('864213')

    const replacement = document.createElement('input')
    replacement.id = 'c'
    replacement.setAttribute('autocomplete', 'one-time-code')
    replacement.value = '864213'
    document.getElementById('c')!.replaceWith(replacement)
    const s2 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s2.kind).toBe('full')
    expect(s2.content).toContain('value=\\"[已脱敏]\\"')
    expect(s2.content).not.toContain('864213')
  })

  it('复现：无 #N 的 disabled 输入框值出现在行名称中，之后转为敏感字段 —— 返回 full 且不输出旧明文', async () => {
    document.body.innerHTML = `<main>${STABLE_LINES}<table><tr><td>验证码</td><td><input disabled aria-label="验证码" value="864213"></td></tr></table></main>`
    const { execute } = captureTool()
    const s1 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    // disabled 输入框没有 #N，其值经行名称计算进入快照
    expect(s1.content).toMatch(/- row "验证码 864213"/)

    document.querySelector('input')!.setAttribute('autocomplete', 'one-time-code')
    const s2 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s2.kind).toBe('full')
    expect(s2.content).not.toContain('864213')
  })

  it('新出现敏感输入框且 Diff 只有新增行（如打开登录弹层）—— 照常返回 diff', async () => {
    document.body.innerHTML = `<main>${STABLE_LINES}<div id="slot"></div></main>`
    const { execute } = captureTool()
    await execute({ action: 'browserState' })

    document.getElementById('slot')!.innerHTML =
      '<label for="p">密码</label><input id="p" type="password" value="pw-secret">'
    const s2 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s2.kind).toBe('diff')
    expect(s2.content).toMatch(/^\+\s+- textbox #\d+ \[value=\\"\[已脱敏\]\\"/m)
    expect(s2.content).not.toContain('pw-secret')
  })

  it('复现：searchTree 不推进敏感控件基线 —— 之后的 browserState 仍对替换出的敏感框返回 full', async () => {
    document.body.innerHTML = `<main>${STABLE_LINES}<label for="c">验证码</label><input id="c" value="864213"></main>`
    const { execute } = captureTool()
    await execute({ action: 'browserState' })

    const replacement = document.createElement('input')
    replacement.id = 'c'
    replacement.setAttribute('autocomplete', 'one-time-code')
    replacement.value = '864213'
    document.getElementById('c')!.replaceWith(replacement)
    await execute({ action: 'searchTree', query: '验证码' })

    const s3 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s3.kind).toBe('full')
    expect(s3.content).not.toContain('864213')
  })
})
