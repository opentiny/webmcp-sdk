/**
 * pty-daemon：独立常驻的本机 PTY 托管守护进程。
 *
 * 与 native-host 解耦：Chrome 关闭/重载扩展或休眠 Service Worker 导致 native-host 退出时，
 * 持久会话（persist: true）在 pty-daemon 内继续存活并持续写入 RingBuffer；
 * 新的 native-host 连入后可通过 terminal/list 与 terminal/attach 无损恢复。
 */

import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { FrameDecoder, encodeFrame } from './frame.js'
import { applyEnvSnapshot, loadEnvSnapshot } from './host-env.js'
import { defaultRunDir } from './paths.js'
import { isProcessAlive } from './process-util.js'
import {
  BRIDGE_ERROR_CODE,
  BRIDGE_METHODS,
  INBOUND_FRAME_LIMIT
} from './protocol.js'
import {
  TerminalSessionLimitError,
  TerminalSessionManager,
  type TerminalNotificationFrame,
  type TerminalPtySpawn
} from './terminal-session.js'
import { BashInvalidParamsError } from './workspace-manager.js'

export const PTY_DAEMON_META_FILE = 'pty-daemon.json'
const DEFAULT_IDLE_EXIT_MS = 10 * 60_000

export interface PtyDaemonMeta {
  pid: number
  socketPath: string
  startedAt: number
}

export interface PtyDaemonServerOptions {
  runDir: string
  socketPath?: string
  spawnPty?: TerminalPtySpawn
  idleExitMs?: number
  onExit?: (code: number) => void
  log?: (message: string) => void
}

export function ptyDaemonDir(runDir: string): string {
  return path.join(runDir, 'pty')
}

export function ptyDaemonSocketPath(runDir: string): string {
  if (process.platform === 'win32') {
    const safe = runDir.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-48)
    return `\\\\.\\pipe\\robot-wxt-pty-${safe}`
  }
  return path.join(ptyDaemonDir(runDir), 'daemon.sock')
}

export function ptyDaemonMetaPath(runDir: string): string {
  return path.join(ptyDaemonDir(runDir), PTY_DAEMON_META_FILE)
}

export function readLivePtyDaemonMeta(runDir: string): PtyDaemonMeta | null {
  const file = ptyDaemonMetaPath(runDir)
  let raw: Partial<PtyDaemonMeta>
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  if (typeof raw.pid !== 'number' || typeof raw.socketPath !== 'string') return null
  if (!isProcessAlive(raw.pid)) {
    fs.rmSync(file, { force: true })
    if (process.platform !== 'win32' && path.dirname(raw.socketPath) === ptyDaemonDir(runDir)) {
      fs.rmSync(raw.socketPath, { force: true })
    }
    return null
  }
  return {
    pid: raw.pid,
    socketPath: raw.socketPath,
    startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : Date.now()
  }
}

function formatError(err: unknown): { code: number; message: string } {
  if (err instanceof TerminalSessionLimitError) {
    return { code: BRIDGE_ERROR_CODE.TERMINAL_SESSION_LIMIT, message: err.message }
  }
  if (err instanceof BashInvalidParamsError) {
    return { code: BRIDGE_ERROR_CODE.INVALID_PARAMS, message: err.message }
  }
  return {
    code: BRIDGE_ERROR_CODE.EXECUTION_FAILED,
    message: err instanceof Error ? err.message : String(err)
  }
}

export class PtyDaemonServer {
  private readonly runDir: string
  private readonly socketPath: string
  private readonly idleExitMs: number
  private readonly log: (message: string) => void
  private readonly sessions: TerminalSessionManager
  private server: net.Server | null = null
  private activeClient: net.Socket | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false

  constructor(private readonly options: PtyDaemonServerOptions) {
    this.runDir = options.runDir
    this.socketPath = options.socketPath ?? ptyDaemonSocketPath(options.runDir)
    this.idleExitMs = options.idleExitMs ?? DEFAULT_IDLE_EXIT_MS
    this.log = options.log ?? (() => {})
    this.sessions = new TerminalSessionManager({
      spawnPty: options.spawnPty,
      send: (frame: TerminalNotificationFrame) => this.sendToActiveClient(frame)
    })
  }

  getSocketPath(): string {
    return this.socketPath
  }

  async start(): Promise<void> {
    const isWindows = process.platform === 'win32'
    const daemonDir = ptyDaemonDir(this.runDir)
    fs.mkdirSync(daemonDir, { recursive: true, mode: 0o700 })
    if (!isWindows) {
      fs.chmodSync(daemonDir, 0o700)
      fs.rmSync(this.socketPath, { force: true })
    }

    const server = net.createServer((socket) => this.acceptClient(socket))
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    if (!isWindows) fs.chmodSync(this.socketPath, 0o600)

    const meta: PtyDaemonMeta = {
      pid: process.pid,
      socketPath: this.socketPath,
      startedAt: Date.now()
    }
    const metaFile = ptyDaemonMetaPath(this.runDir)
    const tmp = `${metaFile}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, metaFile)
    this.scheduleIdleCheck()
  }

  shutdown(code = 0): void {
    if (this.closed) return
    this.closed = true
    this.clearIdleTimer()
    this.sessions.disposeAll()
    this.activeClient?.destroy()
    this.activeClient = null
    this.server?.close()
    fs.rmSync(ptyDaemonMetaPath(this.runDir), { force: true })
    if (process.platform !== 'win32') fs.rmSync(this.socketPath, { force: true })
    this.options.onExit?.(code)
  }

  private acceptClient(socket: net.Socket): void {
    if (this.closed) {
      socket.destroy()
      return
    }
    this.clearIdleTimer()
    // 新 native-host 接管输出通道前，先把旧连接上的持久会话平滑 detach
    if (this.activeClient && this.activeClient !== socket) {
      this.sessions.detach()
      this.activeClient.destroy()
    }
    this.activeClient = socket

    const decoder = new FrameDecoder(INBOUND_FRAME_LIMIT, (msg) => this.handleMessage(socket, msg))
    socket.on('data', (chunk) => {
      try {
        decoder.push(chunk)
      } catch (err) {
        this.log(`客户端发来无效帧: ${err instanceof Error ? err.message : String(err)}`)
        socket.destroy()
      }
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      if (this.activeClient === socket) {
        this.activeClient = null
        // native-host 断开：持久会话保留在 daemon 中继续运行，非持久会话立即清理
        this.sessions.detachPersistentAndCloseTransient()
        this.scheduleIdleCheck()
      }
    })
  }

  private handleMessage(socket: net.Socket, raw: unknown): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const msg = raw as { id?: string | number; method?: string; params?: Record<string, any> }
    if (msg.id === undefined || typeof msg.method !== 'string') return

    try {
      const result = this.dispatchMethod(msg.method, msg.params ?? {})
      this.writeFrame(socket, { jsonrpc: '2.0', id: msg.id, result })
    } catch (err) {
      this.writeFrame(socket, { jsonrpc: '2.0', id: msg.id, error: formatError(err) })
    }
  }

  private dispatchMethod(method: string, params: Record<string, any>): unknown {
    switch (method) {
      case BRIDGE_METHODS.TERMINAL_OPEN:
        return this.sessions.open(params)
      case BRIDGE_METHODS.TERMINAL_INPUT:
        return this.sessions.input(params)
      case BRIDGE_METHODS.TERMINAL_RESIZE:
        return this.sessions.resize(params)
      case BRIDGE_METHODS.TERMINAL_CLOSE:
        return this.sessions.close(params)
      case BRIDGE_METHODS.TERMINAL_LIST:
        return this.sessions.list(params)
      case BRIDGE_METHODS.TERMINAL_ATTACH:
        return this.sessions.attach(params)
      case BRIDGE_METHODS.TERMINAL_DETACH:
        return this.sessions.detach(params)
      case BRIDGE_METHODS.TERMINAL_UPDATE_META:
        return this.sessions.updateMeta(params)
      case 'daemon/active_cwds':
        return { cwds: this.sessions.listActiveCwds() }
      case 'daemon/ping':
        return { ok: true, pid: process.pid }
      case 'daemon/pause_output':
        this.sessions.pauseOutput()
        return { ok: true }
      case 'daemon/resume_output':
        this.sessions.resumeOutput()
        return { ok: true }
      default:
        throw new Error(`不支持的方法: ${method}`)
    }
  }

  private sendToActiveClient(frame: TerminalNotificationFrame): void {
    if (!this.activeClient || this.activeClient.destroyed) return
    this.writeFrame(this.activeClient, frame)
  }

  private writeFrame(socket: net.Socket, payload: unknown): void {
    if (socket.destroyed) return
    try {
      socket.write(encodeFrame(payload))
    } catch {
      // socket 已关闭
    }
  }

  private scheduleIdleCheck(): void {
    this.clearIdleTimer()
    if (this.idleExitMs <= 0) return
    this.idleTimer = setTimeout(() => {
      if (!this.activeClient && !this.sessions.hasSessions()) {
        this.shutdown(0)
      } else {
        this.scheduleIdleCheck()
      }
    }, this.idleExitMs)
    this.idleTimer.unref?.()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }
}

/** `webmcp-cli --mode wxt pty-daemon` 入口 */
export async function runPtyDaemon(args: string[]): Promise<void> {
  applyEnvSnapshot(loadEnvSnapshot())
  const runDirIdx = args.indexOf('--run-dir')
  const runDir = runDirIdx !== -1 && args[runDirIdx + 1] ? args[runDirIdx + 1] : defaultRunDir()
  const existing = readLivePtyDaemonMeta(runDir)
  if (existing) {
    process.exit(0)
    return
  }
  const server = new PtyDaemonServer({
    runDir,
    onExit: (code) => process.exit(code)
  })
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => server.shutdown(0))
  }
  await server.start()
}
