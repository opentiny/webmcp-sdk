import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleExecuteJavascript } from '../../page-tools/handlers/executeJavascript'
import type { ActionContext } from '../../page-tools/context'

const ctx = {
  errContent: (text: string) => ({ content: [{ type: 'text' as const, text }] })
} as unknown as ActionContext

const sideEffect = vi.fn()

afterEach(() => {
  vi.restoreAllMocks()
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

  it('复现：脚本以行注释结尾时正常执行 —— 步骤 script 末尾带 `// 注释`；期望按表达式或函数体正常执行并返回结果（修复前两种包裹的闭合括号都被注释掉，报 SyntaxError）', async () => {
    expect(await run('[1, 2].length // 注释')).toBe('脚本执行结果: 2')
    expect(await run('__sideEffect(); return 2 // 提交表单')).toBe('脚本执行结果: 2')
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

  it('构造脚本函数时出现非 SyntaxError（如 CSP 禁止 new Function）时原样抛出，不改用函数体包裹', async () => {
    // 只让第一次构造抛错：若实现错误地改用函数体包裹，第二次构造会得到真实函数并正常执行，断言随之失败
    const FunctionSpy = vi.spyOn(globalThis, 'Function').mockImplementationOnce(function () {
      throw new EvalError('blocked by CSP')
    } as never)

    await expect(run('1')).rejects.toThrow(EvalError)
    expect(FunctionSpy).toHaveBeenCalledTimes(1)
  })

  it('脚本按表达式和函数体都无法解析时抛出 SyntaxError', async () => {
    await expect(run('let x =')).rejects.toThrow(SyntaxError)
  })
})
