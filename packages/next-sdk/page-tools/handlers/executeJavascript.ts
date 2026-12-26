import type { ActionContext } from '../context'

// 脚本可能有副作用（提交表单、发请求），只能执行一次，所以在执行前按语法选择包裹方式：
// 能整体作为表达式解析时按表达式求值，不写 return 也能拿到结果（如 "Array.from(...).map(...)"）；
// 否则包进 async 函数体执行，由脚本自己 return 结果。
// 两种包裹都在闭合括号前换行：脚本末尾的 `//` 注释只到行尾，不会把闭合括号也注释掉。
function compileScript(script: string): () => Promise<unknown> {
  try {
    // eslint-disable-next-line no-new-func
    return new Function(`return (async () => (${script}\n))()`) as () => Promise<unknown>
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  // eslint-disable-next-line no-new-func
  return new Function(`return (async () => { ${script}\n })()`) as () => Promise<unknown>
}

export async function handleExecuteJavascript(args: any, ctx: ActionContext) {
  if (!args.script) return ctx.errContent('脚本执行异常: 缺少javascript代码')
  const run = compileScript(args.script)
  const expired = Symbol('timeout')
  const left = Symbol('page-left')
  let onAbort: (() => void) | undefined
  const pageLeft = new Promise<typeof left>((resolve) => {
    onAbort = () => resolve(left)
    if (ctx.signal?.aborted) onAbort()
    else ctx.signal?.addEventListener('abort', onAbort, { once: true })
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<typeof expired>((resolve) => {
    timer = setTimeout(() => resolve(expired), 30_000)
  })
  try {
    // Timing out releases the queue. It cannot preempt JS or cancel page side effects.
    ctx.signal?.throwIfAborted()
    const result = await Promise.race([run(), timeout, pageLeft])
    if (result === left) throw new Error('当前页面已离开，脚本可能仍在运行')
    if (result === expired) {
      const error = 'executeJavascript 执行超时（30 秒），脚本可能仍在运行'
      return { isError: true as const, error, content: [{ type: 'text' as const, text: error }] }
    }
    return {
      content: [{ type: 'text' as const, text: `脚本执行结果: ${JSON.stringify(result)}` }]
    }
  } finally {
    clearTimeout(timer)
    if (onAbort) ctx.signal?.removeEventListener('abort', onAbort)
  }
}
