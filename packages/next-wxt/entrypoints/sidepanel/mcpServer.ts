import { getCurrentTabId } from './utils/utils'
import { useExtraTools } from './extraTools'

/** 校验元素是否为合法的 MCP ContentBlock */
const isMcpContentBlock = (item: unknown): boolean => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false
  const block = item as Record<string, unknown>
  switch (block.type) {
    case 'text':
      return typeof block.text === 'string'
    case 'image':
    case 'audio':
      return typeof block.data === 'string' && typeof block.mimeType === 'string'
    case 'resource': {
      if (!block.resource || typeof block.resource !== 'object' || Array.isArray(block.resource)) return false
      const res = block.resource as Record<string, unknown>
      return typeof res.uri === 'string' && (typeof res.text === 'string' || typeof res.blob === 'string')
    }
    case 'resource_link':
      return typeof block.uri === 'string' && typeof block.name === 'string'
    default:
      return false
  }
}

/** 校验对象是否为合法的 MCP CallToolResult */
const isMcpToolResult = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const content = (value as { content?: unknown }).content
  return Array.isArray(content) && content.every(isMcpContentBlock)
}

/**
 * 注册侧边栏本地工具及页面代理工具到内置 WebMCP（document.modelContext）。
 * 无需 WebMcpServer 或 Zod 转换，直接使用原生 JSON Schema。
 */
let isSetupLocalToolsCalled = false

/**
 * 页面工具同步完成后的回调集合。
 * 工具已注册到 nativeCtx 之后才触发，订阅方可以安全地发送 notifications/tools/list_changed。
 */
export const onPageToolsUpdated = new Set<(tabId: number) => void>()

/** setupLocalTools 使用的 modelContext，供 remoter 注册 builtin 时复用同一引用 */
export let sidepanelModelContext: any = null

export const setupLocalTools = () => {
  if (isSetupLocalToolsCalled) return
  isSetupLocalToolsCalled = true

  let nativeCtx: any = null
  if (typeof document !== 'undefined') nativeCtx = nativeCtx || (document as any).modelContext
  nativeCtx = nativeCtx || (globalThis as any).modelContext

  if (!nativeCtx) {
    console.log('setupLocalTools: init fallback modelContext')
    nativeCtx = {
      _tools: new Map(),
      getTools: async () => Array.from(nativeCtx._tools.values()),
      registerTool: (tool: any, options?: { signal?: AbortSignal }) => {
        if (options?.signal?.aborted) {
          return Promise.reject(options.signal.reason)
        }
        if (nativeCtx._tools.has(tool.name)) {
          throw new Error(`Tool ${tool.name} already exists`)
        }
        nativeCtx._tools.set(tool.name, tool)
        if (options?.signal) {
          options.signal.addEventListener(
            'abort',
            () => {
              if (nativeCtx._tools.get(tool.name) === tool) {
                nativeCtx._tools.delete(tool.name)
              }
            },
            { once: true }
          )
        }
      },

      executeTool: async (tool: any, argsStr: string) => {
        const args = argsStr ? JSON.parse(argsStr) : {}
        return await tool.execute(args)
      }
    }
    ;(globalThis as any).modelContext = nativeCtx
    if (typeof document !== 'undefined') {
      try {
        Object.defineProperty(document, 'modelContext', {
          configurable: true,
          get: () => nativeCtx
        })
      } catch {
        ;(document as any).modelContext = nativeCtx
      }
    }
  }

  sidepanelModelContext = nativeCtx

  // 1. 注册插件内置辅助工具
  useExtraTools(nativeCtx)

  // 2. 记录已注册的页面代理工具，防止重复注册
  const registeredProxyTools = new Set<string>()
  let proxyToolsAbortController: AbortController | null = null

  const clearProxyTools = () => {
    if (proxyToolsAbortController) {
      proxyToolsAbortController.abort()
      proxyToolsAbortController = null
    }
    registeredProxyTools.clear()
  }

  let currentSyncTabId: number | null = null
  let refreshSeq = 0

  const syncPageProxy = async (tabId: number): Promise<void> => {
    const tabInfo = await browser.tabs.get(tabId)
    // 先检查 staleness，再做任何副作用，避免 TOCTOU 问题
    if (currentSyncTabId !== tabId) {
      console.log('syncPageProxy: drop stale tabId', tabId)
      return
    }
    if (
      tabInfo.url &&
      (tabInfo.url.startsWith('chrome://') || tabInfo.url.startsWith('edge://') || tabInfo.url.startsWith('about:'))
    ) {
      console.log('syncPageProxy: cannot access chrome/edge/about URL')
      clearProxyTools()
      return
    }

    let tools: any[] = []
    try {
      console.log('syncPageProxy: executeScript tabId', tabId)
      const execRes = await browser.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async () => {
          try {
            const ctx = (document as any).modelContext
            if (!ctx?.getTools) return []
            const res = await ctx.getTools()
            const pageTools = Array.isArray(res) ? res : []
            return pageTools.map((t: any) => {
              let inputSchema: unknown = { type: 'object', properties: {} }
              try {
                if (typeof t.inputSchema === 'string') {
                  inputSchema = JSON.parse(t.inputSchema)
                } else if (t.inputSchema && typeof t.inputSchema === 'object') {
                  inputSchema = JSON.parse(JSON.stringify(t.inputSchema))
                }
              } catch {
                inputSchema = { type: 'object', properties: {} }
              }
              return {
                name: String(t.name || ''),
                title: t.title != null ? String(t.title) : undefined,
                description: t.description != null ? String(t.description) : '',
                inputSchema
              }
            })
          } catch {
            return []
          }
        }
      })
      tools = (execRes[0]?.result || []).filter((t: any) => t?.name)
      console.log(
        'syncPageProxy: got tools',
        tools.map((t: any) => t.name)
      )
    } catch (err) {
      console.warn('syncPageProxy: executeScript failed', err)
    }

    if (currentSyncTabId !== tabId) {
      console.log('syncPageProxy: drop stale tabId after script', tabId)
      return
    }

    clearProxyTools()

    if (!tools || !Array.isArray(tools) || tools.length === 0) {
      console.log('syncPageProxy: no tools')
      return
    }

    if (!proxyToolsAbortController) {
      proxyToolsAbortController = new AbortController()
    }

    tools.forEach((tool) => {
      if (registeredProxyTools.has(tool.name)) return
      registeredProxyTools.add(tool.name)

      nativeCtx.registerTool(
        {
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          execute: async (args: unknown) => {
            const registeredTabId = tabId
            if (!registeredTabId) {
              return { content: [{ type: 'text', text: 'Error: No active tab found' }] }
            }

            let res: { success: boolean; result?: unknown; error?: string } | null = null
            try {
              const execRes = await browser.scripting.executeScript({
                target: { tabId: registeredTabId },
                world: 'MAIN',
                func: async (name: string, inputStr: string) => {
                  let onPageHide!: () => void
                  // 页面离开后可能被浏览器冻结在往返缓存（bfcache）中，冻结期间 executeScript 收不到结果，因此离开时立即返回
                  const left = new Promise<null>((resolve) => {
                    onPageHide = () => resolve(null)
                  })
                  window.addEventListener('pagehide', onPageHide)
                  const run = async () => {
                    const ctx = (document as any).modelContext
                    if (!ctx) throw new Error('WebMCP is not initialized on this page')
                    const tools = await ctx.getTools()
                    const toolObj = tools.find((t: any) => t.name === name)
                    if (!toolObj) throw new Error(`Tool ${name} not found`)
                    const execRes = await ctx.executeTool(toolObj, inputStr)
                    return { success: true, result: execRes }
                  }
                  try {
                    return await Promise.race([run(), left])
                  } catch (e: any) {
                    return { success: false, error: e?.message ?? String(e) }
                  } finally {
                    window.removeEventListener('pagehide', onPageHide)
                  }
                },
                args: [tool.name, JSON.stringify(args)]
              })
              res = execRes[0]?.result
            } catch (err: any) {
              console.warn('syncPageProxy: tool exec failed', err)
              // 旧页面在返回结果前被移除时，Chrome 抛出 Frame with ID 0 was removed.
              res = /^Frame with ID \d+ was removed/.test(err.message) ? null : { success: false, error: err.message }
            }

            // 结果为空：执行期间页面离开，或原文档连同脚本已销毁
            if (!res) {
              if (tool.name === 'page-agent-tool' && (args as { action?: string } | null)?.action === 'batch') {
                const error = 'batch 返回完整回执前当前页面已离开，剩余步骤执行状态未知，离开后的页面内容未检查。'
                return {
                  isError: true,
                  error,
                  errorCode: 'BATCH_INTERRUPTED',
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({ error, errorCode: 'BATCH_INTERRUPTED', navigatedMidBatch: true })
                    }
                  ]
                }
              }
              return {
                content: [
                  {
                    type: 'text',
                    text: '工具已开始执行，返回结果前当前页面已离开（跳转、刷新或关闭）。离开后的页面内容未检查。'
                  }
                ]
              }
            }

            if (!res.success) {
              return { content: [{ type: 'text', text: `Error: ${res.error || 'Unknown error'}` }] }
            }

            let payload: unknown = res.result
            // WebMCP polyfill (executeTool) 会将返回对象序列化为 JSON 字符串，需先还原避免二次套壳
            if (typeof payload === 'string') {
              try {
                const parsed: unknown = JSON.parse(payload)
                if (isMcpToolResult(parsed)) {
                  payload = parsed
                }
              } catch {
                // 普通纯文本返回，保持原样
              }
            }

            if (isMcpToolResult(payload)) {
              return payload
            }

            return {
              content: [
                {
                  type: 'text',
                  text: typeof res.result === 'string' ? res.result : JSON.stringify(res.result)
                }
              ]
            }
          }
        },
        { signal: proxyToolsAbortController?.signal }
      )
    })
  }

  // 3. 先同步工具到 nativeCtx，完成后再通知同页订阅方 / 跨上下文监听方
  const refreshPageTools = async (targetTabId?: number) => {
    try {
      const tabId = targetTabId || (await getCurrentTabId())
      if (!tabId) return

      const seq = ++refreshSeq
      currentSyncTabId = tabId

      await syncPageProxy(tabId)

      // 已被更新的刷新请求取代，则不再通知，避免旧结果覆盖新结果
      if (seq !== refreshSeq || currentSyncTabId !== tabId) {
        console.log('refreshPageTools: superseded', { seq, refreshSeq, tabId, currentSyncTabId })
        return
      }

      onPageToolsUpdated.forEach((cb) => cb(tabId))
      // 跨扩展页广播（同页监听应走 onPageToolsUpdated，runtime 不会投递给发送方页面）
      browser.runtime.sendMessage({ type: 'page-tools-updated', tabId }).catch(() => {})
    } catch (err) {
      console.warn('refreshPageTools failed:', err)
    }
  }

  // 初始加载
  refreshPageTools()

  // 监听内容脚本工具注入完成事件
  browser.runtime.onMessage.addListener((message) => {
    if (message.type === 'page-tools-injected') {
      refreshPageTools(message.tabId)
    }
  })

  // 监听 Tab 切换
  browser.tabs.onActivated.addListener((activeInfo) => refreshPageTools(activeInfo.tabId))
  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && tab.active) {
      refreshPageTools(tabId)
    }
  })

  forceRefreshTools = refreshPageTools
  exportedSyncPageProxy = syncPageProxy
}

export let exportedSyncPageProxy: ((tabId: number) => Promise<void>) | null = null

export let forceRefreshTools: ((tabId?: number) => Promise<void>) | null = null
