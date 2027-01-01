/**
 * native-host：浏览器经 Native Messaging 启动的本机进程。
 *
 * - stdio 一侧对扩展：只有这一侧发来的 JSON-RPC 请求会被当作反向调用执行。
 * - 本机 socket 一侧对客户端（CLI、MCP server）：只能发页面请求，host 改写 id 后转给扩展。
 *
 * 契约见 specs/REQ-20261214-wxt-native-messaging。
 */

import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import packageJson from '../../package.json'
import {
  BASH_EVENTS,
  BRIDGE_ERROR_CODE,
  BRIDGE_FEATURES,
  BRIDGE_METHODS,
  HOST_TO_EXTENSION_FRAME_LIMIT,
  INBOUND_FRAME_LIMIT,
  PROTOCOL_VERSION,
  SESSION_PATTERN,
  SUB_AGENT_PROGRESS_EVENT,
  TERMINAL_EVENTS,
  isProtocolCompatible,
  isReverseCallMethod,
  type DetectedAgentInfo,
  type ExtensionInfo,
  type HostCapabilities
} from './protocol.js'
import { FrameDecoder, encodeFrame } from './frame.js'
import { defaultRunDir, socketPathFor } from './paths.js'
import { listHostShells } from './host-shells.js'
import { applyEnvSnapshot, loadEnvSnapshot } from './host-env.js'
import { isProcessAlive } from './process-util.js'
import {
  executeBash as defaultExecuteBash,
  BashInvalidParamsError,
  BashTimeoutError,
  type ExecBashParams,
  type ExecBashResult
} from './bash-executor.js'
import { pickDirectory as defaultPickDirectory } from './directory-picker.js'
import { detectHostAgents as defaultDetectHostAgents } from './agent-detector.js'
import {
  GitWorktreeError,
  createGitWorktree,
  getGitRepoInfo,
  getGitStatusSummary,
  listGitWorktrees,
  removeGitWorktree,
  type GitExec
} from './git-worktree.js'
import { PtyDaemonClient } from './pty-daemon-client.js'
import {
  DEFAULT_MAX_TERMINAL_SESSIONS,
  TerminalSessionLimitError,
  TerminalSessionManager,
  applyTerminalBackpressure,
  type TerminalNotificationFrame,
  type TerminalPtySpawn
} from './terminal-session.js'

const TERMINAL_BACKPRESSURE_POLL_MS = 50
/** 拆分超限通知时每段的字符数。序列化后每个 UTF-16 码元最多 6 字节（\u00XX），不会超过帧上限 */
const SPLIT_CHUNK_CHARS = 100_000
const EXIT_FLUSH_TIMEOUT_MS = 1_000
/** 路由最长保留时间：内置客户端最长等待 180 秒（子代理），到期回 -32000，避免扩展不回复时路由一直留到客户端断开 */
const ROUTE_TIMEOUT_MS = 10 * 60_000

export const HOST_CAPABILITIES: HostCapabilities = {
  fs: false,
  terminal: { maxSessions: DEFAULT_MAX_TERMINAL_SESSIONS, persist: true, launchArgs: true },
  clientList: true,
  git: { worktree: true },
  agent: { detect: true },
  features: [
    BRIDGE_FEATURES.TERMINAL_PERSIST,
    BRIDGE_FEATURES.TERMINAL_LAUNCH_ARGS,
    BRIDGE_FEATURES.GIT_WORKTREE,
    BRIDGE_FEATURES.AGENT_DETECT
  ]
}

/** host 写在运行目录里的 `<id>.json`，客户端据此发现 host */
export interface HostMetadata {
  pid: number
  socketPath: string
  hostVersion: string
  protocolVersion: string
  startedAt: number
  origin?: string
  extension: ExtensionInfo
}

export interface NativeHostOptions {
  input: Readable
  output: Writable
  runDir: string
  hostVersion: string
  /** socket 与元数据的文件名，默认 PID */
  id?: string
  /** 浏览器传入的调用方 origin（chrome-extension://<ID>/） */
  origin?: string
  executeBash?: (params: ExecBashParams) => Promise<ExecBashResult>
  pickDirectory?: (options: { title?: string; defaultPath?: string }) => Promise<string | null>
  spawnPty?: TerminalPtySpawn
  /** 是否经独立常驻 pty-daemon 托管持久 PTY；默认在未注入 spawnPty 时启用 */
  usePtyDaemon?: boolean
  detectAgents?: (params: { agents?: string[] }) => Promise<{ detected: DetectedAgentInfo[] }>
  execGit?: GitExec
  onExit?: (code: number) => void
  log?: (message: string) => void
  /** 测试注入，默认 ROUTE_TIMEOUT_MS */
  routeTimeoutMs?: number
}

type JsonRpcId = string | number
/** 扩展的反向调用沿用原终端契约，另外接受 null（JSON-RPC 允许） */
type ReverseCallId = JsonRpcId | null

interface HostClient {
  clientId: string
  socket: net.Socket
  connectedAt: number
  helloDone: boolean
  name?: string
  pid?: number
  session?: string
}

interface PendingRoute {
  client: HostClient
  originalId: JsonRpcId
  timer: ReturnType<typeof setTimeout>
}

function isJsonRpcId(id: unknown): id is JsonRpcId {
  return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id))
}

function isReverseCallId(id: unknown): id is ReverseCallId {
  return id === null || isJsonRpcId(id)
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 序列化后超过上限时返回 null */
function encodeWithin(message: unknown, limit: number): Buffer | null {
  const frame = encodeFrame(message)
  return frame.length - 4 > limit ? null : frame
}

function jsonByteLength(message: unknown): number {
  return Buffer.byteLength(JSON.stringify(message), 'utf8')
}

/** 按字符数切分，不把代理对拆到两段 */
function splitText(text: string, size: number): string[] {
  const pieces: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + size, text.length)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1
    pieces.push(text.slice(start, end))
    start = end
  }
  return pieces
}

/** 截断 stdout / stderr 尾部，直到整个响应帧不超过上限 */
export function fitBashResponse(id: ReverseCallId, result: ExecBashResult, limit = HOST_TO_EXTENSION_FRAME_LIMIT) {
  let fitted: ExecBashResult = { ...result }
  let response = { jsonrpc: '2.0' as const, id, result: fitted }
  let size = jsonByteLength(response)
  while (size > limit) {
    const field = fitted.stdout.length >= fitted.stderr.length ? 'stdout' : 'stderr'
    if (fitted[field].length === 0) return null
    // 序列化后每个字符至少 1 字节，去掉「超出字节数」个字符后至多再循环几轮
    const cut = size - limit + 64
    fitted = { ...fitted, [field]: fitted[field].slice(0, Math.max(0, fitted[field].length - cut)), truncated: true }
    response = { jsonrpc: '2.0', id, result: fitted }
    size = jsonByteLength(response)
  }
  return response
}

function formatSystemRpcError(err: any): { code: number; message: string; data?: Record<string, unknown> } {
  if (err instanceof TerminalSessionLimitError) {
    return { code: BRIDGE_ERROR_CODE.TERMINAL_SESSION_LIMIT, message: err.message }
  }
  if (err instanceof GitWorktreeError) {
    return {
      code: BRIDGE_ERROR_CODE.EXECUTION_FAILED,
      message: err.message,
      data: { code: err.businessCode }
    }
  }
  if (err instanceof BashInvalidParamsError) {
    return { code: BRIDGE_ERROR_CODE.INVALID_PARAMS, message: err.message }
  }
  if (err instanceof BashTimeoutError) {
    return { code: BRIDGE_ERROR_CODE.EXECUTION_TIMEOUT, message: err.message }
  }
  if (typeof err?.code === 'number') {
    return { code: err.code, message: err?.message || '执行失败' }
  }
  return { code: BRIDGE_ERROR_CODE.EXECUTION_FAILED, message: err?.message || '执行失败' }
}

export class NativeHost {
  private readonly id: string
  private readonly routePrefix = randomBytes(4).toString('hex')
  private readonly exec: (params: ExecBashParams) => Promise<ExecBashResult>
  private readonly pick: (options: { title?: string; defaultPath?: string }) => Promise<string | null>
  private readonly detectAgentsFn: (params: { agents?: string[] }) => Promise<{ detected: DetectedAgentInfo[] }>
  private readonly usePtyDaemon: boolean
  private readonly log: (message: string) => void
  private extension: ExtensionInfo | null = null
  /** 扩展在 hello 中声明了会话能力；host 据此在客户端的 hello_ok 中声明 session */
  private extensionSupportsSession = false
  private server: net.Server | null = null
  private socketPath: string | null = null
  private metadataPath: string | null = null
  private readonly clients = new Map<string, HostClient>()
  private clientSequence = 0
  private routeSequence = 0
  private readonly pending = new Map<string, PendingRoute>()
  private terminals: TerminalSessionManager | null = null
  private ptyDaemonClient: PtyDaemonClient | null = null
  private terminalPoll: ReturnType<typeof setInterval> | null = null
  private readonly runningBash = new Set<AbortController>()
  private closed = false

  constructor(private readonly options: NativeHostOptions) {
    this.id = options.id ?? String(process.pid)
    this.exec = options.executeBash ?? defaultExecuteBash
    this.pick = options.pickDirectory ?? defaultPickDirectory
    this.detectAgentsFn = options.detectAgents ?? ((params) => defaultDetectHostAgents(params))
    this.usePtyDaemon = options.usePtyDaemon ?? !options.spawnPty
    this.log = options.log ?? (() => {})
  }

  start(): void {
    const decoder = new FrameDecoder(INBOUND_FRAME_LIMIT, (message) => this.handleExtensionMessage(message))
    this.options.input.on('data', (chunk: Buffer) => {
      if (this.closed) return
      try {
        decoder.push(chunk)
      } catch (err) {
        this.log(`扩展发来无效帧，退出: ${err instanceof Error ? err.message : String(err)}`)
        this.shutdown(1)
      }
    })
    this.options.input.on('end', () => this.shutdown(0))
    this.options.input.on('close', () => this.shutdown(0))
    this.options.output.on('error', () => this.shutdown(1))
  }

  /** 结束瞬态终端与 bash（持久会话经 pty-daemon 保留），删除 socket 与元数据，输出排空后回调 onExit */
  shutdown(code: number): void {
    if (this.closed) return
    this.closed = true
    this.clearTerminalPoll()
    this.ptyDaemonClient?.disconnect()
    this.ptyDaemonClient = null
    this.terminals?.disposeAll()
    for (const controller of this.runningBash) controller.abort()
    this.runningBash.clear()
    for (const client of this.clients.values()) client.socket.destroy()
    this.clients.clear()
    for (const route of this.pending.values()) clearTimeout(route.timer)
    this.pending.clear()
    this.server?.close()
    this.removePublishedFiles()

    let exited = false
    const exit = () => {
      if (exited) return
      exited = true
      this.options.onExit?.(code)
    }
    const fallback = setTimeout(exit, EXIT_FLUSH_TIMEOUT_MS)
    try {
      this.options.output.write(Buffer.alloc(0), () => {
        clearTimeout(fallback)
        exit()
      })
    } catch {
      clearTimeout(fallback)
      exit()
    }
  }

  // ─── 扩展一侧 ───────────────────────────────────────────────────────────

  private handleExtensionMessage(message: unknown): void {
    if (this.closed) return
    if (!isRecord(message)) return
    if (!this.extension) {
      if (message.type !== 'hello') {
        this.log(`扩展的第一条消息不是 hello，退出`)
        this.shutdown(1)
        return
      }
      void this.handleExtensionHello(message)
      return
    }
    if (message.type === 'client/disconnect') {
      this.clients.get(String(message.clientId))?.socket.destroy()
      return
    }
    if (message.type !== undefined || message.jsonrpc !== '2.0') return

    const hasMethod = typeof message.method === 'string'
    if (hasMethod && message.id === undefined) {
      if (message.method === SUB_AGENT_PROGRESS_EVENT) this.routeProgress(message)
      return
    }
    if (!hasMethod && message.id !== undefined) {
      this.routeResponse(message)
      return
    }
    if (hasMethod) void this.handleReverseCall(message)
  }

  private async handleExtensionHello(message: Record<string, any>): Promise<void> {
    if (!isProtocolCompatible(message.protocolVersion)) {
      this.log(`协议版本不兼容: extension=${message.protocolVersion}, host=${PROTOCOL_VERSION}`)
      this.writeToExtension({
        type: 'hello_error',
        reason: 'protocol_mismatch',
        protocolVersion: PROTOCOL_VERSION,
        hostVersion: this.options.hostVersion
      })
      this.shutdown(1)
      return
    }
    this.extensionSupportsSession = message.capabilities?.session === true
    this.extension = {
      extensionVersion: typeof message.extensionVersion === 'string' ? message.extensionVersion : undefined,
      instanceId: typeof message.instanceId === 'string' ? message.instanceId : undefined,
      browser: { brands: Array.isArray(message.browser?.brands) ? message.browser.brands.map(String) : [] }
    }
    try {
      await this.publish()
    } catch (err) {
      this.log(`发布 socket 失败，退出: ${err instanceof Error ? err.message : String(err)}`)
      this.shutdown(1)
      return
    }
    if (this.closed) return
    this.writeToExtension({
      type: 'hello_ok',
      protocolVersion: PROTOCOL_VERSION,
      hostVersion: this.options.hostVersion,
      capabilities: { ...HOST_CAPABILITIES, shells: listHostShells() }
    })
    this.broadcastClients()
  }

  private routeResponse(message: Record<string, any>): void {
    const routeId = String(message.id)
    const route = this.pending.get(routeId)
    if (!route) {
      this.log(`丢弃无人等待的响应: id=${routeId}`)
      return
    }
    this.pending.delete(routeId)
    clearTimeout(route.timer)
    this.writeToClient(route.client, { ...message, id: route.originalId })
  }

  private expireRoute(routeId: string): void {
    const route = this.pending.get(routeId)
    if (!route) return
    this.pending.delete(routeId)
    this.writeToClient(route.client, {
      jsonrpc: '2.0',
      id: route.originalId,
      error: { code: BRIDGE_ERROR_CODE.REQUEST_TIMEOUT, message: '等待扩展响应超时，操作是否已执行未知' }
    })
  }

  private routeProgress(message: Record<string, any>): void {
    const route = this.pending.get(String(message.params?.requestId))
    if (!route) return
    this.writeToClient(route.client, { ...message, params: { ...message.params, requestId: route.originalId } })
  }

  private async handleReverseCall(message: Record<string, any>): Promise<void> {
    const { id, method, params } = message
    if (!isReverseCallId(id)) {
      // 原终端契约：不执行，响应 id 为 null，不回显原 id
      this.writeToExtension({
        jsonrpc: '2.0',
        id: null,
        error: { code: BRIDGE_ERROR_CODE.INVALID_PARAMS, message: '无效的请求 id' }
      })
      return
    }
    try {
      switch (method) {
        case BRIDGE_METHODS.SYSTEM_BASH:
          await this.runBash(id, isRecord(params) ? params : {})
          return
        case BRIDGE_METHODS.SYSTEM_PICK_DIRECTORY: {
          const selectedPath = await this.pick({
            title: typeof params?.title === 'string' ? params.title : undefined,
            defaultPath: typeof params?.defaultPath === 'string' ? params.defaultPath : undefined
          })
          this.respondToExtension(id, { path: selectedPath, selectedPath, canceled: selectedPath === null })
          return
        }
        case BRIDGE_METHODS.TERMINAL_OPEN:
        case BRIDGE_METHODS.TERMINAL_INPUT:
        case BRIDGE_METHODS.TERMINAL_RESIZE:
        case BRIDGE_METHODS.TERMINAL_CLOSE:
        case BRIDGE_METHODS.TERMINAL_LIST:
        case BRIDGE_METHODS.TERMINAL_ATTACH:
        case BRIDGE_METHODS.TERMINAL_DETACH:
        case BRIDGE_METHODS.TERMINAL_UPDATE_META: {
          const result = await this.invokeTerminalMethod(method, isRecord(params) ? params : {})
          this.respondToExtension(id, result)
          return
        }
        case BRIDGE_METHODS.AGENT_DETECT: {
          const result = await this.detectAgentsFn(isRecord(params) ? params : {})
          this.respondToExtension(id, result)
          return
        }
        case BRIDGE_METHODS.GIT_REPO_INFO: {
          const result = await getGitRepoInfo(isRecord(params) ? params : {}, this.options.execGit)
          this.respondToExtension(id, result)
          return
        }
        case BRIDGE_METHODS.GIT_WORKTREE_LIST: {
          const result = await listGitWorktrees(isRecord(params) ? params : {}, this.options.execGit)
          this.respondToExtension(id, result)
          return
        }
        case BRIDGE_METHODS.GIT_WORKTREE_CREATE: {
          const result = await createGitWorktree(isRecord(params) ? params : {}, this.options.execGit)
          this.respondToExtension(id, result)
          return
        }
        case BRIDGE_METHODS.GIT_WORKTREE_REMOVE: {
          const activeCwds = await this.getActiveTerminalCwds()
          const result = await removeGitWorktree(isRecord(params) ? params : {}, {
            execGit: this.options.execGit,
            activeSessionCwds: activeCwds
          })
          this.respondToExtension(id, result)
          return
        }
        case BRIDGE_METHODS.GIT_STATUS_SUMMARY: {
          const result = await getGitStatusSummary(isRecord(params) ? params : {}, this.options.execGit)
          this.respondToExtension(id, result)
          return
        }
        default:
          this.writeToExtension({
            jsonrpc: '2.0',
            id,
            error: { code: BRIDGE_ERROR_CODE.METHOD_NOT_FOUND, message: `不支持的方法: ${method}` }
          })
      }
    } catch (err) {
      this.writeToExtension({ jsonrpc: '2.0', id, error: formatSystemRpcError(err) })
    }
  }

  private async runBash(id: ReverseCallId, params: Record<string, any>): Promise<void> {
    const controller = new AbortController()
    this.runningBash.add(controller)
    try {
      const result = await this.exec({
        ...(params as ExecBashParams),
        signal: controller.signal,
        onOutput: (chunk) => {
          if (!chunk.text || this.closed) return
          this.sendSplitNotification(BASH_EVENTS.OUTPUT, { id, stream: chunk.stream, text: chunk.text }, 'text')
        }
      })
      if (this.closed) return
      const response = fitBashResponse(id, result)
      if (response) this.writeToExtension(response)
      else this.respondTooLarge(id)
    } finally {
      this.runningBash.delete(controller)
    }
  }

  /** 反向调用的成功结果；超限时改发 -32060 */
  private respondToExtension(id: ReverseCallId, result: unknown): void {
    if (!this.writeToExtension({ jsonrpc: '2.0', id, result })) this.respondTooLarge(id)
  }

  private respondTooLarge(id: ReverseCallId): void {
    this.writeToExtension({
      jsonrpc: '2.0',
      id,
      error: { code: BRIDGE_ERROR_CODE.REQUEST_TOO_LARGE, message: '结果过大，超过发往浏览器的单条消息上限' }
    })
  }

  /** 超限时把 params[field] 拆成多条通知 */
  private sendSplitNotification(method: string, params: Record<string, unknown>, field: string): void {
    if (this.writeToExtension({ jsonrpc: '2.0', method, params })) return
    const text = String(params[field] ?? '')
    for (const piece of splitText(text, SPLIT_CHUNK_CHARS)) {
      this.writeToExtension({ jsonrpc: '2.0', method, params: { ...params, [field]: piece } })
    }
  }

  /** 发往扩展前检查单帧上限；超限时不发送并返回 false。退出后静默丢弃 */
  private writeToExtension(message: unknown): boolean {
    if (this.closed) return true
    const frame = encodeWithin(message, HOST_TO_EXTENSION_FRAME_LIMIT)
    if (!frame) {
      this.log('发往扩展的消息超过单帧上限，未发送')
      return false
    }
    try {
      this.options.output.write(frame)
    } catch {
      // 输出已关闭，随后由 error / end 事件退出
    }
    return true
  }

  // ─── 终端 ───────────────────────────────────────────────────────────────

  private handleTerminalNotification(frame: TerminalNotificationFrame): void {
    if (this.closed) return
    if (frame.method === TERMINAL_EVENTS.OUTPUT) {
      this.sendSplitNotification(frame.method, frame.params, 'data')
    } else {
      this.writeToExtension(frame)
    }
    this.syncTerminalBackpressure()
  }

  private getTerminals(): TerminalSessionManager {
    if (!this.terminals) {
      this.terminals = new TerminalSessionManager({
        spawnPty: this.options.spawnPty,
        send: (frame: TerminalNotificationFrame) => this.handleTerminalNotification(frame)
      })
    }
    return this.terminals
  }

  private getPtyDaemonClient(): PtyDaemonClient {
    if (!this.ptyDaemonClient) {
      this.ptyDaemonClient = new PtyDaemonClient({
        runDir: this.options.runDir,
        onNotification: (frame) => this.handleTerminalNotification(frame)
      })
    }
    return this.ptyDaemonClient
  }

  private async invokeTerminalMethod(method: string, params: Record<string, any>): Promise<unknown> {
    if (this.usePtyDaemon) {
      return this.getPtyDaemonClient().call(method, params)
    }
    const mgr = this.getTerminals()
    switch (method) {
      case BRIDGE_METHODS.TERMINAL_OPEN:
        return mgr.open(params)
      case BRIDGE_METHODS.TERMINAL_INPUT:
        return mgr.input(params)
      case BRIDGE_METHODS.TERMINAL_RESIZE:
        return mgr.resize(params)
      case BRIDGE_METHODS.TERMINAL_CLOSE:
        return mgr.close(params)
      case BRIDGE_METHODS.TERMINAL_LIST:
        return mgr.list(params)
      case BRIDGE_METHODS.TERMINAL_ATTACH:
        return mgr.attach(params)
      case BRIDGE_METHODS.TERMINAL_DETACH:
        return mgr.detach(params)
      case BRIDGE_METHODS.TERMINAL_UPDATE_META:
        return mgr.updateMeta(params)
      default:
        throw new Error(`不支持的终端方法: ${method}`)
    }
  }

  private async getActiveTerminalCwds(): Promise<string[]> {
    if (this.usePtyDaemon) {
      if (!this.ptyDaemonClient) return []
      try {
        const res = await this.ptyDaemonClient.call<{ cwds?: string[] }>('daemon/active_cwds')
        return Array.isArray(res?.cwds) ? res.cwds : []
      } catch {
        return []
      }
    }
    return this.terminals?.listActiveCwds() ?? []
  }

  /** 浏览器读取慢时 stdout 缓冲增长，超过水位暂停所有 PTY 输出 */
  private syncTerminalBackpressure(): void {
    const flow = this.usePtyDaemon ? this.ptyDaemonClient : this.terminals
    if (!flow) return
    applyTerminalBackpressure(this.options.output.writableLength ?? 0, flow)
    if (flow.isOutputPaused()) {
      if (!this.terminalPoll) {
        this.terminalPoll = setInterval(() => {
          if (this.closed) return this.clearTerminalPoll()
          this.syncTerminalBackpressure()
        }, TERMINAL_BACKPRESSURE_POLL_MS)
      }
    } else {
      this.clearTerminalPoll()
    }
  }

  private clearTerminalPoll(): void {
    if (!this.terminalPoll) return
    clearInterval(this.terminalPoll)
    this.terminalPoll = null
  }

  // ─── 客户端一侧 ─────────────────────────────────────────────────────────

  private async publish(): Promise<void> {
    const { runDir } = this.options
    const isWindows = process.platform === 'win32'
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 })
    if (!isWindows) fs.chmodSync(runDir, 0o700)
    removeStaleHosts(runDir)

    const socketPath = socketPathFor(runDir, this.id)
    if (!isWindows) fs.rmSync(socketPath, { force: true })
    const server = net.createServer((socket) => this.acceptClient(socket))
    // 等待 listen 之前就登记：同一块输入里的无效帧可能在此期间触发 shutdown，由它关闭 server、删除 socket
    this.server = server
    this.socketPath = socketPath
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    if (this.closed) return
    server.on('error', (err) => this.log(`socket 服务出错: ${err.message}`))
    if (!isWindows) fs.chmodSync(socketPath, 0o600)

    const metadata: HostMetadata = {
      pid: process.pid,
      socketPath,
      hostVersion: this.options.hostVersion,
      protocolVersion: PROTOCOL_VERSION,
      startedAt: Date.now(),
      origin: this.options.origin,
      extension: this.extension ?? {}
    }
    const metadataPath = path.join(runDir, `${this.id}.json`)
    const tmpPath = `${metadataPath}.tmp`
    fs.writeFileSync(tmpPath, JSON.stringify(metadata, null, 2), { mode: 0o600 })
    fs.renameSync(tmpPath, metadataPath)
    this.metadataPath = metadataPath
  }

  private removePublishedFiles(): void {
    if (this.metadataPath) fs.rmSync(this.metadataPath, { force: true })
    if (this.socketPath && process.platform !== 'win32') fs.rmSync(this.socketPath, { force: true })
  }

  private acceptClient(socket: net.Socket): void {
    if (this.closed) {
      socket.destroy()
      return
    }
    const client: HostClient = {
      clientId: String(++this.clientSequence),
      socket,
      connectedAt: Date.now(),
      helloDone: false
    }
    this.clients.set(client.clientId, client)
    const decoder = new FrameDecoder(INBOUND_FRAME_LIMIT, (message) => this.handleClientMessage(client, message))
    socket.on('data', (chunk) => {
      try {
        decoder.push(chunk)
      } catch (err) {
        this.log(`客户端 ${client.clientId} 发来无效帧，断开: ${err instanceof Error ? err.message : String(err)}`)
        socket.destroy()
      }
    })
    socket.on('error', () => {})
    socket.on('close', () => this.removeClient(client))
  }

  private handleClientMessage(client: HostClient, message: unknown): void {
    if (this.closed || !isRecord(message)) return
    const id = message.id
    if (message.type === 'hello') {
      this.handleClientHello(client, message)
      return
    }
    if (message.type === 'host/restart') {
      if (!isJsonRpcId(id)) return
      if (client.helloDone) this.handleRestart(client, id)
      else this.rejectInvalid(client, id, '请先发送 hello')
      return
    }
    if (
      message.type === undefined &&
      message.jsonrpc === '2.0' &&
      typeof message.method === 'string' &&
      isJsonRpcId(id)
    ) {
      if (!client.helloDone || isReverseCallMethod(message.method)) {
        this.rejectInvalid(client, id, client.helloDone ? `客户端不能调用 ${message.method}` : '请先发送 hello')
        return
      }
      this.forwardToExtension(client, message, id)
      return
    }
    if (isJsonRpcId(id)) this.rejectInvalid(client, id, '不支持的消息')
  }

  private handleClientHello(client: HostClient, message: Record<string, any>): void {
    if (!isProtocolCompatible(message.protocolVersion)) {
      client.socket.end(
        encodeFrame({
          type: 'hello_error',
          reason: 'protocol_mismatch',
          protocolVersion: PROTOCOL_VERSION,
          hostVersion: this.options.hostVersion
        })
      )
      return
    }
    client.name = typeof message.name === 'string' && message.name ? message.name.slice(0, 100) : 'unknown'
    client.pid = typeof message.pid === 'number' ? message.pid : undefined
    client.session =
      typeof message.session === 'string' && SESSION_PATTERN.test(message.session) ? message.session : undefined
    client.helloDone = true
    this.writeToClient(client, {
      type: 'hello_ok',
      protocolVersion: PROTOCOL_VERSION,
      hostVersion: this.options.hostVersion,
      capabilities: { ...HOST_CAPABILITIES, session: this.extensionSupportsSession },
      extension: this.extension
    })
    this.broadcastClients()
  }

  private forwardToExtension(client: HostClient, message: Record<string, any>, id: JsonRpcId): void {
    // 序号由 host 分配：1 与 "1" 这类原 id 不会互相覆盖，原 id 保存在待回表中按原类型还原
    const routeId = `${this.routePrefix}:${client.clientId}:${++this.routeSequence}`
    // client 由 host 写入，覆盖客户端自带的同名字段
    const caller = {
      id: client.clientId,
      name: client.name ?? 'unknown',
      ...(client.session ? { session: client.session } : {})
    }
    if (!this.writeToExtension({ ...message, id: routeId, client: caller })) {
      this.writeToClient(client, {
        jsonrpc: '2.0',
        id,
        error: { code: BRIDGE_ERROR_CODE.REQUEST_TOO_LARGE, message: '请求过大，超过发往浏览器的单条消息上限' }
      })
      return
    }
    const timer = setTimeout(() => this.expireRoute(routeId), this.options.routeTimeoutMs ?? ROUTE_TIMEOUT_MS)
    timer.unref?.()
    this.pending.set(routeId, { client, originalId: id, timer })
  }

  private handleRestart(client: HostClient, id: JsonRpcId): void {
    const busy = (this.terminals?.hasSessions() ?? false) || this.runningBash.size > 0 || this.pending.size > 0
    if (busy) {
      this.writeToClient(client, {
        jsonrpc: '2.0',
        id,
        error: {
          code: BRIDGE_ERROR_CODE.HOST_BUSY,
          message: '本机组件正在运行终端、命令或页面请求，新版本将在下次连接时生效'
        }
      })
      return
    }
    this.log('收到 host/restart，退出')
    client.socket.write(encodeFrame({ jsonrpc: '2.0', id, result: { ok: true } }), () => this.shutdown(0))
  }

  private rejectInvalid(client: HostClient, id: JsonRpcId, message: string): void {
    this.writeToClient(client, { jsonrpc: '2.0', id, error: { code: BRIDGE_ERROR_CODE.INVALID_REQUEST, message } })
  }

  private writeToClient(client: HostClient, message: unknown): void {
    if (client.socket.destroyed) return
    client.socket.write(encodeFrame(message))
  }

  private removeClient(client: HostClient): void {
    if (!this.clients.delete(client.clientId)) return
    for (const [routeId, route] of this.pending) {
      if (route.client !== client) continue
      clearTimeout(route.timer)
      this.pending.delete(routeId)
    }
    if (client.helloDone) this.broadcastClients()
  }

  private broadcastClients(): void {
    if (this.closed || !this.extension) return
    const clients = [...this.clients.values()]
      .filter((client) => client.helloDone)
      .map((client) => ({
        clientId: client.clientId,
        name: client.name ?? 'unknown',
        ...(client.pid !== undefined ? { pid: client.pid } : {}),
        connectedAt: client.connectedAt
      }))
    this.writeToExtension({ type: 'clients', clients })
  }
}

/** 删除 PID 已不存在的 host 留下的元数据与 socket */
export function removeStaleHosts(runDir: string): void {
  let entries: string[]
  try {
    entries = fs.readdirSync(runDir)
  } catch {
    return
  }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue
    const file = path.join(runDir, name)
    let metadata: Partial<HostMetadata>
    try {
      metadata = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    if (typeof metadata.pid !== 'number' || isProcessAlive(metadata.pid)) continue
    fs.rmSync(file, { force: true })
    const socketPath = metadata.socketPath
    if (typeof socketPath === 'string' && path.dirname(socketPath) === runDir) {
      fs.rmSync(socketPath, { force: true })
    }
  }
}

/** `webmcp-cli --mode wxt native-host`：由浏览器按清单启动 */
export function runNativeHost(args: string[]): void {
  const log = (message: string) => process.stderr.write(`[webmcp-cli native-host] ${message}\n`)
  // stdout 只承载帧，任何模块的 console 输出都改写到 stderr
  console.log = console.info = console.debug = console.warn = (...items: unknown[]) => console.error(...items)
  applyEnvSnapshot(loadEnvSnapshot())

  const host = new NativeHost({
    input: process.stdin,
    output: process.stdout,
    runDir: defaultRunDir(),
    hostVersion: packageJson.version,
    origin: args.find((arg) => arg.startsWith('chrome-extension://')),
    onExit: (code) => process.exit(code),
    log
  })
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => host.shutdown(0))
  }
  host.start()
}
