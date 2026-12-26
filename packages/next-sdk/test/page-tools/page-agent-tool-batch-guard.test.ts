import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { zodToJsonSchema } from 'zod-to-json-schema'
vi.mock('../../page-tools/page-agent-mask/SimulatorMask', () => ({
  SimulatorMask: class {
    show() {}
    hide() {}
    dispose() {}
    removeBorderElement() {}
    borderElement() {}
    setCursorPosition() {}
  }
}))
import { captureTool, read, ref } from './batch-fixture'
import { inputSchema } from '../../page-tools/schema'
import { setPageAgentToolConfig } from '../../page-tools/tool-config'
import { getExecutionCoordinator, newSessionId } from '../../page-tools/utils/execution-coordinator'
import { PAGE_AGENT_TOOL_CALL_EVENT, PAGE_AGENT_TOOL_RESULT_EVENT } from '../../page-tools/page-agent-tool-event'

beforeEach(() => {
  document.body.innerHTML = '<input aria-label="姓名">'
  delete window.__webmcpcli_toolConfig
})
const listeners = new Set<EventListener>()
let requestSeq = 0
afterEach(() => {
  for (const listener of listeners) window.removeEventListener(PAGE_AGENT_TOOL_RESULT_EVENT, listener)
  listeners.clear()
  vi.useRealTimers()
  window.__nextSdkPageAgentToolEventCleanup?.()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})
function eventCall(args: unknown): Promise<any> {
  return new Promise((resolve) => {
    const requestId = `test-${++requestSeq}`
    const listener = (event: Event) => {
      const detail = (event as CustomEvent).detail
      if (detail.requestId !== requestId) return
      window.removeEventListener(PAGE_AGENT_TOOL_RESULT_EVENT, listener)
      listeners.delete(listener)
      resolve(detail.data)
    }
    listeners.add(listener)
    window.addEventListener(PAGE_AGENT_TOOL_RESULT_EVENT, listener)
    window.dispatchEvent(new CustomEvent(PAGE_AGENT_TOOL_CALL_EVENT, { detail: { data: args, requestId } }))
  })
}
async function ready() {
  const tool = captureTool()
  const state = read(await tool.execute({ action: 'browserState' }))
  return { ...tool, state, steps: [{ action: 'fill', index: ref(state, '姓名'), text: 'new' }] }
}

describe('batch 入口、页面锁与会话隔离', () => {
  it('JSON Schema 序列化保留五种步骤与必需字段', () => {
    const schema: any = zodToJsonSchema(inputSchema)
    expect(schema.properties.action.enum).toContain('batch')
    const variants = schema.properties.steps.items.anyOf
    expect(variants.map((v: any) => v.properties.action.const)).toEqual(['click', 'fill', 'select', 'hover', 'scroll'])
    expect(variants[1].required).toContain('text')
    expect(variants[0].properties.settle.enum).toContain('ready')
  })

  it.each([
    { action: 'batch' },
    { action: 'batch', steps: [] },
    { action: 'batch', steps: [{ action: 'executeJavascript', script: 'bad' }] },
    { action: 'batch', steps: [{ action: 'fill', index: -1, text: 'secret' }] },
    { action: 'batch', steps: [{ action: 'scroll' }] },
    { action: 'batch', steps: [{ action: 'click', index: 0 }], timeoutMs: 1 },
    { action: 'batch', steps: Array.from({ length: 51 }, () => ({ action: 'click', index: 0 })) }
  ])('双入口非法输入一致零副作用', async (args) => {
    const { execute } = await ready()
    const a = await execute(args)
    const b = await eventCall(args)
    expect(a).toMatchObject({ isError: true, errorCode: 'INVALID_BATCH_INPUT' })
    expect(b).toMatchObject({ success: false, errorCode: 'INVALID_BATCH_INPUT', result: a })
    expect(document.querySelector('input')!.value).toBe('')
  })

  it('同 expectedRev 两个并发批次，后者获锁后返回过期且不推进 rev', async () => {
    const { execute, state, steps } = await ready()
    const args = { action: 'batch', steps, expectedRev: state.rev, sessionId: state.sessionId }
    const [a, b] = await Promise.all([execute(args), execute(args)])
    expect(read(a).rev).toBe(state.rev + 1)
    expect(b.errorCode).toBe('STALE_BATCH_CONTEXT')
    expect(read(b).rev).toBe(state.rev + 1)
  })

  it('排队时限额变化立即生效；无 DOM 读取或状态发布', async () => {
    const { execute, state, steps } = await ready()
    let release!: () => void
    getExecutionCoordinator().queueTail = new Promise((resolve) => {
      release = resolve
    })
    const pending = execute({ action: 'batch', steps: [...steps, { ...steps[0], text: 'second' }] })
    setPageAgentToolConfig({ maxStepsPerBatch: 1 })
    release()
    const result = await pending
    expect(result.errorCode).toBe('INVALID_BATCH_INPUT')
    expect(read(result).rev).toBe(state.rev)
    expect(document.querySelector('input')!.value).toBe('')
  })

  it('过期 sessionId 零副作用拒绝，reset 与同毫秒多副本唯一', async () => {
    const { execute, state, steps, handle } = await ready()
    handle.resetSession()
    expect((await execute({ action: 'batch', steps, sessionId: state.sessionId })).errorCode).toBe(
      'STALE_BATCH_CONTEXT'
    )
    const ids = new Set<string>()
    vi.spyOn(Date, 'now').mockReturnValue(100)
    for (let i = 0; i < 50; i++) ids.add(newSessionId())
    vi.resetModules()
    const anotherCopy = await import('../../page-tools/utils/execution-coordinator')
    ids.add(anotherCopy.newSessionId())
    expect(ids.size).toBe(51)
    expect(anotherCopy.getExecutionCoordinator()).toBe(getExecutionCoordinator())
  })

  it('batch 与独立脚本串行，脚本只看见批末值；重注册后的旧排队调用失效', async () => {
    const { execute, steps } = await ready()
    vi.useFakeTimers()
    const field = document.querySelector('input')!
    field.onchange = () => field.setAttribute('aria-busy', 'true')
    const pending = execute({ action: 'batch', steps })
    const script = execute({ action: 'executeJavascript', script: '(document.querySelector("input").dataset.started = "yes", document.querySelector("input").value)' })
    await vi.advanceTimersByTimeAsync(250)
    expect(field.value).toBe('new')
    expect(field.dataset.started).toBeUndefined()
    field.removeAttribute('aria-busy')
    await vi.advanceTimersByTimeAsync(500)
    expect(read(await pending).batch.status).toBe('completed')
    expect(field.dataset.started).toBe('yes')
    vi.useRealTimers()
    expect(JSON.stringify(await script)).toContain('new')
    let release!: () => void
    getExecutionCoordinator().queueTail = new Promise((resolve) => {
      release = resolve
    })
    const stale = execute({ action: 'batch', steps })
    const newer = captureTool()
    release()
    expect((await stale).errorCode).toBe('SESSION_RESET')
    expect(read(await newer.execute({ action: 'browserState' })).rev).toBe(1)
  })

  it.each(['partial', 'timeout', 'cancelled'])('事件桥完整透传 %s 回执与失败外壳', async (status) => {
    const { state, steps, handle } = await ready()
    let args: any = { action: 'batch', steps: [{ ...steps[0], index: 999 }] }
    if (status === 'timeout') {
      document.querySelector('input')!.addEventListener('change', () => document.body.setAttribute('aria-busy', 'true'))
      args = { action: 'batch', steps, timeoutMs: 500 }
    }
    if (status === 'cancelled') {
      document.querySelector('input')!.addEventListener('change', () => setTimeout(() => handle.resetSession(), 20))
      args = { action: 'batch', steps }
    }
    const result = await eventCall(args)
    expect(result.success).toBe(false)
    expect(result.result.isError).toBe(true)
    expect(read(result.result).batch.status).toBe(status)
    if (status !== 'cancelled') expect(read(result.result).kind).toBe('full')
    document.body.removeAttribute('aria-busy')
  })
})

it('复现：锁外结构校验失败仍含当前url/rev/sessionId，双入口一致且不推进版本', async () => {
  const { execute, state } = await ready()
  const invalid = { action: 'batch', steps: [] }
  const direct = await execute(invalid)
  expect(read(direct)).toMatchObject({
    errorCode: 'INVALID_BATCH_INPUT',
    url: location.href,
    rev: state.rev,
    sessionId: state.sessionId
  })
  expect((await eventCall(invalid)).result).toEqual(direct)
  expect(read(await execute({ action: 'browserState' })).rev).toBe(state.rev + 1)
})

it('复现：跳过非polyfill注册不能推进全局注册代次，原工具与reset句柄继续有效', async () => {
  const { execute, handle } = await ready()
  const webmcp = await import('../../page-tools/initialize-builtin-WebMCP')
  const { registerPageAgentTool } = await import('../../page-tools/page-agent-tool')
  const coordinator = getExecutionCoordinator()
  const originalId = coordinator.activeRegistrationId
  const reset = window.__pageAgentResetSession
  vi.spyOn(webmcp, 'isBuiltinWebMCPPolyfill').mockReturnValueOnce(false)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const config = window.__webmcpcli_toolConfig
  registerPageAgentTool({ maxStepsPerBatch: 1 })
  expect(window.__webmcpcli_toolConfig).toBe(config)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('跳过原生'))
  expect(coordinator.activeRegistrationId).toBe(originalId)
  expect(window.__pageAgentResetSession).toBe(reset)
  expect((await execute({ action: 'browserState' })).errorCode).toBeUndefined()
  handle.resetSession()
  expect(read(await execute({ action: 'browserState' })).rev).toBe(1)
})

it('复现：脚本挂起 30 秒后返回错误，排队的页面状态继续执行', async () => {
  const { execute } = captureTool()
  vi.useFakeTimers()
  try {
    const script = execute({ action: 'executeJavascript', script: 'return new Promise(() => {})' })
    const state = execute({ action: 'browserState' })
    const done = vi.fn()
    void state.then(done)
    await vi.advanceTimersByTimeAsync(29999)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await script).toMatchObject({ isError: true })
    expect(read(await state).rev).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})

it('复现：clipboard 不清理其他动作的指针边框', async () => {
  const { execute } = captureTool()
  const mask = window.__pageAgentSimulatorMask!
  const clear = vi.spyOn(mask, 'removeBorderElement')
  await execute({ action: 'clipboard' })
  expect(clear).not.toHaveBeenCalled()
})

it('复现：脚本超时在事件入口也必须为失败并透传完整结果', async () => {
  captureTool()
  vi.useFakeTimers()
  try {
    const response = eventCall({ action: 'executeJavascript', script: 'return new Promise(() => {})' })
    await vi.advanceTimersByTimeAsync(30000)
    const data = await response
    expect(data).toMatchObject({
      success: false,
      error: expect.stringContaining('超时'),
      result: { isError: true, error: data.error, content: [{ type: 'text', text: data.error }] }
    })
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  { action: 'click', index: 0, expect: {} },
  { action: 'click', index: 0, expect: { name: '   ' } },
  { action: 'click', index: 0, expect: { role: '\t' } },
  { action: 'click', index: 0, expect: { nmae: '姓名' } },
  { action: 'click', index: 0, expect: { role: 'textbox', nmae: '姓名' } },
  { action: 'scroll', percent: 50, expect: { name: '姓名' } }
])('复现：无效 expect 必须在两个入口执行首步前拒绝整批 %j', async (step) => {
  const { execute, steps, state } = await ready()
  const args = { action: 'batch', steps: [...steps, step] }
  const direct = await execute(args)
  expect(direct).toMatchObject({ isError: true, errorCode: 'INVALID_BATCH_INPUT' })
  expect(read(direct).rev).toBe(state.rev)
  expect(await eventCall(args)).toMatchObject({ success: false, errorCode: 'INVALID_BATCH_INPUT', result: direct })
  expect(document.querySelector('input')!.value).toBe('')
})

it('复现：短批次在前序脚本持锁时准时返回，不能解锁队列或事后执行', async () => {
  const { execute, steps, state } = await ready()
  vi.useFakeTimers()
  const script = execute({ action: 'executeJavascript', script: 'return new Promise(resolve => setTimeout(resolve, 1500))' })
  const writes = vi.fn()
  document.querySelector('input')!.oninput = writes
  const timeout = vi.fn()
  const next = vi.fn()
  const args = { action: 'batch', steps, timeoutMs: 500 }
  const pending = execute(args).then(timeout)
  const event = eventCall(args)
  const readNext = execute({ action: 'browserState' }).then(next)
  await vi.advanceTimersByTimeAsync(499)
  expect(timeout).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(timeout).toHaveBeenCalledOnce()
  const result = timeout.mock.calls[0][0]
  expect(read(result)).toMatchObject({ errorCode: 'BATCH_TIMEOUT', rev: state.rev, sessionId: state.sessionId })
  expect(read(result)).not.toHaveProperty('batch')
  expect(await event).toMatchObject({ success: false, errorCode: 'BATCH_TIMEOUT', result })
  expect(next).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1000)
  await Promise.all([script, pending, readNext])
  expect(next).toHaveBeenCalledOnce()
  expect(writes).not.toHaveBeenCalled()
})

it('复现：WXT 请求截止后不再启动排队中的单步脚本或批次', async () => {
  const { execute, steps } = await ready()
  vi.useFakeTimers()
  const lock = execute({ action: 'executeJavascript', script: 'return new Promise(resolve => setTimeout(resolve, 1500))' })
  const dispatchDeadlineMs = Date.now() + 500
  const script = execute({ action: 'executeJavascript', script: "document.querySelector('input').value = 'late'", dispatchDeadlineMs })
  const batch = execute({ action: 'batch', steps, dispatchDeadlineMs })
  await vi.advanceTimersByTimeAsync(1500)
  await lock
  expect(await script).toMatchObject({ isError: true, error: expect.stringContaining('未执行') })
  expect(await batch).toMatchObject({ errorCode: 'BATCH_TIMEOUT' })
  expect(document.querySelector('input')!.value).toBe('')
})

it('复现：脚本等待同页事件桥不能自锁或超时后补写', async () => {
  const { execute } = await ready()
  vi.useFakeTimers()
  const nested = vi.fn(() => eventCall({ action: 'executeJavascript', script: "document.querySelector('input').value='late'" }))
  vi.stubGlobal('nestedPageCall', nested)
  try {
    const outer = execute({ action: 'executeJavascript', script: 'await globalThis.nestedPageCall()' })
    await vi.advanceTimersByTimeAsync(30001)
    expect(await outer).not.toHaveProperty('isError')
    expect(await nested.mock.results[0].value).toMatchObject({ success: false })
    expect(document.querySelector('input')!.value).toBe('')
    expect((await eventCall({ action: 'browserState' })).success).toBe(true)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('复现：wheel 命中计算期间预算耗尽，不派发且不计为已执行', async () => {
  const { execute, steps } = await ready()
  const el = document.querySelector('input')!
  const wheel = vi.fn()
  el.addEventListener('wheel', wheel)
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.stubGlobal('WheelEvent', class extends WheelEvent {
    constructor(type: string, init: WheelEventInit) {
      super(type, init)
      now += 501
    }
  })
  try {
    const result = await execute({ action: 'batch', timeoutMs: 500, steps: [{ action: 'scroll', index: steps[0].index, down: true }] })
    expect(read(result).batch).toMatchObject({ status: 'timeout', completedCount: 0 })
    expect(wheel).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('复现：endOnly 末步移除 body 后批末等待失败仍可核对已派发回执', async () => {
  const body = document.body
  body.innerHTML = '<select aria-label="城市"><option>A</option><option>B</option></select>'
  const { execute } = captureTool()
  const index = ref(read(await execute({ action: 'browserState' })), '城市')
  const select = document.querySelector('select')!
  select.onchange = () => body.remove()
  try {
    const result = await execute({ action: 'batch', settlePolicy: 'endOnly', steps: [{ action: 'select', index, text: 'B' }] })
    expect(select.value).toBe('B')
    expect(result).toMatchObject({ isError: true, errorCode: 'BATCH_INTERRUPTED' })
    expect(read(result).batch).toMatchObject({ status: 'partial', completedCount: 1, remainingStepIds: [], steps: [{ status: 'succeeded' }] })
  } finally {
    document.documentElement.append(body)
  }
})

it.each(['throw new Error("x")', 'await Promise.reject("x")', 'throw Object.create(null)', 'const =', ''])(
  '复现：独立脚本失败在注册入口和事件桥均返回错误标记 %s', async (script) => {
    const { execute } = captureTool()
    const args = { action: 'executeJavascript', script }
    expect(await execute(args)).toMatchObject({ isError: true, error: expect.any(String) })
    expect(await eventCall(args)).toMatchObject({ success: false, result: { isError: true } })
  }
)

it('复现：异步脚本 30 秒超时仅释放锁，晚到副作用不能误报脚本成功', async () => {
  const { execute, state, steps } = await ready()
  vi.useFakeTimers()
  const field = document.querySelector('input')!
  const script = execute({
    action: 'executeJavascript',
    script:
      'return new Promise(resolve => setTimeout(() => { document.querySelector("input").value = "late"; resolve("done") }, 32000))'
  })
  const batch = execute({
    action: 'batch',
    timeoutMs: 25000,
    steps,
    sessionId: state.sessionId,
    expectedRev: state.rev
  })
  await vi.advanceTimersByTimeAsync(25000)
  await expect(batch).resolves.toMatchObject({ isError: true, errorCode: 'BATCH_TIMEOUT' })
  await vi.advanceTimersByTimeAsync(5000)
  expect(await script).toMatchObject({ isError: true, error: expect.stringContaining('脚本可能仍在运行') })
  expect(field.value).toBe('')
  await vi.advanceTimersByTimeAsync(2000)
  expect(field.value).toBe('late')
  // 超时并非撤销；读取现场而非盲目重放已开始的脚本。
  expect(read(await execute({ action: 'browserState', responseMode: 'full' })).content).toContain('late')
})
