/**
 * WxtBrowserAdapter
 *
 * 经本机组件（native-host）与浏览器扩展通信的 BrowserAdapter，复用用户已有的浏览器数据与账号。
 * 第一次调用时才发现并连接 host，连上后按扩展 instanceId 固定实例：之后实例消失报 -32065，不改选别的浏览器。
 */

import { BRIDGE_ERROR_CODE, BRIDGE_METHODS } from '../bridge/protocol.js'
import {
  BridgeError,
  HostConnection,
  discoverHosts,
  selectHost,
  type CallOptions
} from '../bridge/host-client.js'
import type { ResolvedSession } from '../bridge/session.js'
import type { BrowserAdapter, BrowserStateResult, TabsOptions } from './interface.js'

const SUB_AGENT_TIMEOUT_MS = 180_000

/** 扩展 browser/screenshot 的结果，见 specs/REQ-20261215-wxt-screenshot §1 */
export type ScreenshotResult =
  | { status: 'captured'; receipt: Record<string, unknown>; image: { mimeType: string; data: string } }
  | { status: 'failed'; code: string; message: string }

export interface WxtAdapterOptions {
  /** 目标浏览器：品牌名或 instanceId，来自 --browser 或 WEBMCP_BROWSER */
  target?: string
  /** 显示在扩展面板「已连接的客户端」中的名称 */
  clientName?: string | (() => string)
  runDir?: string
  /** 本客户端的会话，见 resolveSession */
  session?: ResolvedSession
  /** 会话降级等提示；默认写 stderr，stdout 只输出命令结果 */
  warn?: (message: string) => void
}

export class WxtBrowserAdapter implements BrowserAdapter {
  private connection: HostConnection | null = null
  private connecting: Promise<HostConnection> | null = null
  private pinnedInstanceId?: string
  private warnedSessionUnsupported = false

  constructor(private readonly options: WxtAdapterOptions = {}) {}

  /** 立即发现并连接 host（CLI 命令用）；MCP server 不调用，首次工具调用时再连接 */
  async ensureConnected(): Promise<void> {
    await this.getConnection()
  }

  async getState(tabId?: string | number): Promise<BrowserStateResult> {
    return (await this.call(BRIDGE_METHODS.BROWSER_STATE, { tabId: toTabId(tabId) })) as BrowserStateResult
  }

  async callTool(toolName: string, args: Record<string, unknown>, tabId?: string | number): Promise<unknown> {
    return this.call(BRIDGE_METHODS.TOOL_CALL, { toolName, toolArgs: args, tabId: toTabId(tabId) })
  }

  async tabs(action: 'open' | 'close' | 'switch' | 'back' | 'forward', options: TabsOptions): Promise<unknown> {
    return this.call(BRIDGE_METHODS.BROWSER_TABS, { tabAction: action, ...options, tabId: toTabId(options.tabId) })
  }

  /** 截取本会话一个 Tab 的可见视口；扩展返回的截图失败放在结果里，桥接层错误抛 BridgeError */
  async screenshot(tabId?: number): Promise<ScreenshotResult> {
    try {
      return (await this.call(BRIDGE_METHODS.BROWSER_SCREENSHOT, { tabId })) as ScreenshotResult
    } catch (error) {
      if (error instanceof BridgeError && error.code === BRIDGE_ERROR_CODE.METHOD_NOT_FOUND) {
        throw new BridgeError(
          error.code,
          '当前 TinyRobot 扩展版本不支持截图（browser/screenshot），请升级扩展后重试'
        )
      }
      throw error
    }
  }

  /** 委托扩展内 Tiny Robot 子代理闭环执行高层任务 */
  async runSubAgent(
    instruction: string,
    options: {
      tabId?: number
      maxSteps?: number
      progressToken?: string | number
      onProgress?: (params: Record<string, unknown>) => void
    } = {},
    timeoutMs?: number
  ): Promise<unknown> {
    const params: Record<string, unknown> = { instruction, tabId: options.tabId, maxSteps: options.maxSteps }
    if (options.progressToken != null) params.progressToken = options.progressToken
    return this.call(BRIDGE_METHODS.SUB_AGENT_RUN, params, {
      timeoutMs: timeoutMs ?? SUB_AGENT_TIMEOUT_MS,
      onProgress: options.onProgress
    })
  }

  /** 获取已注册的 Skills 列表（L1 索引） */
  async listSkills(): Promise<unknown> {
    return this.call(BRIDGE_METHODS.SKILLS_LIST, {})
  }

  /** 读取指定 Skill 的详细指令（L2 详情） */
  async getSkill(name: string): Promise<unknown> {
    return this.call(BRIDGE_METHODS.SKILLS_GET, { name })
  }

  /** 读取 Skill 关联资源（L3 资源） */
  async readSkillResource(name: string, resourcePath: string): Promise<unknown> {
    return this.call(BRIDGE_METHODS.SKILLS_READ_RESOURCE, { name, resourcePath })
  }

  async dispose(): Promise<void> {
    this.connection?.close()
    this.connection = null
  }

  private async call(method: string, params: Record<string, unknown>, options?: CallOptions): Promise<unknown> {
    const connection = await this.getConnection()
    return connection.call(method, params, options)
  }

  private getConnection(): Promise<HostConnection> {
    if (this.connection && !this.connection.closed) return Promise.resolve(this.connection)
    if (!this.connecting) {
      this.connecting = this.connect().finally(() => {
        this.connecting = null
      })
    }
    return this.connecting
  }

  private async connect(): Promise<HostConnection> {
    const candidates = await discoverHosts({ runDir: this.options.runDir })
    let candidate
    if (this.pinnedInstanceId) {
      const pinned = this.pinnedInstanceId
      candidate = candidates.find((item) => item.metadata.extension.instanceId === pinned)
      if (!candidate) {
        throw new BridgeError(
          BRIDGE_ERROR_CODE.BROWSER_NOT_FOUND,
          `本会话连接的浏览器实例（instanceId: ${pinned}）已不可用，不会改连其他浏览器。请重新打开该浏览器，或重启 MCP 会话`
        )
      }
    } else {
      candidate = selectHost(candidates, this.options.target)
    }
    const name = typeof this.options.clientName === 'function' ? this.options.clientName() : this.options.clientName
    const session = this.options.session
    const connection = await HostConnection.open(candidate, { name: name || 'webmcp-cli', session: session?.session })
    if (session?.session && !connection.hello.capabilities?.session) this.handleSessionUnsupported(connection, session)
    this.pinnedInstanceId ??= connection.hello.extension?.instanceId ?? candidate.metadata.extension.instanceId
    this.connection = connection
    return connection
  }

  /** 显式会话：断开并报 -32067；自动取得的会话：提示一次后按共享会话继续 */
  private handleSessionUnsupported(connection: HostConnection, session: ResolvedSession): void {
    if (session.explicit) {
      connection.close()
      throw new BridgeError(
        BRIDGE_ERROR_CODE.SESSION_UNSUPPORTED,
        `浏览器扩展不支持按会话隔离（会话 ${session.session} 来自 ${session.source}）。请升级扩展，或去掉 --session / WEBMCP_SESSION 按共享会话使用`
      )
    }
    if (this.warnedSessionUnsupported) return
    this.warnedSessionUnsupported = true
    ;(this.options.warn ?? defaultWarn)(
      `浏览器扩展不支持按会话隔离，按共享会话执行：与其他未区分会话的外部 Agent 共用 Tab 与授权。升级扩展后自动按 ${session.source} 区分`
    )
  }
}

function defaultWarn(message: string): void {
  process.stderr.write(`[webmcp-cli] ${message}\n`)
}

function toTabId(tabId: string | number | undefined): number | undefined {
  if (typeof tabId === 'string') return parseInt(tabId, 10) || undefined
  return tabId
}
