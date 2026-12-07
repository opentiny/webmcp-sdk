import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleExecuteJavascript } from '../../page-tools/handlers/executeJavascript'
import type { ActionContext } from '../../page-tools/context'

const ctx = {
  errContent: (text: string) => ({ content: [{ type: 'text' as const, text }] })
} as unknown as ActionContext

const sideEffect = vi.fn()

afterEach(() => {
  sideEffect.mockReset()
  Reflect.deleteProperty(globalThis, '__sideEffect')
})

async function run(script: string) {
  ;(globalThis as Record<string, unknown>).__sideEffect = sideEffect
  const result = await handleExecuteJavascript({ action: 'executeJavascript', script }, ctx)
  return result.content[0]?.text
}

describe('handleExecuteJavascript', () => {
  it('复现：没有返回值的 IIFE 只执行一次 —— 步骤 script 为不写 return 的 IIFE；期望副作用函数只被调用 1 次（修复前为 2 次，表单会被提交两次）', async () => {
    await run('(() => { __sideEffect() })()')

    expect(sideEffect).toHaveBeenCalledTimes(1)
  })

  it('复现：结果为 undefined 的表达式只执行一次 —— 步骤 script 为一次函数调用；期望副作用函数只被调用 1 次', async () => {
    await run('__sideEffect()')

    expect(sideEffect).toHaveBeenCalledTimes(1)
  })

  it('不写 return 的表达式返回其值', async () => {
    expect(await run('[1, 2].map((n) => n * 2)')).toBe('脚本执行结果: [2,4]')
    expect(await run('await Promise.resolve(3)')).toBe('脚本执行结果: 3')
  })

  it('多条语句的脚本用 return 返回结果，且只执行一次', async () => {
    expect(await run('__sideEffect(); const n = 1; return n + 1')).toBe('脚本执行结果: 2')
    expect(sideEffect).toHaveBeenCalledTimes(1)
  })
})
