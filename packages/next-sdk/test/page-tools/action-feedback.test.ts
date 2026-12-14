import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// clickElement 换成直接派发 click：页面的事件处理函数照常执行，结果里是真实的页面树 Diff
vi.mock('@page-agent/page-controller', () => ({
  PageController: class PageController {
    mask = {
      borderElement() {},
      removeBorderElement() {}
    }
    maskReady = Promise.resolve()
    async showMask() {}
    async hideMask() {}
  },
  clickElement: vi.fn(async (el: HTMLElement) => el.click()),
  inputTextElement: vi.fn(async () => {}),
  selectOptionElement: vi.fn(async () => {})
}))

vi.mock('../../page-tools/page-agent-mask/SimulatorMask', () => ({
  SimulatorMask: class SimulatorMask {
    show() {}
    hide() {}
    dispose() {}
    removeBorderElement() {}
    borderElement() {}
    setCursorPosition() {}
  }
}))

import { registerPageAgentTool } from '../../page-tools/page-agent-tool'
import { initializeBuiltinWebMCP } from '../../page-tools/initialize-builtin-WebMCP'

type ToolResult = { content: Array<{ type: string; text: string }> }
type ToolState = {
  kind: string
  content: string
  announcements?: string[]
  actionNote?: string
}

function captureTool() {
  initializeBuiltinWebMCP()
  const mcp = (document as any).modelContext
  let execute: ((args: any) => Promise<ToolResult>) | undefined
  const originalRegister = mcp.registerTool.bind(mcp)
  mcp.registerTool = (tool: any, options?: any) => {
    if (tool?.name === 'page-agent-tool') execute = tool.execute.bind(tool)
    return originalRegister(tool, options)
  }
  try {
    registerPageAgentTool()
  } finally {
    mcp.registerTool = originalRegister
  }
  return async (args: Record<string, unknown>): Promise<ToolState> => {
    const res = await execute!({ responseMode: 'diff', ...args })
    return JSON.parse(res.content[0].text)
  }
}

/** 先取一次整页状态，返回按钮的 #N */
async function refOf(run: ReturnType<typeof captureTool>, name: string): Promise<number> {
  const state = await run({ action: 'browserState' })
  return Number(new RegExp(`button #(\\d+) "${name}"`).exec(state.content)![1])
}

// 动作首次执行时会包装 window.fetch；用例通过 requests 记录页面发出的请求
const requests: string[] = []
beforeAll(() => {
  // jsdom 里取到的是 Node 的 PerformanceObserver，不会为模拟请求产出条目；去掉后 fetch 计到响应头
  ;(window as any).PerformanceObserver = undefined
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${String(input)}`)
    return new Response('{}')
  }) as typeof fetch
})

beforeEach(() => {
  requests.length = 0
  Element.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  window.__nextSdkPageAgentToolEventCleanup?.()
  document.body.innerHTML = ''
})

describe('动作结果的 announcements', () => {
  it('复现：连续领取时旧提示被移除、同文字新提示插入，Diff 无变化；步骤 click 两次；期望第二次仍报告「领取成功」', async () => {
    document.body.innerHTML = '<button>领取</button>'
    document.querySelector('button')!.addEventListener('click', async () => {
      document.querySelector('[role="status"]')?.remove()
      await window.fetch('api/claim', { method: 'POST' })
      const toast = document.createElement('div')
      toast.setAttribute('role', 'status')
      toast.textContent = '领取成功'
      document.body.appendChild(toast)
    })
    const run = captureTool()
    const index = await refOf(run, '领取')

    await run({ action: 'click', index })
    const second = await run({ action: 'click', index })

    expect(second.content).toBe('# (no changes)')
    expect(second.announcements).toEqual(['领取成功'])
  })

  it('提示在返回前已被移除时，报告插入时的文本', async () => {
    document.body.innerHTML = '<button>删除</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      const toast = document.createElement('div')
      toast.setAttribute('role', 'alert')
      toast.textContent = '已删除'
      document.body.appendChild(toast)
      setTimeout(() => toast.remove(), 50)
    })
    const run = captureTool()
    const index = await refOf(run, '删除')

    const state = await run({ action: 'click', index })

    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(state.announcements).toEqual(['已删除'])
  })

  it('已有 live region 的文字更新时，报告更新后的文本', async () => {
    document.body.innerHTML = '<button>提交</button><p aria-live="polite">待提交</p>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.querySelector('[aria-live]')!.textContent = '提交中'
    })
    const run = captureTool()
    const index = await refOf(run, '提交')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['提交中'])
  })

  it.each(['dialog', 'alertdialog'])('外层容器的后代带 role="%s" 时报告其文本（TinyVue Modal.message 的结构）', async (role) => {
    document.body.innerHTML = '<button>保存</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      const wrapper = document.createElement('div')
      wrapper.className = 'tiny-modal type__message'
      wrapper.innerHTML = `<div class="tiny-modal__box" role="${role}" aria-modal="true"><span>保存成功</span></div>`
      document.body.appendChild(wrapper)
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['保存成功'])
  })

  it.each([
    ['不带提示角色的普通节点', '<p>已提交</p>'],
    ['带 hidden 属性的弹窗', '<div role="dialog" hidden>提交成功</div>'],
    ['display: none 的弹窗', '<div role="dialog" style="display: none">提交成功</div>']
  ])('插入%s时不报告', async (_, html) => {
    document.body.innerHTML = '<button>提交</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.body.insertAdjacentHTML('beforeend', html)
    })
    const run = captureTool()
    const index = await refOf(run, '提交')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toBeUndefined()
  })

  it('提示里的敏感控件不进入文本', async () => {
    document.body.innerHTML = '<button>发送验证码</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div role="dialog">请输入验证码<textarea autocomplete="one-time-code">839201</textarea></div>'
      )
    })
    const run = captureTool()
    const index = await refOf(run, '发送验证码')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['请输入验证码'])
  })
})

describe('动作结果的 actionNote', () => {
  it('复现：点击发出 POST、请求立即完成、页面数秒后才更新；步骤 click；期望结果说明观察到写请求且无法确认结果', async () => {
    document.body.innerHTML = '<button>提交审批</button><p id="state">草稿</p>'
    const stateEl = document.getElementById('state')!
    document.querySelector('button')!.addEventListener('click', async () => {
      await window.fetch('api/submit?token=abc', { method: 'POST' })
      setTimeout(() => (stateEl.textContent = '审批中'), 5000)
    })
    const run = captureTool()
    const index = await refOf(run, '提交审批')

    const state = await run({ action: 'click', index })

    expect(requests).toEqual(['POST api/submit?token=abc'])
    expect(state.content).toBe('# (no changes)')
    expect(state.actionNote).toContain('POST /api/submit')
    expect(state.actionNote).not.toContain('token')
    expect(state.actionNote).not.toContain('成功')
  })
})

describe('actionNote 的触发条件', () => {
  /** 按钮点击时执行 onClick，返回该次点击的结果 */
  async function clickWith(onClick: () => void | Promise<void>, html = '<button>操作</button><p id="out">初始</p>') {
    document.body.innerHTML = html
    document.querySelector('button')!.addEventListener('click', onClick)
    const run = captureTool()
    const index = await refOf(run, '操作')
    return { state: await run({ action: 'click', index }), run, index }
  }

  it('同时出现提示时，announcements 与 actionNote 都返回', async () => {
    const { state } = await clickWith(async () => {
      document.querySelector('[role="status"]')?.remove()
      await window.fetch('api/claim', { method: 'POST' })
      document.body.insertAdjacentHTML('beforeend', '<div role="status">领取成功</div>')
    }, '<button>操作</button><div role="status">领取成功</div>')

    expect(state.content).toBe('# (no changes)')
    expect(state.announcements).toEqual(['领取成功'])
    expect(state.actionNote).toContain('POST /api/claim')
  })

  it('只发出 GET 请求、页面不变时不返回 actionNote', async () => {
    const { state } = await clickWith(async () => {
      await window.fetch('api/list')
    })

    expect(requests).toEqual(['GET api/list'])
    expect(state.content).toBe('# (no changes)')
    expect(state.actionNote).toBeUndefined()
  })

  it('发出 POST 且页面有变化时不返回 actionNote', async () => {
    const { state } = await clickWith(async () => {
      await window.fetch('api/submit', { method: 'POST' })
      document.getElementById('out')!.textContent = '已提交'
    })

    expect(state.content).not.toBe('# (no changes)')
    expect(state.actionNote).toBeUndefined()
  })

  it('前一次动作的写请求与提示不出现在下一次动作的结果中', async () => {
    let first = true
    const { run, index } = await clickWith(async () => {
      if (!first) return
      first = false
      await window.fetch('api/submit', { method: 'POST' })
      document.body.insertAdjacentHTML('beforeend', '<div role="alert">已提交</div>')
    })

    const second = await run({ action: 'click', index })

    expect(second.content).toBe('# (no changes)')
    expect(second.announcements).toBeUndefined()
    expect(second.actionNote).toBeUndefined()
  })
})
