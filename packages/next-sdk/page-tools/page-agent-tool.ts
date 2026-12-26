import { buildA11yTreeWithPresentation } from './a11y/build'
import { initializeBuiltinWebMCP, isBuiltinWebMCPPolyfill } from './initialize-builtin-WebMCP'
import { zodToJsonSchema } from 'zod-to-json-schema'
import { resolvePageAgentToolDescription } from './tool-description'
import { PageController } from '@page-agent/page-controller'
import { ElementRefAllocator, type RefMap } from './a11y-tree'
import { collectSensitiveFields } from './a11y/sensitive'
import { frameOffset } from './a11y/frame'
import { PageStateCache, type SnapshotKind } from './page-state-cache'
import { SimulatorMask } from './page-agent-mask/SimulatorMask'
import { highlight, unhighlight, globalRemoveListener } from './page-agent-highlight'
import { setupPageAgentToolEventBridge } from './page-agent-tool-event'

import type { PageAgentToolOptions } from './constants'
import { inputSchema, validateBatchInputStructure, type PageAgentToolInput } from './schema'
import {
  createActionErrorResult,
  createCodedErrorResult,
  createSessionResetErrorResult,
  createStaleRefErrorResult,
  isPointerInputAction,
  REF_ACTION_LABELS,
  type ActionContext,
  type BrowserStateResponseMode,
  type BrowserStateSnapshot,
  type PageAgentToolErrorResult,
  type RefActionName
} from './context'
import { describePageLeft } from './utils/page-left'
import { detectPageDialog, detectValidationErrors, detectVisibleTooltips } from './utils/dom'
import { DEFAULT_PAGE_AGENT_TOOL_CONFIG, getPageAgentToolConfig, setPageAgentToolConfig } from './tool-config'

import { enqueuePageExecution, getExecutionCoordinator, newSessionId } from './utils/execution-coordinator'
import { batchDeadline, handleBatch, validateBatchContext } from './handlers/batch'
import { handleBrowserState } from './handlers/browserState'
import { handleClick } from './handlers/click'
import { handleFill } from './handlers/fill'
import { handleSelect } from './handlers/select'
import { handleScroll } from './handlers/scroll'
import { handleExecuteJavascript } from './handlers/executeJavascript'
import { handleSearchTree } from './handlers/searchTree'
import { handleHover } from './handlers/hover'
import { handleClipboard } from './handlers/clipboard'

/** 宿主调用 showMask 时可覆盖是否展示 AI 鼠标图标 */
export type ShowMaskOptions = {
  showCursor?: boolean
}

/** registerPageAgentTool 返回的句柄，暴露对内部 SimulatorMask 显隐与会话状态重置的控制 */
export type PageAgentToolHandle = {
  showMask: (options?: ShowMaskOptions) => Promise<void>
  hideMask: () => Promise<void>
  /** 新建或清空会话时由宿主调用，重置页面快照缓存、版本号 rev、DOM 元素 #ref 绑定映射并清除高亮 */
  resetSession?: () => void
}

/** registerPageAgentTool 实际返回句柄（始终提供 resetSession） */
export type RegisteredPageAgentToolHandle = PageAgentToolHandle & {
  resetSession: () => void
}

declare global {
  interface Window {
    /** 页面内所有 registerPageAgentTool 调用共用的遮罩实例，页面中存在多份 SDK 副本时同样共用 */
    __pageAgentSimulatorMask?: SimulatorMask
    /** 当前生效注册实例的会话重置函数，使重复注册后旧句柄调用 resetSession() 仍作用于最新实例 */
    __pageAgentResetSession?: () => void
  }
}

/**
 * 重复注册时复用页面上已有的遮罩，使先前返回的句柄仍能控制当前显示的遮罩。
 * 遮罩懒挂载：尚未首次 show() 的实例（mounted === false，wrapper 未插入文档）同样复用；
 * 已挂载实例的元素被移出文档或实例已被 dispose 时，释放旧实例的全局监听与动画循环后重新创建。
 * mounted 用严格 === false 判定：旧版本 SDK 副本的实例无该属性（undefined），
 * 其 show() 不会重新插入 wrapper，不能按未挂载复用，仍按 wrapper 是否连接文档判定。
 */
function acquireSimulatorMask(): SimulatorMask {
  const existing = window.__pageAgentSimulatorMask
  if (existing && !existing.disposed && (existing.mounted === false || existing.wrapper?.isConnected)) return existing
  existing?.dispose()
  const mask = new SimulatorMask()
  window.__pageAgentSimulatorMask = mask
  return mask
}

type CursorKind = 'host' | 'pointer' | 'observe'

function resolveShowCursor(kind: CursorKind, explicit?: boolean): boolean {
  const mode = getPageAgentToolConfig().cursorMode ?? 'actionOnly'
  // 优先级：never（全局关闭）> 显式 showCursor > always（未传参时默认出光标）> actionOnly 按 kind
  if (mode === 'never') return false
  if (explicit !== undefined) return explicit
  if (mode === 'always') return true
  return kind === 'pointer'
}

/**
 * 在浏览器页面中注册 `page-agent-tool`，提供页面无障碍树获取、元素操作与遮罩/光标控制。
 *
 * - 注册第一步即通过 {@link resolvePageAgentToolDescription} 解析工具说明；若 `options` 非法、`description` 回调抛错或结果为非字符串/空白，会立即抛出异常，不会改动运行期配置或注销已注册工具。
 * - `promptMode` 与 `description` 仅在注册时生效，不进入运行期配置；成功重注册会替换旧工具（replace 语义）并重置页面快照缓存与 `#N` 引用映射。
 * - 返回 {@link RegisteredPageAgentToolHandle} 句柄，提供 `showMask` / `hideMask` / `resetSession`。
 */
export function registerPageAgentTool(options: PageAgentToolOptions = {}): RegisteredPageAgentToolHandle {
  // 先计算说明：宿主回调抛错或说明非法时直接抛出，此时尚未改动全局配置、也未注销已注册的工具。
  // replace 模式下生效值为 options 与默认配置合并后的结果
  const description = resolvePageAgentToolDescription(
    options,
    options?.enableExecuteJavascript ?? DEFAULT_PAGE_AGENT_TOOL_CONFIG.enableExecuteJavascript
  )

  initializeBuiltinWebMCP()

  window.__webmcpcli_beforeGetBrowserState = window.__webmcpcli_beforeGetBrowserState || null // 指定网站覆盖该函数，可在其中调用 setPageAgentToolConfig 动态调整当前页面的配置

  // 保留 PageController ，先关闭内置mask, 再手工绑定当前项目的mask类
  const pageController = new PageController({ enableMask: false })
  const simulatorMask = acquireSimulatorMask()

  // @ts-ignore — PageController.mask / maskReady 为 private，需替换为项目内 SimulatorMask
  pageController.maskReady = (async () => {
    // @ts-ignore
    pageController.mask = simulatorMask
  })()

  // ─── 会话级状态缓存与稳定元素 #ref 分配器 ────────────────────────────────
  const stateCache = new PageStateCache()
  const refAllocator = new ElementRefAllocator()
  // 会话代次：每次 endTurn() 或 resetSession() 递增，用于拦截前序已发起的异步动作续体污染后续状态
  let sessionGeneration = 0
  const coordinator = getExecutionCoordinator()
  let sessionId = newSessionId()

  // 当前最新快照中活跃的 ref 索引 → HTMLElement 映射（每次 buildA11yTree 后更新）
  let currentRefMap: RefMap = new Map()
  let presentationSources = new WeakMap<Element, Element>()
  // 与 stateCache 基线同步的敏感控件集合：出现集合外的敏感控件（原有控件转敏感或被替换出新元素）时，
  // 含删除行的 Diff 改为 full，避免 `-` 行重复输出转敏感前的明文
  let baselineSensitiveFields = new Set<Element>()

  function endTurn(): void {
    sessionGeneration++
    stateCache.invalidate()
    baselineSensitiveFields = new Set<Element>()
  }

  function resetSession(): void {
    sessionGeneration++
    sessionId = newSessionId()
    stateCache.reset()
    refAllocator.reset()
    currentRefMap = new Map()
    presentationSources = new WeakMap<Element, Element>()
    baselineSensitiveFields = new Set<Element>()
    unhighlight()
  }

  async function errContent(msg: string) {
    return { content: [{ type: 'text' as const, text: msg }] }
  }

  /**
   * 为单次工具调用构建带会话代次守卫的执行上下文：
   * 在此捕获一次 expectedGeneration，避免在多个内部辅助函数间逐层透传代次参数。
   */
  function createInvocationContext(expectedGeneration: number, signal: AbortSignal): ActionContext {
    const isStale = () =>
      signal.aborted || expectedGeneration !== sessionGeneration || registrationId !== coordinator.activeRegistrationId

    const withGenerationGuard = async <T>(run: () => T | Promise<T>): Promise<T | PageAgentToolErrorResult> => {
      if (isStale()) {
        return createSessionResetErrorResult(window.location.href)
      }
      return run()
    }

    const guardedError = async <T>(buildError: () => T | Promise<T>): Promise<T | PageAgentToolErrorResult> =>
      withGenerationGuard(async () => {
        const result = await buildError()
        await hideMaskAfterCall(signal)
        return result
      })

    const buildBrowserStateResponse = async (
      responseMode: BrowserStateResponseMode = 'diff'
    ): Promise<{ content: Array<{ type: 'text'; text: string }> }> =>
      // 异步操作等待期间若发生了 endTurn() 或 resetSession()，禁止旧续体向新会话分配 ref 或写入 stateCache 基线
      withGenerationGuard(async () => {
        const url = window.location.href
        const title = document.title

        // 生成语义化 ARIA YAML 树 + 刷新活跃 refMap（传入会话级 refAllocator，使存活元素保持稳定 #ref）
        const { yaml, lines, refMap } = buildA11yTreeWithPresentation(
          document.body,
          {
            ...getPageAgentToolConfig().a11yConfig,
            refAllocator
          },
          presentationSources
        )
        currentRefMap = refMap

        const sensitiveFields = collectSensitiveFields(document.documentElement)
        const hasNewSensitiveField = Array.from(sensitiveFields).some((el) => !baselineSensitiveFields.has(el))
        baselineSensitiveFields = sensitiveFields

        // 高亮交互元素，且增加全局移除高亮的监听（读取运行期生效的配置，支持 setPageAgentToolConfig 动态修改）
        if (getPageAgentToolConfig().enableHighlight) {
          highlight(refMap)
          globalRemoveListener()
        }

        // 直接传入预拆分的 lines，避免重复剥离围栏与按行拆分
        const diff = stateCache.update(url, yaml, {
          forceFull: responseMode === 'full',
          forceFullOnRemoval: hasNewSensitiveField,
          lines
        })

        // 检测页面弹窗/遮罩层（确认框、提示框等），让 AI 优先处理
        const dialogs = detectPageDialog()
        // 检测表单校验错误，提醒 AI 优先修复
        const validationErrors = detectValidationErrors()
        // 检测 hover 后可见的 tooltip / 浮层提示（框架 portal 插入 body 的内容）
        const tooltips = detectVisibleTooltips()

        // 根据 responseMode 与熔断结果确定最终 kind 及 content：
        // both 模式因 content 已包含完整页面树，固定返回 kind: 'full'（不带 baseRev），防止宿主按纯 diff 折叠丢弃整页树
        let kind: SnapshotKind = 'full'
        let displayContent = yaml
        if (responseMode === 'diff') {
          kind = diff.kind
          displayContent = diff.kind === 'full' ? yaml : diff.diffText
        } else if (responseMode === 'both') {
          displayContent = `【全量页面树】:\n${yaml}\n\n【增量差异】:\n${diff.kind === 'full' ? '（首次/刷新/大幅变化，无增量差异）' : diff.diffText}`
        }

        // 全部字段平铺进 stateObj，直接返回 JSON 便于反序列化（与宿主快照折叠层及 webmcp-cli 对齐）
        const stateObj: BrowserStateSnapshot = {
          kind,
          sessionId,
          url,
          title,
          rev: diff.rev,
          ...(diff.kind === 'diff' && kind === 'diff' ? { baseRev: diff.baseRev } : {}),
          content: displayContent,
          ...(dialogs.length > 0 ? { dialogs } : {}),
          ...(validationErrors.length > 0 ? { validationErrors } : {}),
          ...(tooltips.length > 0 ? { tooltips } : {})
        }
        return { content: [{ type: 'text', text: JSON.stringify(stateObj) }] }
      })

    const actionError = (msg: string) => guardedError(() => createActionErrorResult(msg, buildBrowserStateResponse))

    const staleRefError = (action: RefActionName, index: number) =>
      guardedError(() => createStaleRefErrorResult(action, index, window.location.href, stateCache.getCurrentRev()))

    return {
      presentationSources,
      isStale,
      getSessionId: () => sessionId,
      getCurrentRev: () => stateCache.getCurrentRev(),
      getRef: (index: number) => {
        const el = currentRefMap.get(index)
        return el && isActiveDocument(el.ownerDocument) ? el : undefined
      },
      indicateTarget: (el: HTMLElement) => {
        showMaskFor('pointer')
        simulatorMask.borderElement(el)
        const rect = el.getBoundingClientRect()
        simulatorMask.setCursorPosition(rect.left + rect.width / 2, rect.top + rect.height / 2)
      },
      signal,
      pageController,
      refAllocator,
      setRefMap: (map: RefMap) => {
        if (isStale()) return
        currentRefMap = map
      },
      buildBrowserStateResponse,
      resolveRefOrError: async (action: RefActionName, index: number) => {
        const el = isStale() ? undefined : currentRefMap.get(index)
        if (el && el.isConnected && isActiveDocument(el.ownerDocument)) {
          return { ok: true, el }
        }
        return {
          ok: false,
          error: await staleRefError(action, index)
        }
      },
      errContent,
      actionError
    }
  }

  /**
   * 文档是否仍是其窗口的当前文档。iframe 导航、移除或替换后，旧文档的元素仍 isConnected，
   * 但旧文档不再是当前文档（WebDriver 据此判定元素失效）；读取被销毁窗口的属性可能抛错
   */
  function isActiveDocument(doc: Document): boolean {
    try {
      return doc.defaultView?.document === doc
    } catch {
      return false
    }
  }

  function borderTargetElement(index: number | undefined) {
    if (index === undefined) return
    const el = currentRefMap.get(index)
    if (el) simulatorMask.borderElement(el)
  }

  function showMaskFor(kind: CursorKind) {
    simulatorMask.show({ showCursor: resolveShowCursor(kind) })
  }

  function hideCursorKeepMask() {
    const mode = getPageAgentToolConfig().cursorMode ?? 'actionOnly'
    if (mode === 'always') return
    if (simulatorMask.shown) {
      simulatorMask.show({ showCursor: false })
    }
  }

  function createHandle(): RegisteredPageAgentToolHandle {
    // 每次调用时读取当前共用的遮罩：后续注册替换了遮罩时，本句柄仍作用于页面上正在使用的实例
    const currentMask = () => window.__pageAgentSimulatorMask ?? simulatorMask
    return {
      showMask: async (options?: ShowMaskOptions) => {
        currentMask().show({ showCursor: resolveShowCursor('host', options?.showCursor) })
      },
      hideMask: async () => {
        currentMask().hide()
      },
      resetSession: () => {
        // 与遮罩保持一致：重复注册后旧句柄同样委托给当前生效实例的 resetSession
        ;(window.__pageAgentResetSession ?? resetSession)()
      }
    }
  }

  /** 页面离开时已经收尾：旧页面从往返缓存恢复后，旧调用不能关闭新调用正在使用的遮罩 */
  async function hideMaskAfterCall(signal: AbortSignal) {
    if (!signal.aborted && getPageAgentToolConfig().removeMaskAfterToolCall) await pageController.hideMask()
  }

  async function executePageAgentTool(raw: PageAgentToolInput, ctx: ActionContext) {
    const startedAt = Date.now()
    const args = raw?.action === 'batch' ? validateBatchInputStructure(raw) : inputSchema.parse(raw)
    if (!args)
      return createCodedErrorResult('INVALID_BATCH_INPUT', '批次参数不合法', {
        url: location.href,
        rev: stateCache.getCurrentRev(),
        sessionId
      })
    const run = async (expired = false) => {
      if (ctx.isStale!()) {
        if (args.action === 'batch')
          return createCodedErrorResult('SESSION_RESET', '排队批次所属会话已失效', {
            url: location.href,
            batch: {
              batchId: args.batchId ?? `batch-${startedAt}`,
              status: 'cancelled',
              totalSteps: args.steps!.length,
              completedCount: 0,
              elapsedMs: Date.now() - startedAt,
              interruptedReason: 'session_reset',
              steps: [],
              remainingStepIds: args.steps!.map((step, i) => step.id ?? `s${i + 1}`)
            }
          })
        return createSessionResetErrorResult(location.href)
      }
      if (args.action === 'batch') {
        if (expired)
          return createCodedErrorResult('BATCH_TIMEOUT', '批次排队已超时', {
            url: location.href,
            rev: stateCache.getCurrentRev(),
            sessionId
          })
        const invalid = validateBatchContext(args, ctx, startedAt)
        if (invalid) return invalid
      }
      if (args.action !== 'batch' && Date.now() >= (args.dispatchDeadlineMs ?? Infinity)) {
        const error = '传输请求已超时，排队操作未执行'
        return { isError: true as const, error, content: [{ type: 'text' as const, text: error }] }
      }
      return executeUnlocked(args, ctx, startedAt)
    }
    if (args.action === 'clipboard') return run()
    if (args.action !== 'batch') return enqueuePageExecution(run)

    // 只提前结束调用方的等待。队列仍串行等待前序操作，轮到已过期的批次时直接跳过。
    const deadline = batchDeadline(args, startedAt)
    return new Promise<Awaited<ReturnType<typeof run>>>((resolve, reject) => {
      let expired = false
      const timer = setTimeout(
        () => {
          expired = true
          resolve(run(true))
        },
        Math.max(0, deadline - Date.now())
      )
      void enqueuePageExecution(async () => {
        clearTimeout(timer)
        if (!expired) resolve(await run())
      }).catch(reject)
    })
  }

  async function executeUnlocked(args: PageAgentToolInput, ctx: ActionContext, startedAt: number) {
    const { signal } = ctx
    try {
      signal.throwIfAborted()
      let ret: { content: Array<{ type: 'text'; text: string }> }

      switch (args.action) {
        case 'batch':
          ret = await handleBatch(args, ctx, startedAt)
          await hideMaskAfterCall(signal)
          break
        // ─── 感知/脚本类：仅呼吸灯，无鼠标图标 ──────────────────────────────
        case 'browserState':
          showMaskFor('observe')
          ret = await handleBrowserState(args, ctx)
          await hideMaskAfterCall(signal)
          break
        case 'executeJavascript':
          if (getPageAgentToolConfig().enableExecuteJavascript && args.script) {
            showMaskFor('observe')
            coordinator.scriptRunning = true
            try {
              ret = await handleExecuteJavascript(args, ctx)
            } finally {
              coordinator.scriptRunning = false
            }
            await hideMaskAfterCall(signal)
          } else {
            const error = args.script ? '当前环境禁用 executeJavascript 工具' : '脚本执行异常: 缺少javascript代码'
            return { isError: true as const, error, content: [{ type: 'text' as const, text: error }] }
          }
          break
        case 'searchTree':
          showMaskFor('observe')
          ret = await handleSearchTree(args, ctx)
          await hideMaskAfterCall(signal)
          break
        // ─── 滚动类：仅呼吸灯，无静止鼠标图标 ───────────────────────────────
        case 'scroll':
          showMaskFor('observe')
          ret = await handleScroll(args, ctx)
          await hideMaskAfterCall(signal)
          break
        // ─── 精准操作类：呼吸灯 + 鼠标图标 ─────────────────────────────────
        case 'click':
          showMaskFor('pointer')
          borderTargetElement(args.index)
          ret = await handleClick(args, ctx)
          await hideMaskAfterCall(signal)
          break
        case 'fill':
          showMaskFor('pointer')
          borderTargetElement(args.index)
          ret = await handleFill(args, ctx)
          await hideMaskAfterCall(signal)
          break
        case 'select':
          showMaskFor('pointer')
          borderTargetElement(args.index)
          ret = await handleSelect(args, ctx)
          await hideMaskAfterCall(signal)
          break
        case 'hover':
          showMaskFor('pointer')
          borderTargetElement(args.index)
          const el = args.index !== undefined ? currentRefMap.get(args.index) : undefined
          if (el) {
            const rect = el.getBoundingClientRect()
            const frame = frameOffset(el)
            simulatorMask.setCursorPosition(frame.x + rect.left + rect.width / 2, frame.y + rect.top + rect.height / 2)
          }
          ret = await handleHover(args, ctx)
          await hideMaskAfterCall(signal)
          break
        case 'clipboard':
          ret = await handleClipboard(args, ctx)
          break
        default:
          ret = { content: [{ type: 'text' as const, text: `未知操作: ${args.action}` }] }
      }
      return ret
    } catch (error) {
      // 仅对指针/输入类 DOM 交互异常包装为带最新整页状态的错误返回
      if (isPointerInputAction(args.action)) {
        return ctx.actionError(
          `${REF_ACTION_LABELS[args.action]}执行异常: ${error instanceof Error ? error.message : String(error)}`
        )
      }
      await hideMaskAfterCall(signal)
      if (args.action === 'executeJavascript') {
        let message = '脚本执行异常'
        try {
          message = `异常: ${String(error)}`
        } catch {
          // 脚本可抛出无法转换为字符串的对象。
        }
        return { isError: true as const, error: message, content: [{ type: 'text' as const, text: message }] }
      }
      throw error
    } finally {
      if (!signal.aborted && args.action !== 'clipboard') {
        simulatorMask.removeBorderElement()
        hideCursorKeepMask()
      }
    }
  }
  /**
   * 页面离开时立即返回并中止动作。之后旧页面被销毁，或被浏览器冻结在往返缓存（bfcache）中：
   * 冻结期间扩展的 scripting.executeScript 一直收不到结果；恢复后动作从冻结处继续，由 signal 阻止它再操作页面。
   */
  async function runPageAgentTool(args: PageAgentToolInput) {
    const controller = new AbortController()
    const ctx = createInvocationContext(sessionGeneration, controller.signal)
    let onPageHide!: () => void
    const left = new Promise<{ content: Array<{ type: 'text'; text: string }> }>((resolve) => {
      onPageHide = () => {
        // 使当前代次失效，未完成的动作不会写入新的状态基线
        endTurn()
        const text = describePageLeft(args?.action ?? 'unknown', ctx.currentAction)
        resolve(
          args?.action === 'batch'
            ? createCodedErrorResult('BATCH_INTERRUPTED', `${text}未收到完整批次回执，剩余步骤执行状态未知。`, {
                navigatedMidBatch: true,
                url: location.href
              })
            : { content: [{ type: 'text', text }] }
        )
        // 动作可能永不结束，在此收起遮罩；clipboard 不使用遮罩，当前显示的遮罩属于宿主
        simulatorMask.removeBorderElement()
        hideCursorKeepMask()
        if (args?.action !== 'clipboard' && getPageAgentToolConfig().removeMaskAfterToolCall) simulatorMask.hide()
        controller.abort()
      }
    })
    window.addEventListener('pagehide', onPageHide)
    try {
      return await Promise.race([executePageAgentTool(args, ctx), left])
    } finally {
      window.removeEventListener('pagehide', onPageHide)
    }
  }

  // ─── 工具注册（名称与 inputSchema 与原版完全一致）────────────────────────
  // replace 语义：重复调用前先注销同名工具（polyfill 对重复 register 会抛错）
  const modelContext = (document as any).modelContext
  if (!modelContext) {
    console.warn('[next-sdk] modelContext is not available, skipping page-agent-tool registration.')
    return createHandle()
  }
  // Chrome 146+ 原生 registerTool 在非 origin-keyed 文档上 reject SecurityError DOMException；
  // 强制 polyfill 后若仍读到 native，禁止调用，避免注册失败或杀渲染进程。
  if (!isBuiltinWebMCPPolyfill(modelContext)) {
    console.warn('[next-sdk] page-agent-tool 跳过原生 modelContext.registerTool（Chrome 146+ 可能抛出 DOMException）')
    return createHandle()
  }
  // 完整工具配置（顶层选项 enableHighlight + 统一无障碍配置 a11yConfig）：与默认配置合并后
  // 得到运行期唯一生效的配置（存于 window.__webmcpcli_toolConfig），后续可通过
  // setPageAgentToolConfig 在运行期继续修改（追加式合并/函数式过滤/整体替换）
  setPageAgentToolConfig(options, { mode: 'replace' })

  // Failed/skipped registration must not invalidate the tool which is still serving calls.
  const registrationId = ++coordinator.activeRegistrationId
  try {
    if ((window as any).__pageAgentToolAbortController) {
      ;(window as any).__pageAgentToolAbortController.abort()
    }
  } catch {
    // 首次注册或不存在时忽略
  }

  const abortController = new AbortController()
  ;(window as any).__pageAgentToolAbortController = abortController
  // 注销旧实例后才更新全局 resetSession 指针，避免提前返回（如跳过原生 modelContext）覆盖仍在运行的旧实例
  window.__pageAgentResetSession = resetSession

  // 5.x registerTool 返回 Promise；校验失败不能变成未处理 rejection
  void Promise.resolve(
    modelContext.registerTool(
      {
        name: 'page-agent-tool',
        description,
        // @ts-ignore
        inputSchema: zodToJsonSchema(inputSchema) as any,
        async execute(args: PageAgentToolInput) {
          try {
            return await runPageAgentTool(args)
          } catch (error) {
            return { content: [{ type: 'text' as const, text: `异常: ${String(error)}` }] }
          }
        }
      },
      { signal: abortController.signal }
    )
  ).catch((err: unknown) => {
    // 注册失败时释放可能已取得的同名表单占用。
    abortController.abort()
    const detail =
      err instanceof DOMException
        ? `${err.name}${err.message ? `: ${err.message}` : ''} (DOMException)`
        : err instanceof Error
          ? `${err.name}: ${err.message}`
          : String(err)
    console.warn('[next-sdk] page-agent-tool 注册失败:', detail, err)
  })

  setupPageAgentToolEventBridge(runPageAgentTool, pageController, {
    getRefMap: () => currentRefMap,
    endTurn
  })

  return createHandle()
}
