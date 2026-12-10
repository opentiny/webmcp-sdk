import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initializeBuiltinWebMCP } from '../../page-tools/initialize-builtin-WebMCP'

const POLYFILL_MARKER = '__isWebMCPPolyfill'

type ModelContextHost = {
  modelContext?: unknown
}

function installFakeNative(target: object, label: string) {
  const native = {
    getTools: vi.fn(async () => {
      throw new Error(`native ${label} getTools should not be called`)
    }),
    registerTool: vi.fn(),
    executeTool: vi.fn()
  }
  Object.defineProperty(target, 'modelContext', {
    value: native,
    configurable: true,
    writable: true,
    enumerable: true
  })
  return native
}

function restoreOriginAgentCluster(previous: PropertyDescriptor | undefined) {
  try {
    if (previous) Object.defineProperty(window, 'originAgentCluster', previous)
    else delete (window as { originAgentCluster?: boolean }).originAgentCluster
  } catch {
    /* ignore */
  }
}

afterEach(() => {
  // 清掉实例属性，避免用例互相污染；原型上若仍有 getter 则交回 polyfill / jsdom 默认
  try {
    delete (document as Document & ModelContextHost).modelContext
  } catch {
    /* ignore */
  }
  try {
    delete (navigator as Navigator & ModelContextHost).modelContext
  } catch {
    /* ignore */
  }
})

describe('initializeBuiltinWebMCP forcePolyfill', () => {
  it('复现：Chrome 原生 document.modelContext.getTools 会杀渲染进程 —— 前置 document 上已有非 polyfill 的伪 native；步骤 initializeBuiltinWebMCP()；期望替换为 JS polyfill 且不调用原生 getTools', async () => {
    const native = installFakeNative(document, 'document')

    initializeBuiltinWebMCP()

    const ctx = (document as Document & ModelContextHost).modelContext as {
      [key: string]: unknown
      getTools?: () => Promise<unknown[]>
    }
    expect(ctx).toBeTruthy()
    expect(ctx[POLYFILL_MARKER]).toBe(true)
    expect(ctx).not.toBe(native)
    expect(native.getTools).not.toHaveBeenCalled()

    const tools = await ctx.getTools?.()
    expect(Array.isArray(tools)).toBe(true)
    expect(native.getTools).not.toHaveBeenCalled()
  })

  it('复现：需要验证原生 API 时关闭强制 polyfill —— 前置 document 上伪 native；步骤 initializeBuiltinWebMCP({ forcePolyfill: false })；期望保留该 native', () => {
    const native = installFakeNative(document, 'opt-out')

    initializeBuiltinWebMCP({ forcePolyfill: false })

    const ctx = (document as Document & ModelContextHost).modelContext
    expect(ctx).toBe(native)
    expect((ctx as Record<string, unknown>)[POLYFILL_MARKER]).toBeUndefined()
  })

  it('复现：originAgentCluster 为 false 时不得误包装 native —— 前置伪 native 且 originAgentCluster === false；步骤 initializeBuiltinWebMCP({ forcePolyfill: false })；期望仍是原 native registerTool', () => {
    const previous = Object.getOwnPropertyDescriptor(window, 'originAgentCluster')
    Object.defineProperty(window, 'originAgentCluster', {
      configurable: true,
      enumerable: true,
      get: () => false
    })
    const native = installFakeNative(document, 'native-oac')

    try {
      initializeBuiltinWebMCP({ forcePolyfill: false })
      const ctx = (document as Document & ModelContextHost).modelContext as { registerTool?: unknown }
      expect(ctx).toBe(native)
      expect(ctx.registerTool).toBe(native.registerTool)
    } finally {
      restoreOriginAgentCluster(previous)
    }
  })

  it('已是 polyfill 时再次初始化仍保留 marker，不拆掉 JS context', () => {
    initializeBuiltinWebMCP()
    const first = (document as Document & ModelContextHost).modelContext
    expect((first as Record<string, unknown>)[POLYFILL_MARKER]).toBe(true)

    initializeBuiltinWebMCP()
    const second = (document as Document & ModelContextHost).modelContext
    expect(second).toBe(first)
    expect((second as Record<string, unknown>)[POLYFILL_MARKER]).toBe(true)
  })

  it('复现：Chromium 把 modelContext 放在 Document.prototype —— 前置原型 getter 返回伪 native；步骤默认初始化；期望实例上是 polyfill 且不调用原生 getTools', async () => {
    const native = {
      getTools: vi.fn(async () => {
        throw new Error('native prototype getTools should not be called')
      }),
      registerTool: vi.fn(),
      executeTool: vi.fn()
    }
    const previous = Object.getOwnPropertyDescriptor(Document.prototype, 'modelContext')
    Object.defineProperty(Document.prototype, 'modelContext', {
      configurable: true,
      enumerable: true,
      get() {
        return native
      }
    })
    try {
      delete (document as Document & ModelContextHost).modelContext
    } catch {
      /* ignore */
    }

    try {
      initializeBuiltinWebMCP()

      const ctx = (document as Document & ModelContextHost).modelContext as Record<string, unknown>
      expect(ctx).toBeTruthy()
      expect(ctx[POLYFILL_MARKER]).toBe(true)
      expect(ctx).not.toBe(native)
      expect(native.getTools).not.toHaveBeenCalled()
      const tools = await (ctx as { getTools: () => Promise<unknown[]> }).getTools()
      expect(Array.isArray(tools)).toBe(true)
    } finally {
      if (previous) {
        Object.defineProperty(Document.prototype, 'modelContext', previous)
      } else {
        delete (Document.prototype as ModelContextHost).modelContext
      }
    }
  })

  it('复现：Windows originAgentCluster 为 false 时 registerTool 抛 SecurityError —— 前置 window.originAgentCluster === false（企业策略 OriginAgentClusterDefaultEnabled=false / Origin-Agent-Cluster:?0）；步骤 initializeBuiltinWebMCP 后 registerTool+getTools；期望不抛 SecurityError 且工具可被发现', async () => {
    const previous = Object.getOwnPropertyDescriptor(window, 'originAgentCluster')
    Object.defineProperty(window, 'originAgentCluster', {
      configurable: true,
      enumerable: true,
      get: () => false
    })

    try {
      initializeBuiltinWebMCP()

      const ctx = (document as Document & ModelContextHost).modelContext as {
        [key: string]: unknown
        registerTool: (tool: Record<string, unknown>) => Promise<unknown>
        getTools: () => Promise<Array<{ name: string }>>
      }
      expect(ctx[POLYFILL_MARKER]).toBe(true)

      const toolName = `probe-origin-agent-cluster-${Date.now()}`
      await expect(
        ctx.registerTool({
          name: toolName,
          description: 'probe originAgentCluster bypass',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => ({ ok: true })
        })
      ).resolves.toBeUndefined()

      const tools = await ctx.getTools()
      expect(tools.some((tool) => tool.name === toolName)).toBe(true)
    } finally {
      restoreOriginAgentCluster(previous)
    }
  })

  it('复现：Chrome 146 不可删除的原型 native + originAgentCluster false 时注册抛 DOMException —— 前置 Document.prototype.modelContext 为删不掉的 native，且 navigator.modelContext 同为 native，window.originAgentCluster === false；步骤 initializeBuiltinWebMCP；期望 document.modelContext 为 JS polyfill，registerTool 成功且不调用原生', async () => {
    const native = {
      getTools: vi.fn(async () => {
        throw new Error('native getTools should not be called')
      }),
      registerTool: vi.fn(async () => {
        throw new DOMException('', 'SecurityError')
      }),
      executeTool: vi.fn()
    }
    const previousDoc = Object.getOwnPropertyDescriptor(Document.prototype, 'modelContext')
    const previousNav = Object.getOwnPropertyDescriptor(navigator, 'modelContext')
    const previousOac = Object.getOwnPropertyDescriptor(window, 'originAgentCluster')

    Object.defineProperty(Document.prototype, 'modelContext', {
      configurable: true,
      enumerable: true,
      get() {
        return native
      }
    })
    Object.defineProperty(navigator, 'modelContext', {
      configurable: true,
      writable: true,
      enumerable: true,
      value: native
    })
    Object.defineProperty(window, 'originAgentCluster', {
      configurable: true,
      enumerable: true,
      get: () => false
    })

    const origDelete = Reflect.deleteProperty.bind(Reflect)
    const deleteSpy = vi.spyOn(Reflect, 'deleteProperty').mockImplementation((target, key) => {
      if (target === Document.prototype && key === 'modelContext') return false
      return origDelete(target, key)
    })

    try {
      try {
        delete (document as Document & ModelContextHost).modelContext
      } catch {
        /* ignore */
      }

      initializeBuiltinWebMCP()

      const ctx = (document as Document & ModelContextHost).modelContext as {
        [key: string]: unknown
        registerTool: (tool: Record<string, unknown>) => Promise<unknown>
        getTools: () => Promise<Array<{ name: string }>>
      }
      expect(ctx).toBeTruthy()
      expect(ctx[POLYFILL_MARKER]).toBe(true)
      expect(ctx).not.toBe(native)

      const toolName = `probe-chrome146-${Date.now()}`
      await expect(
        ctx.registerTool({
          name: toolName,
          description: 'probe chrome 146 native override',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => ({ ok: true })
        })
      ).resolves.toBeUndefined()

      const tools = await ctx.getTools()
      expect(tools.some((tool) => tool.name === toolName)).toBe(true)
      expect(native.registerTool).not.toHaveBeenCalled()
      expect(native.getTools).not.toHaveBeenCalled()
    } finally {
      deleteSpy.mockRestore()
      restoreOriginAgentCluster(previousOac)
      try {
        if (previousNav) Object.defineProperty(navigator, 'modelContext', previousNav)
        else delete (navigator as Navigator & ModelContextHost).modelContext
      } catch {
        /* ignore */
      }
      if (previousDoc) {
        Object.defineProperty(Document.prototype, 'modelContext', previousDoc)
      } else {
        origDelete(Document.prototype, 'modelContext')
      }
    }
  })

  it('复现：Chromium 原生存在原型 native 时初始化不得误触 navigator.modelContext 废弃警告 —— 前置 Document.prototype.modelContext 为原生 native；步骤 initializeBuiltinWebMCP；期望顺利覆盖且不向控制台打印 navigator.modelContext 废弃警告', async () => {
    const native = {
      getTools: vi.fn(),
      registerTool: vi.fn(),
      executeTool: vi.fn()
    }
    const previousDoc = Object.getOwnPropertyDescriptor(Document.prototype, 'modelContext')
    const previousNav = Object.getOwnPropertyDescriptor(navigator, 'modelContext')

    Object.defineProperty(Document.prototype, 'modelContext', {
      configurable: true,
      enumerable: true,
      get() {
        return native
      }
    })

    const warnSpy = vi.spyOn(console, 'warn')

    try {
      initializeBuiltinWebMCP()

      const ctx = (document as Document & ModelContextHost).modelContext as Record<string, unknown>
      expect(ctx).toBeTruthy()
      expect(ctx[POLYFILL_MARKER]).toBe(true)

      const deprecationWarnCalls = warnSpy.mock.calls.filter((args) =>
        typeof args[0] === 'string' && args[0].includes('[WebMCPPolyfill] navigator.modelContext is deprecated')
      )
      expect(deprecationWarnCalls).toHaveLength(0)
    } finally {
      warnSpy.mockRestore()
      try {
        if (previousNav) Object.defineProperty(navigator, 'modelContext', previousNav)
        else delete (navigator as Navigator & ModelContextHost).modelContext
      } catch {
        /* ignore */
      }
      if (previousDoc) {
        Object.defineProperty(Document.prototype, 'modelContext', previousDoc)
      } else {
        Reflect.deleteProperty(Document.prototype, 'modelContext')
      }
    }
  })
})

describe('initializeBuiltinWebMCP 非安全上下文（isSecureContext === false）', () => {
  type InsecureHost = typeof globalThis & { isSecureContext?: boolean }

  /**
   * 上游 5.x 把 getter 装在 Document.prototype，且 WeakMap 按 document 保留 context：
   * 文件级 afterEach 只删实例属性，前面的用例会给本组留下可经原型 getter 读到的旧 polyfill。
   * 必须连原型 getter 一起摘掉并断言 modelContext 不存在，才能验证「HTTP 首次注入」而非复用旧 context。
   */
  function resetPolyfillState() {
    try {
      delete (document as Document & ModelContextHost).modelContext
    } catch {
      /* ignore */
    }
    try {
      delete (navigator as Navigator & ModelContextHost).modelContext
    } catch {
      /* ignore */
    }
    const protoDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'modelContext')
    if (protoDesc?.configurable) Reflect.deleteProperty(Document.prototype, 'modelContext')
    expect((document as Document & ModelContextHost).modelContext).toBeUndefined()
  }

  beforeEach(resetPolyfillState)

  function shadowInsecureContext(): PropertyDescriptor | undefined {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext')
    Object.defineProperty(globalThis, 'isSecureContext', {
      configurable: true,
      enumerable: true,
      get: () => false
    })
    return previous
  }

  function restoreIsSecureContext(previous: PropertyDescriptor | undefined) {
    try {
      if (previous) Object.defineProperty(globalThis, 'isSecureContext', previous)
      else Reflect.deleteProperty(globalThis as InsecureHost, 'isSecureContext')
    } catch {
      /* ignore */
    }
  }

  it('复现：纯 HTTP 站点 isSecureContext === false 时 polyfill 入口直接 return 无法注入 —— 前置 globalThis.isSecureContext === false；步骤无参 initializeBuiltinWebMCP()；期望注入 JS polyfill 且 registerTool/getTools 可用，调用后 isSecureContext 恢复 false', async () => {
    const previous = shadowInsecureContext()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      initializeBuiltinWebMCP()

      // 影子化只覆盖初始化窗口，返回后必须恢复真实值
      expect((globalThis as InsecureHost).isSecureContext).toBe(false)

      const ctx = (document as Document & ModelContextHost).modelContext as {
        [key: string]: unknown
        registerTool: (tool: Record<string, unknown>) => Promise<unknown>
        getTools: () => Promise<Array<{ name: string }>>
      }
      expect(ctx).toBeTruthy()
      expect(ctx[POLYFILL_MARKER]).toBe(true)

      const toolName = `probe-insecure-context-${Date.now()}`
      await expect(
        ctx.registerTool({
          name: toolName,
          description: 'probe insecure context bypass',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => ({ ok: true })
        })
      ).resolves.toBeUndefined()

      const tools = await ctx.getTools()
      expect(tools.some((tool) => tool.name === toolName)).toBe(true)
      expect((globalThis as InsecureHost).isSecureContext).toBe(false)
    } finally {
      warnSpy.mockRestore()
      restoreIsSecureContext(previous)
    }
  })

  it('复现：forcePolyfill: false 路径同样受 isSecureContext 入口检查影响 —— 前置 globalThis.isSecureContext === false 且无 native；步骤 initializeBuiltinWebMCP({ forcePolyfill: false })；期望仍注入 JS polyfill', () => {
    const previous = shadowInsecureContext()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      initializeBuiltinWebMCP({ forcePolyfill: false })

      const ctx = (document as Document & ModelContextHost).modelContext as Record<string, unknown>
      expect(ctx).toBeTruthy()
      expect(ctx[POLYFILL_MARKER]).toBe(true)
      expect((globalThis as InsecureHost).isSecureContext).toBe(false)
    } finally {
      warnSpy.mockRestore()
      restoreIsSecureContext(previous)
    }
  })

  it('复现：非安全上下文注入成功须提示明文风险 —— 前置 globalThis.isSecureContext === false；步骤 initializeBuiltinWebMCP()；期望 console.warn 恰好一次包含「非安全上下文」的风险提示', () => {
    const previous = shadowInsecureContext()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      initializeBuiltinWebMCP()

      const riskWarns = warnSpy.mock.calls.filter(
        (args) => typeof args[0] === 'string' && args[0].includes('非安全上下文')
      )
      expect(riskWarns).toHaveLength(1)
    } finally {
      warnSpy.mockRestore()
      restoreIsSecureContext(previous)
    }
  })
})
