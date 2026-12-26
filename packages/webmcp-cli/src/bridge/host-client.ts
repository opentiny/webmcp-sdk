/**
 * 客户端一侧：发现运行中的 host，校验 socket 权限，选择目标浏览器并建立连接。
 * CLI 命令与 MCP server 共用。
 */

import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import {
  BRIDGE_ERROR_CODE,
  BRIDGE_METHODS,
  INBOUND_FRAME_LIMIT,
  PROTOCOL_VERSION,
  SUB_AGENT_PROGRESS_EVENT,
  type ExtensionInfo,
  type HostCapabilities
} from './protocol.js'
import { FrameDecoder, encodeFrame } from './frame.js'
import { LEGACY_EXTENSION_TIP, isLegacyOnly } from './legacy-bridge.js'
import { defaultRunDir } from './paths.js'
import { isProcessAlive } from './process-util.js'
import type { HostMetadata } from './native-host.js'

const PROBE_TIMEOUT_MS = 1_000
const HELLO_TIMEOUT_MS = 3_000
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

export class BridgeError extends Error {
  constructor(
    readonly code: number,
    readonly detail: string
  ) {
    super(`[${code}] ${detail}`)
    this.name = 'BridgeError'
  }
}

export interface HostCandidate {
  metadata: HostMetadata
}

export interface HostHello {
  protocolVersion: string
  hostVersion: string
  capabilities: HostCapabilities
  extension: ExtensionInfo | null
}

const NOT_CONNECTED_TIP =
  '浏览器未连接：请确认浏览器已打开、扩展的 CLI 桥接插件已启用，并已在终端执行过扩展面板中的安装命令'

const LEGACY_NOT_CONNECTED_TIP = `浏览器未连接：本机用过旧版 CLI，尚未安装本机组件。请在扩展的 CLI 桥接面板复制安装命令并在终端执行；${LEGACY_EXTENSION_TIP}`

function isOwnedByCurrentUser(stat: fs.Stats): boolean {
  return typeof process.getuid !== 'function' || stat.uid === process.getuid()
}

/** 运行目录必须属于当前用户且权限不宽于 0700；不存在时返回 false */
function checkRunDir(runDir: string): boolean {
  if (process.platform === 'win32') return fs.existsSync(runDir)
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(runDir)
  } catch {
    return false
  }
  if (!stat.isDirectory() || !isOwnedByCurrentUser(stat) || (stat.mode & 0o077) !== 0) {
    throw new BridgeError(
      BRIDGE_ERROR_CODE.BROWSER_NOT_CONNECTED,
      `运行目录 ${runDir} 的属主或权限不安全（要求当前用户、0700），拒绝连接。请删除该目录后重新打开浏览器`
    )
  }
  return true
}

function isSocketTrusted(runDir: string, socketPath: string): boolean {
  if (process.platform === 'win32') return socketPath.startsWith('\\\\.\\pipe\\')
  if (path.dirname(socketPath) !== runDir) return false
  try {
    const stat = fs.lstatSync(socketPath)
    // 不宽于 0600：属主的执行位与组、其他用户的全部位都不能有
    return stat.isSocket() && isOwnedByCurrentUser(stat) && (stat.mode & 0o177) === 0
  } catch {
    return false
  }
}

type ProbeResult = 'ok' | 'denied' | 'unreachable'

function probeSocket(socketPath: string): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath)
    const done = (result: ProbeResult) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }
    const timer = setTimeout(() => done('unreachable'), PROBE_TIMEOUT_MS)
    socket.once('connect', () => done('ok'))
    socket.once('error', (err: NodeJS.ErrnoException) =>
      done(err.code === 'EPERM' || err.code === 'EACCES' ? 'denied' : 'unreachable')
    )
  })
}

/**
 * -32066 的处理提示。EPERM / EACCES 只说明连接被拒绝，常见原因是 Agent 沙箱拦截 Unix socket。
 * Claude Code 的 sandbox.network.allowUnixSockets 只在 macOS 生效，Linux / WSL2 上不能按路径放行
 */
export function accessDeniedTip(runDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return (
      `检测到浏览器的本机组件（元数据在 ${runDir}），但当前进程无权连接它的命名管道。` +
      '命令需要与浏览器使用同一个 Windows 用户；如果命令在 Agent 的沙箱中运行，请经用户批准在沙箱外重新执行'
    )
  }
  const claudeCode =
    platform === 'darwin'
      ? `Claude Code：在 sandbox.network.allowUnixSockets 中加入 ${runDir}`
      : 'Claude Code 在 Linux / WSL2 上不能按路径放行 Unix socket，请经用户批准在沙箱外重新执行该命令'
  return (
    `检测到浏览器的本机组件，但当前进程无权连接 ${runDir} 中的 socket，通常是 Agent 的沙箱拦截了 Unix socket。` +
    `${claudeCode}；Codex：workspace-write 模式下设置 sandbox_workspace_write.network_access = true`
  )
}

/**
 * 列出已发布元数据、PID 存活、socket 可信且可连通的 host；同一 instanceId 只保留最新启动的。
 * 没有可连通的 host、但有 socket 拒绝当前进程连接时报 -32066
 */
export async function discoverHosts(options: { runDir?: string } = {}): Promise<HostCandidate[]> {
  const runDir = options.runDir ?? defaultRunDir()
  if (!checkRunDir(runDir)) return []
  const found: HostCandidate[] = []
  let denied = false
  for (const name of fs.readdirSync(runDir)) {
    if (!name.endsWith('.json')) continue
    let metadata: HostMetadata
    try {
      metadata = JSON.parse(fs.readFileSync(path.join(runDir, name), 'utf8'))
    } catch {
      continue
    }
    if (typeof metadata?.socketPath !== 'string' || !isProcessAlive(metadata.pid)) continue
    if (!isSocketTrusted(runDir, metadata.socketPath)) continue
    const probe = await probeSocket(metadata.socketPath)
    if (probe === 'denied') denied = true
    if (probe !== 'ok') continue
    metadata.extension ??= {}
    found.push({ metadata })
  }
  if (found.length === 0 && denied) {
    throw new BridgeError(BRIDGE_ERROR_CODE.HOST_ACCESS_DENIED, accessDeniedTip(runDir))
  }
  const newest = new Map<string, HostCandidate>()
  const result: HostCandidate[] = []
  for (const candidate of found) {
    const instanceId = candidate.metadata.extension.instanceId
    if (!instanceId) {
      result.push(candidate)
      continue
    }
    const current = newest.get(instanceId)
    if (!current || current.metadata.startedAt < candidate.metadata.startedAt) newest.set(instanceId, candidate)
  }
  return [...result, ...newest.values()]
}

/** 浏览器品牌：去掉 GREASE 品牌与 Chromium 后取第一个，只剩 Chromium 时用 Chromium */
export function browserBrand(extension: ExtensionInfo): string {
  const brands = extension.browser?.brands ?? []
  const real = brands.filter((brand) => !/not.?a.?brand/i.test(brand))
  return real.find((brand) => brand !== 'Chromium') ?? real[0] ?? 'unknown'
}

export function describeCandidate(candidate: HostCandidate): string {
  const { extension, pid } = candidate.metadata
  return `${browserBrand(extension)}（instanceId: ${extension.instanceId ?? '未知'}，扩展 ${extension.extensionVersion ?? '未知'}，PID ${pid}）`
}

function matchesTarget(candidate: HostCandidate, target: string): boolean {
  const { extension } = candidate.metadata
  const instanceId = extension.instanceId ?? ''
  if (instanceId && (instanceId === target || (target.length >= 4 && instanceId.startsWith(target)))) return true
  return browserBrand(extension).toLowerCase().includes(target.toLowerCase())
}

function listCandidates(candidates: HostCandidate[]): string {
  return candidates.map((candidate) => `  - ${describeCandidate(candidate)}`).join('\n')
}

/** 按目标选择 host：指定了目标必须唯一匹配；未指定时只能有一个候选 */
export function selectHost(candidates: HostCandidate[], target?: string): HostCandidate {
  if (candidates.length === 0) {
    throw new BridgeError(
      BRIDGE_ERROR_CODE.BROWSER_NOT_CONNECTED,
      isLegacyOnly() ? LEGACY_NOT_CONNECTED_TIP : NOT_CONNECTED_TIP
    )
  }
  if (target) {
    const matches = candidates.filter((candidate) => matchesTarget(candidate, target))
    if (matches.length === 1) return matches[0]
    if (matches.length === 0) {
      throw new BridgeError(
        BRIDGE_ERROR_CODE.BROWSER_NOT_FOUND,
        `没有与「${target}」匹配的浏览器。当前已连接：\n${listCandidates(candidates)}`
      )
    }
    throw new BridgeError(
      BRIDGE_ERROR_CODE.BROWSER_AMBIGUOUS,
      `有多个浏览器与「${target}」匹配，请改用 instanceId 指定：\n${listCandidates(matches)}`
    )
  }
  if (candidates.length === 1) return candidates[0]
  throw new BridgeError(
    BRIDGE_ERROR_CODE.BROWSER_AMBIGUOUS,
    `检测到多个已连接的浏览器，请用 --browser <品牌或 instanceId> 或环境变量 WEBMCP_BROWSER 指定：\n${listCandidates(candidates)}`
  )
}

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  onProgress?: (params: Record<string, unknown>) => void
}

export interface CallOptions {
  timeoutMs?: number
  onProgress?: (params: Record<string, unknown>) => void
}

/** 与一个 host 的连接。断开后等待中的请求以 -32061 结束，不自动重试 */
export class HostConnection extends EventEmitter {
  private readonly pending = new Map<string, PendingCall>()
  private sequence = 0
  private isClosed = false

  private constructor(
    private readonly socket: net.Socket,
    readonly candidate: HostCandidate,
    readonly hello: HostHello
  ) {
    super()
  }

  get closed(): boolean {
    return this.isClosed
  }

  static open(candidate: HostCandidate, options: { name: string; session?: string }): Promise<HostConnection> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(candidate.metadata.socketPath)
      let connection: HostConnection | null = null
      const fail = (detail: string) => {
        clearTimeout(timer)
        socket.destroy()
        reject(new BridgeError(BRIDGE_ERROR_CODE.BROWSER_NOT_CONNECTED, detail))
      }
      const timer = setTimeout(() => fail('与本机组件握手超时'), HELLO_TIMEOUT_MS)
      const decoder = new FrameDecoder(INBOUND_FRAME_LIMIT, (message: any) => {
        if (connection) {
          connection.handleMessage(message)
          return
        }
        if (message?.type === 'hello_ok') {
          clearTimeout(timer)
          connection = new HostConnection(socket, candidate, {
            protocolVersion: message.protocolVersion,
            hostVersion: message.hostVersion,
            capabilities: message.capabilities,
            extension: message.extension ?? null
          })
          resolve(connection)
        } else if (message?.type === 'hello_error') {
          fail(
            `本机组件协议版本不兼容（host=${message.protocolVersion}，CLI=${PROTOCOL_VERSION}），请重新执行扩展面板中的安装命令`
          )
        }
      })
      socket.on('data', (chunk) => {
        try {
          decoder.push(chunk)
        } catch {
          socket.destroy()
        }
      })
      socket.on('error', (err) => {
        if (!connection) fail(`连接本机组件失败: ${err.message}`)
      })
      socket.on('close', () => {
        if (connection) connection.handleClose()
        else fail('本机组件已断开')
      })
      socket.on('connect', () => {
        socket.write(
          encodeFrame({
            type: 'hello',
            protocolVersion: PROTOCOL_VERSION,
            name: options.name,
            pid: process.pid,
            ...(options.session ? { session: options.session } : {})
          })
        )
      })
    })
  }

  call(method: string, params: Record<string, unknown> = {}, options: CallOptions = {}): Promise<unknown> {
    // Preserve the page dispatch deadline across the native host and its queue.
    if (method === BRIDGE_METHODS.TOOL_CALL && params.toolName === 'page-agent-tool') {
      const args = (params.toolArgs ?? {}) as Record<string, unknown>
      const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS)
      params = {
        ...params,
        toolArgs: {
          ...args,
          dispatchDeadlineMs:
            typeof args.dispatchDeadlineMs === 'number' ? Math.min(args.dispatchDeadlineMs, deadline) : deadline
        }
      }
    }
    return this.send({ jsonrpc: '2.0', method, params }, options)
  }

  /** 发送带 type 的控制消息（如 host/restart），以 JSON-RPC 响应答复 */
  control(type: string, options: CallOptions = {}): Promise<unknown> {
    return this.send({ type }, options)
  }

  close(): void {
    this.socket.destroy()
  }

  private send(message: Record<string, unknown>, options: CallOptions): Promise<unknown> {
    if (this.isClosed) {
      return Promise.reject(new BridgeError(BRIDGE_ERROR_CODE.CONNECTION_LOST, '与本机组件的连接已断开'))
    }
    const id = ++this.sequence
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(String(id))
        reject(new BridgeError(BRIDGE_ERROR_CODE.REQUEST_TIMEOUT, `请求超时（${timeoutMs / 1000}s）`))
      }, timeoutMs)
      this.pending.set(String(id), { resolve, reject, timer, onProgress: options.onProgress })
      this.socket.write(encodeFrame({ ...message, id }))
    })
  }

  private handleMessage(message: any): void {
    if (message?.method === SUB_AGENT_PROGRESS_EVENT) {
      this.pending.get(String(message.params?.requestId))?.onProgress?.(message.params ?? {})
      return
    }
    if (message?.id === undefined) return
    const pending = this.pending.get(String(message.id))
    if (!pending) return
    this.pending.delete(String(message.id))
    clearTimeout(pending.timer)
    if (message.error) {
      pending.reject(new BridgeError(Number(message.error.code), String(message.error.message ?? '')))
    } else {
      pending.resolve(message.result)
    }
  }

  private handleClose(): void {
    if (this.isClosed) return
    this.isClosed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new BridgeError(BRIDGE_ERROR_CODE.CONNECTION_LOST, '与浏览器的连接中断，操作是否已执行未知'))
    }
    this.pending.clear()
    this.emit('close')
  }
}
