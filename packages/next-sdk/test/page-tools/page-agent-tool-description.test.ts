import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// jsdom 无 WebGL2，避免 SimulatorMask → ai-motion 初始化刷 stderr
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

import { zodToJsonSchema } from 'zod-to-json-schema'
import { initializeBuiltinWebMCP } from '../../page-tools/initialize-builtin-WebMCP'
import { registerPageAgentTool } from '../../page-tools/page-agent-tool'
import { inputSchema } from '../../page-tools/schema'
import { getPageAgentToolConfig, setPageAgentToolConfig } from '../../page-tools/tool-config'
import {
  PAGE_AGENT_AGENT_RULES,
  PAGE_AGENT_TOOL_GUIDE,
  resolvePageAgentToolDescription
} from '../../page-tools/tool-description'

function resetWindowGlobals() {
  delete window.__webmcpcli_toolConfig
  if ((window as any).__pageAgentToolAbortController) {
    try {
      ;(window as any).__pageAgentToolAbortController.abort()
    } catch {
      // abort 后 registerTool 可能以 AbortError reject，由调用方 catch
    }
    delete (window as any).__pageAgentToolAbortController
  }
}

function captureError(run: () => unknown): unknown {
  try {
    run()
  } catch (err) {
    return err
  }
  throw new Error('期望抛出异常，但未抛出')
}

async function registeredDescription(): Promise<string> {
  const tools = (await (document as any).modelContext.getTools()) as Array<{ name: string; description: string }>
  const tool = tools.find((t) => t.name === 'page-agent-tool')
  if (!tool) throw new Error('page-agent-tool 未注册')
  return tool.description
}

beforeEach(resetWindowGlobals)
afterEach(() => {
  window.__nextSdkPageAgentToolEventCleanup?.()
  resetWindowGlobals()
})

describe('page-agent-tool 的说明', () => {
  it('promptMode 为 toolOnly 时只有工具契约，不含自主 Agent 规则', async () => {
    registerPageAgentTool({ promptMode: 'toolOnly' })
    const description = await registeredDescription()

    expect(description).toContain('REF_NOT_PRESENTED')
    expect(description).toContain('responseMode')
    expect(description).not.toContain('单页应用')
    expect(description).not.toContain('target="_blank"')
  })

  it('不传说明选项时为工具契约加自主 Agent 规则', async () => {
    registerPageAgentTool()
    expect(await registeredDescription()).toBe(PAGE_AGENT_TOOL_GUIDE + PAGE_AGENT_AGENT_RULES)
    expect(PAGE_AGENT_AGENT_RULES).toContain('单页应用')
  })

  it('description 为字符串时整段替换默认说明', async () => {
    registerPageAgentTool({ description: '宿主自定义说明' })
    expect(await registeredDescription()).toBe('宿主自定义说明')
  })

  it('description 为函数时收到随 promptMode 变化的默认说明与两段文本', async () => {
    const seen: string[] = []
    registerPageAgentTool({
      promptMode: 'toolOnly',
      description: ({ defaultDescription, toolGuide, agentRules }) => {
        seen.push(
          defaultDescription === toolGuide ? 'toolOnly' : 'other',
          agentRules === PAGE_AGENT_AGENT_RULES ? 'rules' : ''
        )
        return `${defaultDescription}\n宿主补充`
      }
    })
    expect(seen).toEqual(['toolOnly', 'rules'])
    expect(await registeredDescription()).toBe(`${PAGE_AGENT_TOOL_GUIDE}\n宿主补充`)
  })

  it('禁用 executeJavascript 时，覆盖说明后末尾仍追加禁用提示', async () => {
    registerPageAgentTool({ enableExecuteJavascript: false, description: '宿主自定义说明' })
    const description = await registeredDescription()
    expect(description.startsWith('宿主自定义说明')).toBe(true)
    expect(description).toContain('已经禁用 executeJavascript')
  })

  it('说明选项不进入运行期配置，且 setPageAgentToolConfig 忽略额外说明字段', async () => {
    registerPageAgentTool({ promptMode: 'toolOnly', description: 'x' })
    setPageAgentToolConfig({ promptMode: 'full', description: 'y', enableHighlight: true } as any)
    const config = getPageAgentToolConfig() as unknown as Record<string, unknown>
    expect(config.promptMode).toBeUndefined()
    expect(config.description).toBeUndefined()
    expect(config.enableHighlight).toBe(true)
    expect(await registeredDescription()).toBe('x')
  })

  it('默认说明与 action 字段描述不含与工具行为不符的条款', () => {
    const actionDescription = JSON.stringify(zodToJsonSchema(inputSchema))
    for (const text of [PAGE_AGENT_TOOL_GUIDE, PAGE_AGENT_AGENT_RULES, actionDescription]) {
      for (const stale of [
        '必须**要先调用',
        '必须先调用',
        'num_pages',
        'agent_history',
        'user_request',
        '可交互元素总数',
        '仅列出可见视口',
        '当前视口中'
      ]) {
        expect(text).not.toContain(stale)
      }
    }
  })

  it('full 模式下函数收到的默认说明包含自主 Agent 规则', async () => {
    let received = ''
    registerPageAgentTool({
      description: ({ defaultDescription }) => {
        received = defaultDescription
        return defaultDescription
      }
    })
    expect(received).toBe(PAGE_AGENT_TOOL_GUIDE + PAGE_AGENT_AGENT_RULES)
    expect(await registeredDescription()).toBe(received)
  })

  it('禁用 executeJavascript 且未覆盖说明时，末尾追加禁用提示', async () => {
    registerPageAgentTool({ promptMode: 'toolOnly', enableExecuteJavascript: false })
    const description = await registeredDescription()
    expect(description.startsWith(PAGE_AGENT_TOOL_GUIDE)).toBe(true)
    expect(description).toContain('已经禁用 executeJavascript')
  })

  it('resolvePageAgentToolDescription 未传 enableExecuteJavascript 时按默认开启处理，不追加禁用提示', () => {
    expect(resolvePageAgentToolDescription({ promptMode: 'toolOnly' }, undefined)).toBe(PAGE_AGENT_TOOL_GUIDE)
  })

  it('复现：description 回调抛错时旧注册被注销导致工具消失 —— 前置已注册；步骤再次注册且回调抛错；期望抛出且原工具与配置保持不变', async () => {
    registerPageAgentTool({ promptMode: 'toolOnly', enableHighlight: true })
    const before = await registeredDescription()

    expect(() =>
      registerPageAgentTool({
        enableHighlight: false,
        description: () => {
          throw new Error('宿主回调失败')
        }
      })
    ).toThrow('宿主回调失败')

    expect(await registeredDescription()).toBe(before)
    expect(getPageAgentToolConfig().enableHighlight).toBe(true)
  })

  it('说明正文为空时注册前报错，不注销已有工具', async () => {
    registerPageAgentTool({ promptMode: 'toolOnly' })
    const before = await registeredDescription()

    expect(() => registerPageAgentTool({ description: '  ' })).toThrow()
    expect(await registeredDescription()).toBe(before)
  })

  it('页面中多次正常注册时，最后一次注册的说明生效（等待前一次完成）', async () => {
    initializeBuiltinWebMCP()
    const modelContext = (document as any).modelContext
    const pendingRegistrations: Promise<unknown>[] = []
    const originalRegisterTool = modelContext.registerTool
    modelContext.registerTool = (tool: unknown, opts?: unknown) => {
      const result = Promise.resolve(originalRegisterTool.call(modelContext, tool, opts))
      pendingRegistrations.push(result)
      return result
    }

    try {
      registerPageAgentTool({ promptMode: 'toolOnly', enableExecuteJavascript: false })
      await Promise.all(pendingRegistrations.splice(0))
      expect(await registeredDescription()).toContain('已经禁用 executeJavascript')

      registerPageAgentTool({ description: 'x' })
      await Promise.all(pendingRegistrations.splice(0))
      expect(await registeredDescription()).toBe('x')
      expect(getPageAgentToolConfig().enableExecuteJavascript).toBe(true)
    } finally {
      modelContext.registerTool = originalRegisterTool
    }
  })

  it('页面中同步连续注册时，最后一次注册的说明生效（含切回 full 与函数覆盖）', async () => {
    registerPageAgentTool({ promptMode: 'toolOnly' })
    registerPageAgentTool({
      promptMode: 'full',
      description: ({ defaultDescription }) => `${defaultDescription}\n第二次覆盖`
    })

    expect(await registeredDescription()).toBe(`${PAGE_AGENT_TOOL_GUIDE}${PAGE_AGENT_AGENT_RULES}\n第二次覆盖`)
  })

  it('复现：description 为 null、非字符串或带 trim 方法的非字符串对象时直接抛出 TypeError，且不注销旧工具或改动配置', async () => {
    registerPageAgentTool({ promptMode: 'toolOnly', enableHighlight: true })
    const before = await registeredDescription()

    const invalidCases: Array<() => unknown> = [
      () => registerPageAgentTool(null as any),
      () => registerPageAgentTool(123 as any),
      () => registerPageAgentTool({ description: null as any, enableHighlight: false }),
      () => registerPageAgentTool({ description: 123 as any, enableHighlight: false }),
      () => registerPageAgentTool({ description: () => undefined as any, enableHighlight: false }),
      () => registerPageAgentTool({ description: () => null as any, enableHighlight: false }),
      () => registerPageAgentTool({ description: () => ({ trim: () => '   ' }) as any, enableHighlight: false }),
      () => registerPageAgentTool({ description: () => ({ trim: () => 'ok' }) as any, enableHighlight: false })
    ]

    for (const run of invalidCases) {
      const error = captureError(run)
      expect(error).toBeInstanceOf(TypeError)
      expect((error as Error).message).toMatch(/\[next-sdk\]/)
      expect(await registeredDescription()).toBe(before)
      expect(getPageAgentToolConfig().enableHighlight).toBe(true)
    }

    const missingOptionsError = captureError(() => resolvePageAgentToolDescription(undefined as any, undefined))
    expect(missingOptionsError).toBeInstanceOf(TypeError)
    expect((missingOptionsError as Error).message).toMatch(/\[next-sdk\]/)

    const callableOptions = Object.assign(() => {}, { description: '可调用对象说明' })
    expect(resolvePageAgentToolDescription(callableOptions, undefined)).toBe('可调用对象说明')

    const callbackNonStringError = captureError(() =>
      resolvePageAgentToolDescription({ description: () => 42 as any }, undefined)
    )
    expect(callbackNonStringError).toBeInstanceOf(TypeError)
    expect((callbackNonStringError as Error).message).toContain('必须是字符串')
  })
})
