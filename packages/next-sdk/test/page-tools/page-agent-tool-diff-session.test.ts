import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('@page-agent/page-controller', () => ({
  PageController: class PageController {
    mask = {
      borderElement() {},
      removeBorderElement() {},
    }
    maskReady = Promise.resolve()
    async showMask() {}
    async hideMask() {}
  },
  clickElement: vi.fn(async () => {}),
  inputTextElement: vi.fn(async () => {}),
  selectOptionElement: vi.fn(async () => {}),
}))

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
  },
}))

import {
  registerPageAgentTool,
  type PageAgentToolHandle,
  type RegisteredPageAgentToolHandle,
} from '../../page-tools/page-agent-tool'
import { initializeBuiltinWebMCP } from '../../page-tools/initialize-builtin-WebMCP'
import {
  PAGE_AGENT_CHAT_END_EVENT,
  PAGE_AGENT_TOOL_CALL_EVENT,
  PAGE_AGENT_TOOL_RESULT_EVENT,
  type PageAgentToolResultEventDetail,
} from '../../page-tools/page-agent-tool-event'
import { REF_NOT_PRESENTED_ERROR_CODE } from '../../page-tools/context'
import type { PageAgentToolInput } from '../../page-tools/schema'

type ToolExecResult = {
  isError?: boolean
  error?: string
  errorCode?: string
  content: Array<{ type: string; text: string }>
}

function captureTool(): {
  execute: (args: Partial<PageAgentToolInput> & { action: PageAgentToolInput['action'] }) => Promise<ToolExecResult>
  handle: RegisteredPageAgentToolHandle
} {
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

  let handle: RegisteredPageAgentToolHandle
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
    execute: (args) =>
      fn({
        contextLines: 2,
        maxMatches: 20,
        responseMode: 'diff',
        ...args,
      }),
    handle,
  }
}

describe('page-agent-tool 稳定编号、结构化版本字段、REF_NOT_PRESENTED 与单轮结束/会话重置集成测试', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    delete window.__webmcpcli_toolConfig
    delete window.__webmcpcli_beforeGetBrowserState
  })

  afterEach(() => {
    window.__nextSdkPageAgentToolEventCleanup?.()
    document.body.innerHTML = ''
  })

  it('复现：在第一个节点前插入节点导致全量重编号与巨大 diff —— 工具端到端保持既有 #ref 稳定并输出 kind/url/rev/baseRev', async () => {
    const list = document.createElement('div')
    for (let i = 0; i < 20; i++) {
      const btn = document.createElement('button')
      btn.textContent = `商品-${i}`
      list.appendChild(btn)
    }
    document.body.appendChild(list)

    const { execute } = captureTool()

    // 1. 首次调用（即使默认 responseMode='diff'）返回 kind='full', rev=1
    const firstRes = await execute({ action: 'browserState' })
    const s1 = JSON.parse(firstRes.content[0].text)
    expect(s1.kind).toBe('full')
    expect(s1.rev).toBe(1)
    expect(s1.baseRev).toBeUndefined()
    expect(s1.url).toBe(window.location.href)
    expect(s1.content).toContain('- button #0 "商品-0"')
    expect(s1.content).toContain('- button #19 "商品-19"')

    // 2. 在第一个节点前插入新按钮，再次调用 browserState(diff)
    const topBtn = document.createElement('button')
    topBtn.textContent = '顶部筛选标签'
    list.insertBefore(topBtn, list.firstChild)

    const secondRes = await execute({ action: 'browserState' })
    const s2 = JSON.parse(secondRes.content[0].text)
    expect(s2.kind).toBe('diff')
    expect(s2.rev).toBe(2)
    expect(s2.baseRev).toBe(1)
    expect(s2.content).toBe('+ - button #20 "顶部筛选标签"')

    // 3. 页面过半节点重绘时，自动退化返回整页树且 kind='full'
    list.innerHTML = ''
    for (let i = 0; i < 20; i++) {
      const nextBtn = document.createElement('button')
      nextBtn.textContent = `第二页商品-${i}`
      list.appendChild(nextBtn)
    }
    const thirdRes = await execute({ action: 'browserState' })
    const s3 = JSON.parse(thirdRes.content[0].text)
    expect(s3.kind).toBe('full')
    expect(s3.rev).toBe(3)
    expect(s3.baseRev).toBeUndefined()
    expect(s3.content).toContain('```yaml')
    expect(s3.content).toContain('- button #21 "第二页商品-0"')
  })

  it('收到不在最新页面快照中的 #ref 时，click/fill/select/hover/scroll 统一返回 REF_NOT_PRESENTED 错误且不附带整页树', async () => {
    document.body.innerHTML = `
      <button id="temp-btn">临时按钮</button>
      <button id="keep-btn">常驻按钮</button>
    `
    const { execute } = captureTool()

    // 获取初始快照：#0 为 temp-btn，#1 为 keep-btn
    await execute({ action: 'browserState', responseMode: 'full' })

    // 移除 #0 并刷新快照，此时最新快照中仅剩 #1
    document.getElementById('temp-btn')!.remove()
    await execute({ action: 'browserState' })

    const staleActions = [
      { action: 'click' as const, index: 0 },
      { action: 'fill' as const, index: 0, text: 'abc' },
      { action: 'select' as const, index: 0, text: 'opt' },
      { action: 'hover' as const, index: 0 },
      { action: 'scroll' as const, index: 0, down: true, pixels: 100 },
    ]

    for (const callArgs of staleActions) {
      const res = await execute(callArgs)
      expect(res.isError).toBe(true)
      expect(res.errorCode).toBe(REF_NOT_PRESENTED_ERROR_CODE)
      const payload = JSON.parse(res.content[0].text)
      expect(payload).toMatchObject({
        errorCode: REF_NOT_PRESENTED_ERROR_CODE,
        index: 0,
        rev: 2,
      })
      expect(payload.error).toMatch(/^(点击|填写|选择|悬浮|滚动)未执行 .*#0 不在最新页面快照中（元素可能已移除，或尚未获取快照）$/)
      // 确保未把整页 YAML 树塞入错误响应
      expect(res.content[0].text).not.toContain('```yaml')
      expect(res.content[0].text).not.toContain('常驻按钮')
    }

    // 验证事件桥同样透传 errorCode = REF_NOT_PRESENTED
    const eventDetailPromise = new Promise<PageAgentToolResultEventDetail>((resolve) => {
      window.addEventListener(
        PAGE_AGENT_TOOL_RESULT_EVENT,
        (ev) => resolve((ev as CustomEvent<PageAgentToolResultEventDetail>).detail),
        { once: true },
      )
    })
    window.dispatchEvent(
      new CustomEvent(PAGE_AGENT_TOOL_CALL_EVENT, {
        detail: {
          requestId: 'req-stale-1',
          data: { action: 'hover', index: 999 },
        },
      }),
    )
    const eventDetail = await eventDetailPromise
    expect(eventDetail.data.success).toBe(false)
    expect(eventDetail.data.errorCode).toBe(REF_NOT_PRESENTED_ERROR_CODE)
  })

  it('快照采集后异步脱离 DOM（!el.isConnected）的元素同样被拦截并返回 REF_NOT_PRESENTED', async () => {
    document.body.innerHTML = `<button id="async-gone">即将消失</button>`
    const { execute } = captureTool()

    await execute({ action: 'browserState', responseMode: 'full' })
    // 未重新调用 browserState，但元素已被前端框架异步卸载
    document.getElementById('async-gone')!.remove()

    const res = await execute({ action: 'click', index: 0 })
    expect(res.isError).toBe(true)
    expect(res.errorCode).toBe(REF_NOT_PRESENTED_ERROR_CODE)
  })

  it('searchTree 共享稳定 #ref 分配器，且不会覆盖 stateCache 导致后续 diff 的 baseRev 断链', async () => {
    document.body.innerHTML = `
      <button id="b0">第一项</button>
      <button id="b1">第二项</button>
      <button id="b2">提交订单</button>
    `
    const { execute } = captureTool()

    const r1 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(r1).toMatchObject({ kind: 'full', rev: 1 })

    // 中途执行 searchTree：编号保持 #2，且不推进快照 rev
    const searchRes = await execute({ action: 'searchTree', query: '提交订单' })
    expect(searchRes.content[0].text).toContain('#2')

    // 修改按钮文案后再调 browserState(diff)：baseRev 仍连续指向 rev=1
    document.getElementById('b2')!.textContent = '提交订单（处理中）'
    const r2 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(r2).toMatchObject({ kind: 'diff', rev: 2, baseRev: 1 })
    expect(r2.content).toContain('#2')
  })

  it('handle.resetSession() 完整归零会话，而 PAGE_AGENT_CHAT_END_EVENT 仅清空 Diff 基线并保持 rev 递增与 #ref 跨轮不复用', async () => {
    document.body.innerHTML = `
      <button id="first">删除订单</button>
      <button id="second">保存</button>
    `
    const { execute, handle } = captureTool()

    await execute({ action: 'browserState' })
    // 派发单轮结束事件后移除 #0 并在顶部插入新按钮
    window.dispatchEvent(new CustomEvent(PAGE_AGENT_CHAT_END_EVENT))
    document.getElementById('first')!.remove()
    const payBtn = document.createElement('button')
    payBtn.textContent = '确认支付'
    document.body.insertBefore(payBtn, document.body.firstChild)

    // 下一轮首次 browserState 应返回 full，但 rev 继续递增为 2，且新按钮拿到 #2（绝不复用旧 #0）
    const afterChatEnd = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(afterChatEnd).toMatchObject({ kind: 'full', rev: 2 })
    expect(afterChatEnd.baseRev).toBeUndefined()
    expect(afterChatEnd.content).toContain('- button #2 "确认支付"')
    expect(afterChatEnd.content).toContain('- button #1 [id=\\"second\\"] "保存"')
    expect(afterChatEnd.content).not.toContain('#0')

    // 显式调用 handle.resetSession()（新建/清空会话）才会完整归零
    handle.resetSession()
    const staleAfterReset = await execute({ action: 'hover', index: 1 })
    expect(staleAfterReset.isError).toBe(true)
    expect(staleAfterReset.errorCode).toBe(REF_NOT_PRESENTED_ERROR_CODE)

    const afterHandleReset = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(afterHandleReset).toMatchObject({ kind: 'full', rev: 1 })
    expect(afterHandleReset.content).toContain('- button #0 "确认支付"')
    expect(afterHandleReset.content).toContain('- button #1 [id=\\"second\\"] "保存"')
  })

  it('复现：异步操作等待期间触发 resetSession() 时，旧操作续体不得污染新会话的 refAllocator 与 stateCache 基线', async () => {
    document.body.innerHTML = `
      <button id="btn-a">按钮A</button>
      <button id="btn-b">按钮B</button>
    `
    // 保持 PageAgentToolHandle 向后兼容（仅实现 showMask / hideMask 也可满足类型）
    const legacyHandleShape: PageAgentToolHandle = {
      showMask: async () => {},
      hideMask: async () => {},
    }
    expect(legacyHandleShape.resetSession).toBeUndefined()

    const { execute, handle } = captureTool()
    await execute({ action: 'browserState' })

    // 发起 hover（内部等待 waitForDomSettled），在等待期间立刻重置会话
    const pendingHover = execute({ action: 'hover', index: 0 })
    handle.resetSession()

    const staleContinuationResult = await pendingHover
    expect(staleContinuationResult.isError).toBe(true)
    expect(staleContinuationResult.errorCode).toBe('SESSION_RESET')

    // 新会话首次 browserState 必须仍是 kind='full', rev=1 且从 #0 重新编号
    const freshState = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(freshState).toMatchObject({ kind: 'full', rev: 1 })
    expect(freshState.baseRev).toBeUndefined()
    expect(freshState.content).toContain('- button #0')
  })

  it('复现：异步操作等待期间派发 PAGE_AGENT_CHAT_END_EVENT 时，旧续体返回 SESSION_RESET 且下轮首次 browserState 为 full、rev 递增、#ref 不变', async () => {
    document.body.innerHTML = `
      <button id="btn-a">按钮A</button>
      <button id="btn-b">按钮B</button>
    `
    const { execute } = captureTool()
    const s1 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s1).toMatchObject({ kind: 'full', rev: 1 })
    expect(s1.content).toContain('- button #0')
    expect(s1.content).toContain('- button #1')

    // 发起 hover（内部等待 waitForDomSettled），不等其返回即派发单轮结束事件
    const pendingHover = execute({ action: 'hover', index: 0 })
    window.dispatchEvent(new CustomEvent(PAGE_AGENT_CHAT_END_EVENT))

    const staleContinuationResult = await pendingHover
    expect(staleContinuationResult.isError).toBe(true)
    expect(staleContinuationResult.errorCode).toBe('SESSION_RESET')

    // 下一轮首次 browserState 返回 full，rev 继续递增为 2，且既有 #ref 保持不变
    const s2 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s2).toMatchObject({ kind: 'full', rev: 2 })
    expect(s2.baseRev).toBeUndefined()
    expect(s2.content).toContain('- button #0')
    expect(s2.content).toContain('- button #1')
  })

  it('复现：重复调用 registerPageAgentTool 后，旧句柄调用 resetSession() 仍作用于当前生效实例', async () => {
    document.body.innerHTML = `<button id="only-btn">操作</button>`
    const t1 = captureTool()
    const t2 = captureTool()

    const s1 = JSON.parse((await t2.execute({ action: 'browserState' })).content[0].text)
    expect(s1).toMatchObject({ kind: 'full', rev: 1 })
    const s2 = JSON.parse((await t2.execute({ action: 'browserState' })).content[0].text)
    expect(s2).toMatchObject({ kind: 'diff', rev: 2, baseRev: 1 })

    // 通过旧句柄重置会话，当前生效实例 t2 应完整归零
    t1.handle.resetSession()

    const s3 = JSON.parse((await t2.execute({ action: 'browserState' })).content[0].text)
    expect(s3).toMatchObject({ kind: 'full', rev: 1 })
    expect(s3.baseRev).toBeUndefined()
  })

  it('复现：responseMode="both" 返回内容含全量页面树与增量差异时，kind 固定为 full 且不带 baseRev', async () => {
    document.body.innerHTML = `
      <main>
        <button id="b0">按钮0</button>
        <button id="b1">按钮1</button>
        <button id="b2">按钮2</button>
        <button id="b3">按钮3</button>
      </main>
    `
    const { execute } = captureTool()
    const s1 = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    expect(s1).toMatchObject({ kind: 'full', rev: 1 })

    // 局部修改 1 个按钮文本（diff 命中增量路径），以 responseMode: 'both' 获取
    document.getElementById('b1')!.textContent = '按钮1-已更新'
    const s2 = JSON.parse(
      (await execute({ action: 'browserState', responseMode: 'both' })).content[0].text,
    )
    expect(s2.kind).toBe('full')
    expect(s2.rev).toBe(2)
    expect(s2.baseRev).toBeUndefined()
    expect(s2.content).toContain('【全量页面树】:')
    expect(s2.content).toContain('【增量差异】:')
    expect(s2.content).toMatch(/-   - button #1 .* "按钮1"/)
    expect(s2.content).toMatch(/\+   - button #1 .* "按钮1-已更新"/)
  })
})

describe('pageAgentTool - 同源 iframe 的旧编号', () => {
  afterEach(() => {
    window.__nextSdkPageAgentToolEventCleanup?.()
    document.body.innerHTML = ''
  })

  it('复现：iframe 导航后旧文档的元素仍 isConnected，旧编号照常解析 —— 期望返回 REF_NOT_PRESENTED，不在旧文档里点击', async () => {
    document.body.innerHTML = '<iframe></iframe>'
    const frame = document.querySelector('iframe')!
    const oldDoc = frame.contentDocument!
    oldDoc.body.innerHTML = '<button>提交</button>'
    const clicks: string[] = []
    oldDoc.querySelector('button')!.addEventListener('click', () => clicks.push('click'))
    const { execute } = captureTool()
    const state = JSON.parse((await execute({ action: 'browserState' })).content[0].text)
    const index = Number(/button #(\d+) "提交"/.exec(state.content)![1])
    // 浏览器中 iframe 导航、移除或替换后，旧文档的元素仍 isConnected，旧文档不再是其窗口的当前文档。
    // jsdom 移除 iframe 会让元素 isConnected 为 false，这里只改写旧文档的 defaultView 模拟导航
    const navigated = document.implementation.createHTMLDocument()
    Object.defineProperty(oldDoc, 'defaultView', { get: () => ({ document: navigated }) })

    const res = await execute({ action: 'click', index })

    expect(res.isError).toBe(true)
    expect(res.errorCode).toBe(REF_NOT_PRESENTED_ERROR_CODE)
    expect(clicks).toEqual([])
  })
})
