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
  announcementsMore?: number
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

// 动作首次执行时会包装 window.fetch 与 XMLHttpRequest.prototype.send；用例通过 requests 记录页面发出的请求，
// 通过 fetchResponse / xhrStatus 指定响应
const requests: string[] = []
let fetchResponse: () => Promise<Response>
let xhrStatus: number
beforeAll(() => {
  // jsdom 里取到的是 Node 的 PerformanceObserver，不会为模拟请求产出条目；去掉后 fetch 计到响应头
  ;(window as any).PerformanceObserver = undefined
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${String(input)}`)
    return fetchResponse()
  }) as typeof fetch
  // send 在下一个任务以 xhrStatus 结束请求，未处于 OPENED 时与浏览器一样同步抛出 InvalidStateError；
  // open 删除这两个属性，恢复 jsdom 的取值（OPENED、状态码 0）
  const jsdomOpen = XMLHttpRequest.prototype.open as (...args: unknown[]) => void
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    delete (this as any).readyState
    delete (this as any).status
    jsdomOpen.apply(this, args)
  } as XMLHttpRequest['open']
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest) {
    if (this.readyState !== XMLHttpRequest.OPENED) throw new DOMException('未调用 open', 'InvalidStateError')
    setTimeout(() => {
      Object.defineProperty(this, 'readyState', { value: XMLHttpRequest.DONE, configurable: true })
      Object.defineProperty(this, 'status', { value: xhrStatus, configurable: true })
      this.dispatchEvent(new ProgressEvent('loadend'))
    })
  }
})

beforeEach(() => {
  requests.length = 0
  fetchResponse = async () => new Response('{}')
  xhrStatus = 200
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

  it.each([
    ['提示自身带 hidden', '<div role="status" hidden>已删除</div>', (el: HTMLElement) => el.removeAttribute('hidden')],
    [
      '外层容器 display: none',
      '<div style="display: none"><div role="status">已删除</div></div>',
      (el: HTMLElement) => (el.style.display = '')
    ]
  ])('复现：%s的提示插入后才显示，返回前已被移除；步骤 click；期望报告显示过的提示', async (_, html, reveal) => {
    document.body.innerHTML = '<button>删除</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.body.insertAdjacentHTML('beforeend', html)
      const inserted = document.body.lastElementChild as HTMLElement
      setTimeout(() => reveal(inserted), 20)
      setTimeout(() => inserted.remove(), 60)
    })
    const run = captureTool()
    const index = await refOf(run, '删除')

    const state = await run({ action: 'click', index })

    expect(document.querySelector('[role="status"]')).toBeNull()
    expect(state.announcements).toEqual(['已删除'])
  })

  it('复现：常驻提示区域显示提示后被隐藏，隐藏期间文字改变；步骤 click；期望报告显示过的提示', async () => {
    document.body.innerHTML = '<button>保存</button><div role="status"></div>'
    document.querySelector('button')!.addEventListener('click', () => {
      const status = document.querySelector<HTMLElement>('[role="status"]')!
      status.textContent = '保存成功'
      setTimeout(() => (status.hidden = true), 20)
      setTimeout(() => (status.textContent = '已关闭'), 40)
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['保存成功'])
  })

  it('复现：同一任务内插入提示又立即移除；步骤 click；期望不报告从未渲染的提示', async () => {
    document.body.innerHTML = '<button>保存</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.body.insertAdjacentHTML('beforeend', '<div role="status">保存成功</div>')
      document.querySelector('[role="status"]')!.remove()
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toBeUndefined()
  })

  it.each([
    ['追加文本节点', (region: HTMLElement) => region.append('已同步')],
    ['修改原有的文本节点', (region: HTMLElement) => ((region.firstChild as Text).data = '已同步')]
  ])('复现：非 atomic 区域直接%s；步骤 click；期望只报告新的文字，不带区域原有的文字', async (_, change) => {
    document.body.innerHTML =
      '<button>同步</button><section aria-live="polite">待同步<span>（共 3 项）</span></section>'
    document.querySelector('button')!.addEventListener('click', () => change(document.querySelector('section')!))
    const run = captureTool()
    const index = await refOf(run, '同步')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['已同步'])
  })

  it('复现：新插入的空弹窗随后才填入文字，返回前已被移除；步骤 click；期望报告填入的文字', async () => {
    document.body.innerHTML = '<button>保存</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>')
      const dialog = document.querySelector('[role="dialog"]')!
      setTimeout(() => (dialog.textContent = '保存成功'), 20)
      setTimeout(() => dialog.remove(), 40)
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['保存成功'])
  })

  it('非 atomic 区域里新插入的提示，其后代文字随后改变时报告整条提示的新文字', async () => {
    document.body.innerHTML = '<button>保存</button><section aria-live="polite"></section>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.querySelector('section')!.insertAdjacentHTML('beforeend', '<div>保存<span>中</span></div>')
      setTimeout(() => (document.querySelector('section span')!.textContent = '成功'), 20)
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['保存成功'])
  })

  it('复现：提示只移除了部分子节点，之后提示的 style 又有变化；步骤 click；期望报告移除前显示的完整文字', async () => {
    document.body.innerHTML = '<button>提交</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.body.insertAdjacentHTML('beforeend', '<div role="status">订单状态：<b>已提交</b></div>')
      const status = document.querySelector<HTMLElement>('[role="status"]')!
      setTimeout(() => status.querySelector('b')!.remove(), 20)
      setTimeout(() => (status.style.transform = 'translateY(1px)'), 40)
    })
    const run = captureTool()
    const index = await refOf(run, '提交')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['订单状态：已提交'])
  })

  it.each([
    [
      '之后新增了可见文字',
      (status: HTMLElement) => {
        status.querySelector('b')!.remove()
        setTimeout(() => (status.querySelector('span')!.textContent = '已完成'), 20)
      },
      '已完成'
    ],
    [
      '同时显示了隐藏的后代',
      (status: HTMLElement) => {
        status.querySelector('b')!.remove()
        status.querySelector('i')!.hidden = false
      },
      '处理中，请稍候'
    ]
  ])('提示移除部分子节点后%s时，报告新的文字', async (_, change, expected) => {
    document.body.innerHTML = '<button>提交</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div role="status"><span>处理中</span><b>…</b><i hidden>，请稍候</i></div>'
      )
      const status = document.querySelector<HTMLElement>('[role="status"]')!
      setTimeout(() => change(status), 20)
    })
    const run = captureTool()
    const index = await refOf(run, '提交')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual([expected])
  })

  it('非 atomic 区域插入注释节点时不报告', async () => {
    document.body.innerHTML = '<button>刷新</button><section aria-live="polite">已是最新</section>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.querySelector('section')!.append(document.createComment('v-if'))
    })
    const run = captureTool()
    const index = await refOf(run, '刷新')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toBeUndefined()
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

  it('常驻提示区域显示提示后又被清空时，报告显示过的文本', async () => {
    document.body.innerHTML = '<button>保存</button><div role="status"></div>'
    document.querySelector('button')!.addEventListener('click', () => {
      const status = document.querySelector('[role="status"]')!
      status.textContent = '保存成功'
      setTimeout(() => (status.textContent = ''), 50)
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(document.querySelector('[role="status"]')!.textContent).toBe('')
    expect(state.announcements).toEqual(['保存成功'])
  })

  it('复现：常驻提示区域的文本节点先写入提示再改为空（Vue 更新 {{ msg }} 的方式）；步骤 click；期望仍报告写入过的提示', async () => {
    document.body.innerHTML = '<button>保存</button><div role="status"></div>'
    const text = document.createTextNode('')
    document.querySelector('[role="status"]')!.appendChild(text)
    document.querySelector('button')!.addEventListener('click', () => {
      text.data = '保存成功'
      setTimeout(() => (text.data = ''), 50)
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(text.data).toBe('')
    expect(state.announcements).toEqual(['保存成功'])
  })

  it('提示内隐藏的后代不进入文本', async () => {
    document.body.innerHTML = '<button>保存</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div role="status"><span aria-hidden="true">check_circle</span>保存成功' +
          '<span hidden>内部说明</span><span style="display: none">调试信息</span></div>'
      )
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['保存成功'])
  })

  it('常驻 live region 容器内追加提示时，只报告新增的提示（Sonner 的结构）', async () => {
    document.body.innerHTML = '<button>领取</button><section aria-live="polite"><ol><li>已领取 A 券</li></ol></section>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.querySelector('ol')!.insertAdjacentHTML('afterbegin', '<li>已领取 B 券</li>')
    })
    const run = captureTool()
    const index = await refOf(run, '领取')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['已领取 B 券'])
  })

  it('复现：内层 role="status" 显示提示后被清空，外层 live region 随后直接追加文字；步骤 click；期望两条提示都报告', async () => {
    document.body.innerHTML = '<button>保存</button><div aria-live="polite"><div role="status"></div></div>'
    document.querySelector('button')!.addEventListener('click', () => {
      const status = document.querySelector('[role="status"]')!
      status.textContent = '草稿已保存'
      setTimeout(() => {
        status.textContent = ''
        document.querySelector('[aria-live]')!.append('已同步')
      }, 50)
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['草稿已保存', '已同步'])
  })

  it.each([
    ['aria-atomic="true"', 'aria-live="polite" aria-atomic="true"'],
    ['role="status"（隐含 atomic）', 'role="status"']
  ])('%s 的容器内追加内容时，报告整个容器的文本', async (_, attrs) => {
    document.body.innerHTML = `<button>下一步</button><p ${attrs}>第 1 步，共 3 步</p>`
    document.querySelector('button')!.addEventListener('click', () => {
      document.querySelector('p')!.insertAdjacentHTML('beforeend', '<span>（已保存）</span>')
    })
    const run = captureTool()
    const index = await refOf(run, '下一步')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['第 1 步，共 3 步（已保存）'])
  })

  it.each([
    ['role="status" 显式设为 off', '<div role="status" aria-live="off"></div>', 'div'],
    ['role="alert" 显式设为 off', '<div role="alert" aria-live="off"></div>', 'div'],
    ['role="status" 内设为 off 的子区域', '<div role="status"><span aria-live="off"></span></div>', 'span']
  ])('复现：%s，动作后区域文字改变；步骤 click；期望不报告屏幕阅读器不播报的文字', async (_, html, target) => {
    document.body.innerHTML = `<button>保存</button>${html}`
    document.querySelector('button')!.addEventListener('click', () => {
      document.querySelector(target)!.textContent = '保存成功'
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toBeUndefined()
  })

  it.each([
    ['设为 off 的容器内的 role="status"', '<div aria-live="off"><p role="status"></p></div>'],
    ['设为 off 的容器内设为 polite 的区域', '<div aria-live="off"><p aria-live="polite"></p></div>'],
    ['aria-live 取值非法的 role="status"（按隐含的 polite）', '<p role="status" aria-live="true"></p>']
  ])('%s 的文字改变时照常报告', async (_, html) => {
    document.body.innerHTML = `<button>保存</button>${html}`
    document.querySelector('button')!.addEventListener('click', () => {
      document.querySelector('p')!.textContent = '保存成功'
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['保存成功'])
  })

  it('复现：插入 aria-live="off" 的提示与视觉隐藏的播报节点（Reka UI 2.5、Radix Toast 1.2.14 的结构）；步骤 click；期望只报告播报节点的文字', async () => {
    document.body.innerHTML = '<button>保存</button><ol aria-label="Notifications"></ol>'
    document.querySelector('button')!.addEventListener('click', () => {
      document
        .querySelector('ol')!
        .insertAdjacentHTML(
          'beforeend',
          '<li role="alert" aria-live="off" aria-atomic="true"><div>保存成功</div><button>撤销</button></li>'
        )
      const announcer = document.createElement('div')
      announcer.setAttribute('role', 'alert')
      announcer.setAttribute('aria-live', 'polite')
      announcer.style.cssText = 'position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0)'
      document.body.appendChild(announcer)
      // 播报节点在之后的帧才写入文字
      setTimeout(() => (announcer.textContent = 'Notification 保存成功 撤销'), 32)
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['Notification 保存成功 撤销'])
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

  it.each([
    ['正好 3 条时不返回 announcementsMore', 3, '', undefined],
    ['5 条不同的提示时列出前 3 条，announcementsMore 为 2', 5, '', 2],
    [
      '隐藏、嵌套与重复的提示不计入 announcementsMore',
      3,
      '<div role="status">提示 1</div><div role="status" hidden>隐藏提示</div>' +
        '<div role="alert">外层<span role="status">内层</span></div>',
      1
    ]
  ])('%s', async (_, count, extra, more) => {
    document.body.innerHTML = '<button>批量操作</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      for (let i = 1; i <= count; i++)
        document.body.insertAdjacentHTML('beforeend', `<div role="status">提示 ${i}</div>`)
      document.body.insertAdjacentHTML('beforeend', extra)
    })
    const run = captureTool()
    const index = await refOf(run, '批量操作')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['提示 1', '提示 2', '提示 3'])
    expect(state.announcementsMore).toBe(more)
  })

  it('提示超过 80 个字符时按字符截断，不拆开 emoji', async () => {
    const long = '成'.repeat(78) + '😀xyz'
    document.body.innerHTML = '<button>保存</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      document.body.insertAdjacentHTML('beforeend', `<div role="status">${long}</div>`)
    })
    const run = captureTool()
    const index = await refOf(run, '保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual(['成'.repeat(78) + '😀…'])
  })

  it('复现：5 条超过 80 个字符的不同提示前 79 个字符相同；步骤 click；期望按完整文本去重，announcementsMore 为 2', async () => {
    const prefix = '成'.repeat(79)
    document.body.innerHTML = '<button>批量保存</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      for (let i = 1; i <= 5; i++)
        document.body.insertAdjacentHTML('beforeend', `<div role="status">${prefix}第 ${i} 行</div>`)
    })
    const run = captureTool()
    const index = await refOf(run, '批量保存')

    const state = await run({ action: 'click', index })

    expect(state.announcements).toEqual([`${prefix}…`, `${prefix}…`, `${prefix}…`])
    expect(state.announcementsMore).toBe(2)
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
  it('复现：点击发出 POST、请求立即完成、页面数秒后才更新；步骤 click；期望结果列出写请求并说明页面可能稍后才更新', async () => {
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
    expect(state.actionNote).toBe(
      '[动作结果] 动作期间发出了 POST /api/submit?…（200），页面快照没有变化。' +
        '页面可能在请求结束数秒后才显示结果，快照没有变化不代表操作没有生效'
    )
    expect(state.actionNote).not.toContain('token')
    expect(state.actionNote).not.toContain('成功')
  })

  it.each([
    ['fetch 收到响应时列出状态码', () => (fetchResponse = async () => new Response('{}', { status: 409 })), '（409）'],
    [
      'fetch 被拒绝时说明未收到响应',
      () => (fetchResponse = async () => Promise.reject(new TypeError('Failed to fetch'))),
      '（未收到响应）'
    ]
  ])('%s', async (_, setup, expected) => {
    setup()
    document.body.innerHTML = '<button>领取</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      window.fetch('api/claim', { method: 'POST' }).catch(() => {})
    })
    const run = captureTool()
    const index = await refOf(run, '领取')

    const state = await run({ action: 'click', index })

    expect(state.actionNote).toContain(`POST /api/claim${expected}`)
  })

  it.each(['https://user:secret@bad host/x', ' https://user:secret@bad host/x', 'https:///user:secret@bad host/x'])(
    '复现：POST 到无法解析且带用户信息的地址 %j 被拒绝；步骤 click；期望 actionNote 不含用户信息',
    async (url) => {
      fetchResponse = async () => Promise.reject(new TypeError('Failed to fetch'))
      document.body.innerHTML = '<button>提交</button>'
      document.querySelector('button')!.addEventListener('click', () => {
        window.fetch(url, { method: 'POST' }).catch(() => {})
      })
      const run = captureTool()
      const index = await refOf(run, '提交')

      const state = await run({ action: 'click', index })

      expect(state.actionNote).toContain('POST [无效地址]（未收到响应）')
      expect(state.actionNote).not.toContain('secret')
    }
  )

  it('复现：<base> 指向不透明地址时 POST 相对地址被拒绝；步骤 click；期望地址为 [无效地址]，不能显示为按页面地址解析的路径', async () => {
    fetchResponse = async () => Promise.reject(new TypeError('Failed to parse URL'))
    const base = document.head.appendChild(document.createElement('base'))
    base.href = 'about:blank'
    document.body.innerHTML = '<button>保存</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      window.fetch('save', { method: 'POST' }).catch(() => {})
    })

    try {
      const run = captureTool()
      const index = await refOf(run, '保存')

      const state = await run({ action: 'click', index })

      expect(state.actionNote).toContain('POST [无效地址]（未收到响应）')
      expect(state.actionNote).not.toContain('/save')
    } finally {
      base.remove()
    }
  })

  it('超过 3 项时说明另有几项不同的请求未列出，相同方法、地址与结果的请求合并为一项', async () => {
    document.body.innerHTML = '<button>批量提交</button>'
    document.querySelector('button')!.addEventListener('click', async () => {
      await Promise.all(['a', 'a', 'b', 'c', 'd', 'e'].map((path) => window.fetch(`api/${path}`, { method: 'POST' })))
    })
    const run = captureTool()
    const index = await refOf(run, '批量提交')

    const state = await run({ action: 'click', index })

    expect(requests).toHaveLength(6)
    expect(state.actionNote).toContain(
      'POST /api/a（200）、POST /api/b（200）、POST /api/c（200），另有 2 项不同的请求未列出，'
    )
  })

  it('XHR 结束时列出状态码', async () => {
    xhrStatus = 500
    document.body.innerHTML = '<button>领取</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', 'api/claim')
      xhr.send()
    })
    const run = captureTool()
    const index = await refOf(run, '领取')

    const state = await run({ action: 'click', index })

    expect(state.actionNote).toContain('POST /api/claim（500）')
  })

  it('页面在 loadend 处理函数里复用 XHR 发出下一个请求时，仍列出上一个请求的状态码', async () => {
    xhrStatus = 201
    document.body.innerHTML = '<button>领取</button>'
    document.querySelector('button')!.addEventListener('click', () => {
      const xhr = new XMLHttpRequest()
      let reused = false
      xhr.addEventListener('loadend', () => {
        if (reused) return
        reused = true
        xhr.open('GET', 'api/coupons')
        xhr.send()
      })
      xhr.open('POST', 'api/claim')
      xhr.send()
    })
    const run = captureTool()
    const index = await refOf(run, '领取')

    const state = await run({ action: 'click', index })

    expect(state.actionNote).toContain('POST /api/claim（201）')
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

  it('responseMode 为 full 时返回 announcements，不返回 actionNote', async () => {
    document.body.innerHTML = '<button>操作</button>'
    document.querySelector('button')!.addEventListener('click', async () => {
      await window.fetch('api/claim', { method: 'POST' })
      document.body.insertAdjacentHTML('beforeend', '<div role="status">领取成功</div>')
      setTimeout(() => document.querySelector('[role="status"]')!.remove(), 20)
    })
    const run = captureTool()
    const index = await refOf(run, '操作')

    const state = await run({ action: 'click', index, responseMode: 'full' })

    expect(state.kind).toBe('full')
    expect(state.announcements).toEqual(['领取成功'])
    expect(state.actionNote).toBeUndefined()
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

  it('复现：页面复用已完成 POST 的 XHR、未调用 open 就再次 send；步骤 click 两次；期望第二次不列出没有发出的请求', async () => {
    const xhr = new XMLHttpRequest()
    let first = true
    const { run, index } = await clickWith(() => {
      if (first) {
        first = false
        xhr.open('POST', 'api/claim')
        xhr.send()
        return
      }
      try {
        xhr.send()
      } catch {
        // 页面自行处理异常
      }
    })

    const second = await run({ action: 'click', index })

    expect(second.content).toBe('# (no changes)')
    expect(second.actionNote).toBeUndefined()
  })

  it('页面在包装前安装的 fetch 封装同步抛错时，请求没有发出，不返回 actionNote', async () => {
    fetchResponse = () => {
      throw new TypeError('请求参数无效')
    }
    const { state } = await clickWith(() => {
      try {
        void window.fetch('api/submit', { method: 'POST' })
      } catch {
        // 页面自行处理异常
      }
    })

    expect(state.content).toBe('# (no changes)')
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
