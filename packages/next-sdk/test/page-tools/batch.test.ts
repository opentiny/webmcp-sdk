import { shimUIEventView } from './ui-event-view-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../../page-tools/page-agent-mask/SimulatorMask', () => ({
  SimulatorMask: class {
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
import { captureTool, read, ref, mockGeometry } from './batch-fixture'
import { PAGE_AGENT_CHAT_END_EVENT } from '../../page-tools/page-agent-tool-event'

beforeEach(() => {
  shimUIEventView()
  document.body.innerHTML = '<input aria-label="甲"><input aria-label="乙"><input aria-label="丙">'
  delete window.__webmcpcli_toolConfig
  mockGeometry()
})
afterEach(() => {
  vi.useRealTimers()
  document.body.removeAttribute('aria-busy')
  vi.unstubAllGlobals()
  window.__nextSdkPageAgentToolEventCleanup?.()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function form() {
  const tool = captureTool()
  const state = read(await tool.execute({ action: 'browserState' }))
  const steps = ['甲', '乙', '丙'].map((name, i) => ({
    id: `field${i}`,
    action: 'fill',
    index: ref(state, name),
    text: `value${i}`
  }))
  return { ...tool, state, steps }
}

describe('顺序批处理真实 DOM 集成', () => {
  it('批填事件顺序、单次 rev 与下一次 diff 链', async () => {
    const { execute, state, steps } = await form()
    const events: string[] = []
    document
      .querySelectorAll('input')
      .forEach((el) =>
        ['input', 'change', 'blur'].forEach((type) => el.addEventListener(type, () => events.push(type)))
      )
    const result = await execute({ action: 'batch', steps, sessionId: state.sessionId, expectedRev: state.rev })
    const snapshot = read(result)
    expect(result.isError).toBeUndefined()
    expect(snapshot.batch).toMatchObject({ status: 'completed', completedCount: 3, remainingStepIds: [] })
    expect(snapshot.rev).toBe(state.rev + 1)
    expect(Array.from(document.querySelectorAll('input')).map((el) => el.value)).toEqual(['value0', 'value1', 'value2'])
    expect(events).toEqual(Array.from({ length: 3 }, () => ['input', 'change', 'blur']).flat())
    const next = read(await execute({ action: 'browserState' }))
    expect(next).toMatchObject({ rev: snapshot.rev + 1, baseRev: snapshot.rev, sessionId: state.sessionId })
  })

  it.each(['smart', 'endOnly', 'each'])('等待策略 %s 与显式 after/none', async (settlePolicy) => {
    const { execute, steps } = await form()
    vi.useFakeTimers()
    const fields = document.querySelectorAll('input')
    fields[0].onchange = () => document.body.setAttribute('aria-busy', 'true')
    const settle = settlePolicy === 'each' ? 'none' : 'after'
    const pending = execute({ action: 'batch', steps: [{ ...steps[0], settle }, steps[1]], settlePolicy })
    await vi.advanceTimersByTimeAsync(250)
    expect(fields[0].value).toBe('value0')
    expect(fields[1].value).toBe(settle === 'none' ? 'value1' : '')
    document.body.removeAttribute('aria-busy')
    await vi.advanceTimersByTimeAsync(500)
    expect(read(await pending).batch.status).toBe('completed')
    expect(fields[1].value).toBe('value1')
  })

  it('复现：步骤一移除第二步目标，部分失败保留 full 并停止第三步', async () => {
    const { execute, steps } = await form()
    document.querySelector('input')!.addEventListener('change', () => document.querySelectorAll('input')[1].remove())
    const result = await execute({ action: 'batch', steps })
    expect(result).toMatchObject({ isError: true, errorCode: 'REF_NOT_PRESENTED' })
    expect(read(result)).toMatchObject({
      kind: 'full',
      batch: { status: 'partial', completedCount: 1, failedStep: { id: 'field1' }, remainingStepIds: ['field2'] }
    })
    expect(document.querySelectorAll('input')[1].value).toBe('')
  })

  it('虚拟列表复用同一节点时 expect 在写值前拦截且不回显实测名称', async () => {
    const { execute, steps } = await form()
    document.querySelectorAll('input')[1].setAttribute('aria-label', '秘密名称')
    const result = await execute({
      action: 'batch',
      steps: [steps[0], { ...steps[1], expect: { role: 'textbox', name: '乙' } }, steps[2]]
    })
    expect(result).toMatchObject({ isError: true, errorCode: 'STEP_EXPECTATION_MISMATCH' })
    expect(read(result).batch.failedStep.message).not.toContain('秘密名称')
    expect(document.querySelectorAll('input')[1].value).toBe('')
  })

  it.each(['dialog', 'error', 'url'])('最后一步批末 settle 期间出现 %s 不能误报 completed', async (kind) => {
    const { execute, steps } = await form()
    document.querySelector('input')!.addEventListener('change', () =>
      setTimeout(() => {
        if (kind === 'url') history.replaceState(null, '', '#batch-changed')
        else
          document.body.insertAdjacentHTML(
            'beforeend',
            kind === 'dialog'
              ? '<div role="dialog" style="position:fixed;z-index:1000">请确认是否继续操作</div>'
              : '<div role="alert">填写内容存在错误</div>'
          )
      }, 50)
    )
    const result = await execute({ action: 'batch', steps: [steps[0]] })
    expect(result).toMatchObject({ isError: true, errorCode: 'BATCH_INTERRUPTED' })
    expect(read(result).batch).toMatchObject({
      status: 'partial',
      completedCount: 1,
      interruptedReason: kind === 'dialog' ? 'dialog_opened' : kind === 'error' ? 'validation_error' : 'url_changed'
    })
    history.replaceState(null, '', '/')
  })

  it.each(['light-class', 'shadow-style', 'shadow-data-state', 'aria-invalid', 'role-alert', 'dynamic-shadow'])(
    '等待期同节点隐藏后重现与新增 shadow：%s',
    async (kind) => {
      const { execute, steps } = await form()
      const host = document.createElement('section')
      document.body.append(host)
      const root = kind.startsWith('shadow') ? host.attachShadow({ mode: 'open' }) : host
      const el = document.createElement('div')
      el.textContent = '已有校验错误内容'
      el.setAttribute(kind === 'aria-invalid' ? 'aria-invalid' : 'role', kind === 'aria-invalid' ? 'true' : 'alert')
      root.append(el)
      const style = document.createElement('style')
      style.textContent = '.closed,[data-state="closed"] { display:none }'
      root.prepend(style)
      document.querySelector('input')!.addEventListener('change', () => {
        setTimeout(() => {
          if (kind === 'aria-invalid') el.removeAttribute('aria-invalid')
          else if (kind === 'role-alert') el.removeAttribute('role')
          else if (kind === 'shadow-data-state') el.setAttribute('data-state', 'closed')
          else if (kind === 'shadow-style') el.style.display = 'none'
          else el.className = 'closed'
        }, 30)
        setTimeout(() => {
          if (kind === 'dynamic-shadow') {
            host.attachShadow({ mode: 'open' }).innerHTML = '<div role="alert">新增影子错误内容</div>'
          } else if (kind === 'aria-invalid') el.setAttribute('aria-invalid', 'true')
          else if (kind === 'role-alert') el.setAttribute('role', 'alert')
          else if (kind === 'shadow-data-state') el.setAttribute('data-state', 'open')
          else if (kind === 'shadow-style') el.style.display = 'block'
          else el.className = ''
        }, 70)
      })
      const result = await execute({ action: 'batch', steps: [steps[0], steps[1]], settlePolicy: 'each' })
      expect(result).toMatchObject({ isError: true, errorCode: 'BATCH_INTERRUPTED' })
      expect(read(result).batch.completedCount).toBe(1)
    }
  )

  it('始终可见的旧错误仅改文案不误停；相同文本的新节点必须停', async () => {
    const { execute, steps } = await form()
    const old = document.createElement('div')
    old.setAttribute('role', 'alert')
    old.textContent = '已有错误消息'
    document.body.append(old)
    document.querySelector('input')!.addEventListener('change', () => {
      old.textContent = '旧错误的新文案'
    })
    expect(read(await execute({ action: 'batch', steps: [steps[0]] })).batch.status).toBe('completed')
    document.querySelector('input')!.addEventListener('change', () => document.body.append(old.cloneNode(true)))
    expect(read(await execute({ action: 'batch', steps: [steps[0], steps[1]] })).batch.interruptedReason).toBe(
      'validation_error'
    )
  })

  it.each(['endTurn', 'reset', 'register'])('等待期 %s 取消不向新会话写回', async (kind) => {
    const { execute, steps, handle } = await form()
    let replacement: ReturnType<typeof captureTool> | undefined
    document.querySelector('input')!.addEventListener('change', () =>
      setTimeout(() => {
        if (kind === 'endTurn') window.dispatchEvent(new Event(PAGE_AGENT_CHAT_END_EVENT))
        else if (kind === 'reset') handle.resetSession()
        else replacement = captureTool()
      }, 40)
    )
    const result = await execute({ action: 'batch', steps, settlePolicy: 'each' })
    expect(result).toMatchObject({ isError: true, errorCode: 'SESSION_RESET' })
    expect(read(result).batch.status).toBe('cancelled')
    expect(document.querySelectorAll('input')[1].value).toBe('')
    const next = read(await (replacement?.execute ?? execute)({ action: 'browserState' }))
    expect(next.rev).toBe(kind === 'endTurn' ? 2 : 1)
  })

  it('网络/加载阶段耗尽预算后立即 timeout，保留已执行计数', async () => {
    const { execute, steps } = await form()
    document.querySelector('input')!.addEventListener('change', () => document.body.setAttribute('aria-busy', 'true'))
    vi.useFakeTimers()
    const done = vi.fn()
    const pending = execute({ action: 'batch', steps, timeoutMs: 500, settlePolicy: 'each' })
    void pending.then(done)
    await vi.advanceTimersByTimeAsync(499)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalledOnce()
    const result = await pending
    expect(result).toMatchObject({ isError: true, errorCode: 'BATCH_TIMEOUT' })
    expect(read(result).batch).toMatchObject({
      status: 'timeout',
      completedCount: 1,
      remainingStepIds: ['field1', 'field2']
    })
    document.body.removeAttribute('aria-busy')
  })

  it('密码和敏感引用链在成功、expect失败、动作异常路径不泄漏', async () => {
    document.body.innerHTML =
      '<input type="password" aria-label="密码"><input aria-label="普通"><button aria-labelledby="secret">提交</button><input id="secret" type="password" value="initial-secret">'
    const { execute } = captureTool()
    const state = read(await execute({ action: 'browserState' }))
    const password = ref(state, '密码')
    const field = document.querySelector('input')!
    const step = { action: 'fill', index: password, text: 'private-secret' }
    const success = await execute({ action: 'batch', steps: [step] })
    expect(read(success).batch).toMatchObject({ status: 'completed', completedCount: 1 })
    expect(field.value).toBe('private-secret')
    const mismatch = await execute({ action: 'batch', steps: [{ ...step, expect: { name: 'incorrect' } }] })
    expect(mismatch.errorCode).toBe('STEP_EXPECTATION_MISMATCH')
    expect(read(mismatch).batch.failedStep.status).toBe('failed')
    vi.spyOn(field, 'focus').mockImplementation(() => {
      throw new Error('synthetic-marker')
    })
    const failed = await execute({ action: 'batch', steps: [step] })
    expect(field.focus).toHaveBeenCalledOnce()
    expect(read(failed).batch).toMatchObject({
      status: 'partial',
      interruptedReason: 'step_failed',
      failedStep: { status: 'failed' }
    })
    expect(JSON.stringify([success, mismatch, failed])).not.toMatch(/private-secret|initial-secret|synthetic-marker/)
  })
})

it('复现：父 button 语义序列化合并到白名单 span 的 ref；expect 使用已呈现语义且动态变化仍拦截', async () => {
  document.body.innerHTML = '<div role="button"><span id="inner">保存</span></div>'
  const { execute } = captureTool({ a11yConfig: { whitelist: ['#inner'] } })
  const state = read(await execute({ action: 'browserState' }))
  const index = ref(state, '保存')
  const click = vi.fn()
  document.querySelector('div')!.addEventListener('click', click)
  const result = await execute({
    action: 'batch',
    steps: [{ action: 'click', index, expect: { role: 'button', name: '保存' } }]
  })
  expect(result.isError).toBeUndefined()
  expect(click).toHaveBeenCalledOnce()
  document.querySelector('div')!.setAttribute('role', 'link')
  expect(
    (await execute({ action: 'batch', steps: [{ action: 'click', index, expect: { role: 'button', name: '保存' } }] }))
      .errorCode
  ).toBe('STEP_EXPECTATION_MISMATCH')
})

it('复现：Static-Lift 混合子树的 expect.name 与实际序列化顺序一致', async () => {
  document.body.innerHTML = '<div id="panel" style="cursor:pointer">前<span>中</span>后<button>内钮</button></div>'
  const { execute } = captureTool()
  const state = read(await execute({ action: 'browserState' }))
  const index = ref(state, '中 前 后')
  const result = await execute({ action: 'batch', steps: [{ action: 'hover', index, expect: { name: '中 前 后' } }] })
  expect(result.isError).toBeUndefined()
})

it.each(['dialog', 'error'])('复现：旧 %s 始终可见，文案暂时低于展示阈值不能误判隐藏重现', async (kind) => {
  const { execute, steps } = await form()
  const old = document.createElement('div')
  old.setAttribute('role', kind === 'dialog' ? 'dialog' : 'alert')
  if (kind === 'dialog') old.style.cssText = 'position:fixed;z-index:1000'
  old.textContent = '已有阻塞节点的文案'
  document.body.append(old)
  document.querySelector('input')!.addEventListener('change', () => {
    setTimeout(() => {
      old.textContent = '短'
    }, 30)
    setTimeout(() => {
      old.textContent = '同一节点修改后的文案'
    }, 70)
  })
  const result = await execute({ action: 'batch', steps: [steps[0]], settlePolicy: 'each' })
  expect(result.isError).toBeUndefined()
})

it.each([false, true])(
  '复现：嵌套校验错误外层退出匹配不视为新增，内层真正重现仍中断（reappear=%s）',
  async (reappear) => {
    const { execute, steps } = await form()
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div role="alert" id="outer"><div aria-invalid="true" id="inner">已有错误内容</div></div>'
    )
    document.querySelector('input')!.addEventListener('change', () => {
      setTimeout(() => {
        document.querySelector('#outer')!.removeAttribute('role')
        if (reappear) document.querySelector('#inner')!.removeAttribute('aria-invalid')
      }, 30)
      if (reappear) setTimeout(() => document.querySelector('#inner')!.setAttribute('aria-invalid', 'true'), 70)
    })
    const result = await execute({ action: 'batch', steps: [steps[0]] })
    if (reappear) expect(result.errorCode).toBe('BATCH_INTERRUPTED')
    else expect(result.isError).toBeUndefined()
  }
)

it.each(['browserState', 'searchTree'])('复现：业务独立构树不能覆盖工具 %s 已呈现ref的语义来源', async (entry) => {
  document.body.innerHTML = '<div role="button"><span id="inner">保存</span></div>'
  const { execute } = captureTool({ a11yConfig: { whitelist: ['#inner'] } })
  const state = read(await execute({ action: 'browserState' }))
  if (entry === 'searchTree') await execute({ action: 'searchTree', query: '保存' })
  const { buildA11yTree, searchA11yTree } = await import('../../page-tools/a11y-tree')
  const options = { whitelist: ['#inner'], roles: [{ selector: '#inner', role: 'button' }] }
  buildA11yTree(document.body, options)
  searchA11yTree('保存', document.body, options)
  const result = await execute({
    action: 'batch',
    steps: [{ action: 'hover', index: ref(state, '保存'), expect: { role: 'button', name: '保存' } }]
  })
  expect(result.isError).toBeUndefined()
})

it.each(['hidden', 'aria-hidden', 'blacklist'])('复现：祖先 %s 后仍连接的 ref 不得通过 expect', async (mode) => {
  document.body.innerHTML = '<div><input aria-label="姓名"></div>'
  const { execute } = captureTool({ a11yConfig: { blacklist: ['.blocked'] } })
  const state = read(await execute({ action: 'browserState' }))
  const parent = document.querySelector('div')!
  if (mode === 'blacklist') parent.className = 'blocked'
  else parent.setAttribute(mode, 'true')
  const result = await execute({
    action: 'batch',
    steps: [{ action: 'fill', index: ref(state, '姓名'), text: 'wrong', expect: { role: 'textbox' } }]
  })
  expect(result.errorCode).toBe('STEP_EXPECTATION_MISMATCH')
  expect(document.querySelector('input')!.value).toBe('')
})

it('复现：禁用按钮可 hover 查看提示，但不可 click', async () => {
  document.body.innerHTML = '<button title="说明">保存</button>'
  const { execute } = captureTool()
  const state = read(await execute({ action: 'browserState' }))
  const index = ref(state, '保存')
  const button = document.querySelector('button')!
  button.disabled = true
  const hover = vi.fn()
  button.addEventListener('pointerover', hover)
  const result = await execute({
    action: 'batch',
    steps: [
      { action: 'hover', index },
      { action: 'click', index }
    ]
  })
  expect(hover).toHaveBeenCalledOnce()
  expect(read(result).batch).toMatchObject({ completedCount: 1, failedStep: { action: 'click' } })
})

it('复现：静态页面等待期间不应每 10ms 重新扫描弹窗', async () => {
  const { execute } = captureTool()
  const state = read(await execute({ action: 'browserState' }))
  document.querySelector('input')!.onchange = () => {
    document.body.insertAdjacentHTML('beforeend', '<div role="progressbar"></div>')
  }
  vi.useFakeTimers()
  const done = vi.fn()
  const query = vi.spyOn(document, 'querySelectorAll')
  const pending = execute({
    action: 'batch',
    timeoutMs: 600,
    steps: [{ action: 'fill', index: ref(state, '甲'), text: 'x' }]
  })
  void pending.then(done)
  await vi.advanceTimersByTimeAsync(250)
  expect(done).not.toHaveBeenCalled()
  const count = () => query.mock.calls.filter(([selector]) => String(selector).includes('dialog')).length
  const initial = count()
  await vi.advanceTimersByTimeAsync(150)
  expect(done).not.toHaveBeenCalled()
  const extra = count() - initial
  await vi.advanceTimersByTimeAsync(200)
  expect((await pending).errorCode).toBe('BATCH_TIMEOUT')
  expect(initial).toBeGreaterThan(0)
  expect(extra).toBe(0)
})

it('复现：全屏应用 body 高度为零时，expect 与从 body 子节点开始的快照一致', async () => {
  document.body.style.cssText = 'height:0px;overflow-y:hidden'
  document.body.innerHTML = '<main style="position:fixed;inset:0"><input aria-label="姓名"></main>'
  try {
    const { execute } = captureTool()
    const state = read(await execute({ action: 'browserState' }))
    const result = await execute({
      action: 'batch',
      steps: [{ action: 'fill', index: ref(state, '姓名'), text: 'ok', expect: { role: 'textbox' } }]
    })
    expect(result.errorCode).toBeUndefined()
    expect(document.querySelector('input')!.value).toBe('ok')
  } finally {
    document.body.removeAttribute('style')
  }
})

it('复现：最后一步已完整等待时仍应返回整批的动作提示', async () => {
  const { execute, steps } = await form()
  document.querySelector('input')!.addEventListener('input', () => {
    document.body.insertAdjacentHTML('beforeend', '<div role="status">保存成功</div>')
  })
  const result = read(await execute({ action: 'batch', steps: steps.slice(0, 2), settlePolicy: 'each' }))
  expect(result.batch.status).toBe('completed')
  expect(result.announcements).toContain('保存成功')
})

it('复现：fast 批处理按选项文字优先匹配，保留多选框已选项', async () => {
  document.body.innerHTML = `<select multiple aria-label="地区"><option selected value="杭州">上海</option>
    <option value="hz">杭州</option></select>`
  const { execute } = captureTool()
  const index = ref(read(await execute({ action: 'browserState' })), '地区')
  const steps = [{ action: 'select', index, text: '杭州' }]
  const result = read(await execute({ action: 'batch', steps }))
  expect(result.batch.status).toBe('completed')
  expect(Array.from(document.querySelector('select')!.selectedOptions, (o) => o.value)).toEqual(['杭州', 'hz'])
})

it('复现：batch expect 与快照一样排除外部 label 内的黑名单文字', async () => {
  document.body.innerHTML = '<label for="name">姓名<span class="blocked">忽略</span></label><input id="name">'
  const { execute } = captureTool({ a11yConfig: { blacklist: ['.blocked'] } })
  const state = read(await execute({ action: 'browserState' }))
  const result = await execute({
    action: 'batch',
    steps: [
      {
        action: 'fill',
        index: Number(state.content.match(/textbox #(\d+)/)[1]),
        text: 'wrong',
        expect: { name: '忽略' }
      }
    ]
  })
  expect(result.errorCode).toBe('STEP_EXPECTATION_MISMATCH')
  expect(document.querySelector('input')!.value).toBe('')
})

it('复现：iframe 移除后旧文档的 ref 不能继续在批处理中执行', async () => {
  document.body.innerHTML = '<iframe></iframe>'
  const frame = document.querySelector('iframe')!
  frame.contentDocument!.body.innerHTML = '<input aria-label="收件人">'
  const { execute } = captureTool()
  const state = read(await execute({ action: 'browserState' }))
  frame.remove()
  const result = await execute({
    action: 'batch',
    steps: [{ action: 'fill', index: ref(state, '收件人'), text: 'wrong' }]
  })
  expect(result.errorCode).toBe('REF_NOT_PRESENTED')
})

it.each(['frame', 'body', 'ancestor', 'blacklist', 'visible'])(
  '复现：嵌套同源 iframe 的 expect 应检查外层可见性与黑名单（%s）',
  async (mode) => {
    document.body.innerHTML = '<section><iframe></iframe></section>'
    const outer = document.querySelector('iframe')!
    const inner = outer.contentDocument!.createElement('iframe')
    outer.contentDocument!.body.append(inner)
    inner.contentDocument!.body.innerHTML = '<input aria-label="收件人">'
    const input = inner.contentDocument!.querySelector('input')!
    const { execute } = captureTool({ a11yConfig: { blacklist: ['.blocked'] } })
    const state = read(await execute({ action: 'browserState' }))
    const index = ref(state, '收件人')
    if (mode === 'frame') outer.hidden = true
    if (mode === 'body') outer.contentDocument!.body.hidden = true
    if (mode === 'ancestor') outer.parentElement!.setAttribute('aria-hidden', 'true')
    if (mode === 'blacklist') outer.className = 'blocked'
    const result = await execute({
      action: 'batch',
      steps: [{ action: 'fill', index, text: '测试', expect: { name: '收件人' } }]
    })
    if (mode === 'visible') {
      expect(read(result).batch.status).toBe('completed')
      expect(input.value).toBe('测试')
    } else {
      expect(result.errorCode).toBe('STEP_EXPECTATION_MISMATCH')
      expect(input.value).toBe('')
    }
  }
)

it('复现：快照采集抛错仍保留已执行步骤与安全回执', async () => {
  const { handleBatch } = await import('../../page-tools/handlers/batch')
  const result = await handleBatch(
    { action: 'batch', steps: [{ action: 'fill', text: 'secret', index: 0 }] } as any,
    {
      getRef: () => document.querySelector('input'),
      isStale: () => false,
      buildBrowserStateResponse: async () => {
        throw new Error('secret')
      }
    } as any,
    Date.now()
  )
  expect(result).toMatchObject({ isError: true, errorCode: 'BATCH_INTERRUPTED' })
  expect(read(result).batch).toMatchObject({ status: 'partial', completedCount: 1, remainingStepIds: [] })
  expect(JSON.stringify(result)).not.toContain('secret')
})

it('复现：角色规则中的换行按实际呈现名称匹配', async () => {
  document.body.innerHTML = '<button>保存</button>'
  const { execute } = captureTool({
    a11yConfig: { roles: [{ selector: 'button', role: 'button', name: 'Save\nnow' }] }
  })
  const index = ref(read(await execute({ action: 'browserState' })), 'Save now')
  const result = await execute({ action: 'batch', steps: [{ action: 'click', index, expect: { name: 'Save now' } }] })
  expect(read(result).batch.status).toBe('completed')
})

it('复现：500ms 预算内无原生滚动范围仍派发 wheel，instant 不执行额外清理', async () => {
  const { execute } = captureTool()
  const index = ref(read(await execute({ action: 'browserState' })), '甲')
  const wheel = vi.fn()
  document.querySelector('input')!.addEventListener('wheel', wheel)
  const stop = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  const result = await execute({ action: 'batch', timeoutMs: 500, steps: [{ action: 'scroll', index, down: true }] })
  expect(read(result).batch.status).toBe('completed')
  expect(wheel).toHaveBeenCalledOnce()
  expect(stop).not.toHaveBeenCalled()
  expect(read(await execute({ action: 'batch', steps: [{ action: 'scroll', index, percent: 0 }] })).batch.status).toBe(
    'completed'
  )
  expect(stop).toHaveBeenCalledOnce()
})

it('复现：批次期间观察到整页跳转但 URL 仍未变化，不再写下一字段', async () => {
  const nav = Object.assign(new EventTarget(), { transition: null })
  vi.stubGlobal('navigation', nav)
  const { execute, steps } = await form()
  const fields = document.querySelectorAll('input')
  fields[0].addEventListener('change', () =>
    nav.dispatchEvent(
      Object.assign(new Event('navigate'), {
        destination: { url: new URL('/new?token=test', location.href).href, sameDocument: false },
        downloadRequest: null,
        signal: new AbortController().signal
      })
    )
  )
  const result = await execute({ action: 'batch', steps, settlePolicy: 'endOnly' })
  expect(result).toMatchObject({ isError: true, errorCode: 'BATCH_INTERRUPTED' })
  expect(read(result).batch).toMatchObject({
    status: 'partial',
    completedCount: 1,
    interruptedReason: 'navigation_pending'
  })
  expect(fields[1].value).toBe('')
  expect(fields[2].value).toBe('')
})

it('复现：批处理 pagehide 后旧页面恢复，剩余字段不得写入', async () => {
  const { execute, steps } = await form()
  const fields = document.querySelectorAll('input')
  fields[0].addEventListener('change', () => window.dispatchEvent(new Event('pagehide')))
  const result = await execute({ action: 'batch', steps })
  expect(result).toMatchObject({
    isError: true,
    errorCode: 'BATCH_INTERRUPTED',
    error: expect.stringContaining('剩余步骤执行状态未知')
  })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(fields[1].value).toBe('')
  expect(fields[2].value).toBe('')
})

it('复现：显式 ready 仍等待已在上一普通步骤用尽2秒预算的加载指示', async () => {
  const { execute, steps } = await form()
  vi.useFakeTimers()
  const fields = document.querySelectorAll('input')
  fields[0].addEventListener('change', () => {
    document.body.setAttribute('aria-busy', 'true')
    setTimeout(() => document.body.removeAttribute('aria-busy'), 3500)
  })
  const pending = execute({
    action: 'batch',
    settlePolicy: 'each',
    timeoutMs: 6000,
    steps: [steps[0], { ...steps[1], settle: 'ready' }, steps[2]]
  })
  await vi.advanceTimersByTimeAsync(2400)
  // 第一普通步骤等待上限已到，第二步进入 ready，第三步不得提前执行。
  expect(fields[1].value).toBe('value1')
  expect(fields[2].value).toBe('')
  await vi.advanceTimersByTimeAsync(1800)
  const result = read(await pending)
  expect(result.batch).toMatchObject({ status: 'completed', completedCount: 3 })
  expect(result.batch.steps[0].waitResult).toContain('aria-busy')
  expect(result.batch.steps[1].waitResult).toBeUndefined()
  expect(fields[2].value).toBe('value2')
})

it('复现：ready 在持续 DOM 变更时不把600ms普通静默上限当成业务就绪', async () => {
  const { execute, steps } = await form()
  vi.useFakeTimers()
  const fields = document.querySelectorAll('input')
  fields[0].addEventListener('change', () => {
    const indicator = document.createElement('div')
    document.body.appendChild(indicator)
    const timer = setInterval(() => indicator.classList.toggle('changing'), 40)
    setTimeout(() => clearInterval(timer), 900)
  })
  const pending = execute({ action: 'batch', timeoutMs: 2500, steps: [{ ...steps[0], settle: 'ready' }, steps[1]] })
  await vi.advanceTimersByTimeAsync(700)
  expect(fields[1].value).toBe('')
  await vi.advanceTimersByTimeAsync(700)
  expect(read(await pending).batch.status).toBe('completed')
  expect(fields[1].value).toBe('value1')
})
