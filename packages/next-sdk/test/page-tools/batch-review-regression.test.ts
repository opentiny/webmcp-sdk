import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { handleBatch } from '../../page-tools/handlers/batch'
import type { ActionContext } from '../../page-tools/context'
import type { PageAgentToolInput } from '../../page-tools/schema'

beforeEach(() => {
  document.body.innerHTML = '<input aria-label="姓名">'
  delete window.__webmcpcli_toolConfig
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.__nextSdkPageAgentToolEventCleanup?.()
  document.body.innerHTML = ''
})

describe('agy 检视意见复现', () => {
  it.each(['each', 'endOnly', 'smart'])(
    '复现：%s 的常驻加载指示只等待单次2秒，保留等待说明而不是耗尽20秒整批预算',
    async (settlePolicy) => {
      const { execute } = captureTool()
      const state = read(await execute({ action: 'browserState' }))
      document.querySelector('input')!.onchange = () => {
        document.body.insertAdjacentHTML('beforeend', '<div role="progressbar">加载中</div>')
      }
      vi.useFakeTimers()
      let finished = false
      const pending = execute({
        action: 'batch',
        settlePolicy,
        steps: [{ action: 'fill', index: ref(state, '姓名'), text: 'new' }]
      }).then((result) => {
        finished = true
        return result
      })
      try {
        await vi.advanceTimersByTimeAsync(2100)
        expect(finished).toBe(true)
        const result = await pending
        const snapshot = read(result)
        expect(result.isError).toBeUndefined()
        expect(snapshot.batch).toMatchObject({ status: 'completed', completedCount: 1 })
        expect(snapshot.waitResult).toContain('progressbar')
        if (settlePolicy === 'each') expect(snapshot.batch.steps[0].waitResult).toContain('progressbar')
      } finally {
        await vi.advanceTimersByTimeAsync(25_000)
        await pending
      }
    }
  )

  it.each(['catch', 'final'])(
    '复现：已识别REF_NOT_PRESENTED后在%s检查点跨越deadline，仍保留首个步骤故障',
    async (stage) => {
      vi.useFakeTimers()
      const started = Date.now()
      let checks = 0
      const ctx = {
        isStale: () => {
          checks++
          if (stage === 'final' && checks === 3) vi.setSystemTime(started + 600)
          return false
        },
        getRef: () => {
          if (stage === 'catch') vi.setSystemTime(started + 600)
          return undefined
        },
        buildBrowserStateResponse: vi.fn(async () => ({
          content: [{ type: 'text', text: JSON.stringify({ kind: 'full', rev: 2, content: 'state' }) }]
        }))
      } as unknown as ActionContext
      const result = await handleBatch(
        {
          action: 'batch',
          timeoutMs: 500,
          steps: [{ action: 'fill', index: 999, text: 'unused' }]
        } as PageAgentToolInput,
        ctx,
        started
      )
      expect(result).toMatchObject({ isError: true, errorCode: 'REF_NOT_PRESENTED' })
      expect(read(result).batch).toMatchObject({
        status: 'partial',
        interruptedReason: 'step_failed',
        failedStep: { errorCode: 'REF_NOT_PRESENTED' }
      })
    }
  )

  it('复现：已识别STEP_EXPECTATION_MISMATCH后跨越deadline，不改写专属故障或继续后续步骤', async () => {
    vi.useFakeTimers()
    const started = Date.now()
    const el = document.querySelector('input')!
    const ctx = {
      isStale: () => false,
      getRef: () => {
        vi.setSystemTime(started + 600)
        return el
      },
      buildBrowserStateResponse: async () => ({ content: [{ type: 'text', text: '{}' }] })
    } as unknown as ActionContext
    const result = await handleBatch(
      {
        action: 'batch',
        timeoutMs: 500,
        steps: [
          { action: 'fill', index: 0, text: 'unused', expect: { role: 'button' } },
          { id: 'next', action: 'fill', index: 0, text: 'wrong' }
        ]
      } as PageAgentToolInput,
      ctx,
      started
    )
    expect(result).toMatchObject({ errorCode: 'STEP_EXPECTATION_MISMATCH' })
    expect(read(result).batch.failedStep.message).toBe('角色或名称与预期不符')
    expect(read(result).batch.remainingStepIds).toEqual(['next'])
    expect(el.value).toBe('')
  })

  it('复现：步骤故障后会话重置仍有最高优先级，不向新缓存发布快照', async () => {
    let checks = 0
    const build = vi.fn()
    const ctx = {
      isStale: () => ++checks >= 3,
      getRef: () => undefined,
      buildBrowserStateResponse: build
    } as unknown as ActionContext
    const result = await handleBatch(
      { action: 'batch', steps: [{ action: 'fill', index: 999, text: 'unused' }] } as PageAgentToolInput,
      ctx,
      Date.now()
    )
    expect(result).toMatchObject({ errorCode: 'SESSION_RESET' })
    expect(read(result).batch.status).toBe('cancelled')
    expect(build).not.toHaveBeenCalled()
  })
})

it('复现：blacklist仅剪枝合并ref的目标时，batch expect必须在hover派发前拒绝', async () => {
  document.body.innerHTML = '<div role="button"><span id="inner">保存</span></div>'
  const { execute } = captureTool({ a11yConfig: { whitelist: ['#inner'] } })
  const state = read(await execute({ action: 'browserState' }))
  const { setPageAgentToolConfig } = await import('../../page-tools/tool-config')
  setPageAgentToolConfig({ a11yConfig: { blacklist: ['#inner'] } })
  const over = vi.fn()
  document.querySelector('#inner')!.addEventListener('pointerover', over)
  const result = await execute({
    action: 'batch',
    steps: [{ action: 'hover', index: ref(state, '保存'), expect: { name: '保存' } }]
  })
  expect(result.errorCode).toBe('STEP_EXPECTATION_MISMATCH')
  expect(over).not.toHaveBeenCalled()
})
