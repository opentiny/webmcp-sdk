/**
 * PtyDaemonClient：native-host 与独立常驻 pty-daemon 之间的本地 IPC 客户端。
 *
 * 按需连接或懒拉起 detached pty-daemon 进程；native-host 关闭时只断开 socket，
 * 让持久 PTY 会话继续在 pty-daemon 内存活。
 */

import { spawn } from 'node:child_process'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { FrameDecoder, encodeFrame } from './frame.js'
import { ptyDaemonSocketPath, readLivePtyDaemonMeta } from './pty-daemon.js'
import { INBOUND_FRAME_LIMIT } from './protocol.js'
import type { TerminalNotificationFrame } from './terminal-session.js'

const CONNECT_RETRY_INTERVAL_MS = 80
const SPAWN_WAIT_TIMEOUT_MS = 5_000
const CALL_TIMEOUT_MS = 15_000

export interface PtyDaemonClientOptions {
  runDir: string
  socketPath?: string
  onNotification: (frame: TerminalNotificationFrame) => void
  /** 测试注入：禁止自动拉起子进程或自定义拉起器 */
  spawnDaemon?: () => void
}

interface PendingDaemonCall {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

function defaultSpawnDaemon(runDir: string): void {
  const entry = process.argv[1] || fileURLToPath(new URL('../bin.js', import.meta.url))
  const child = spawn(process.execPath, [entry, '--mode', 'wxt', 'pty-daemon', '--run-dir', runDir], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  })
  child.unref()
}

export class PtyDaemonClient {
  private socket: net.Socket | null = null
  private connecting: Promise<net.Socket> | null = null
  private reqSeq = 0
  private readonly pending = new Map<string, PendingDaemonCall>()
  private paused = false
  private closed = false

  constructor(private readonly options: PtyDaemonClientOptions) {}

  isOutputPaused(): boolean {
    return this.paused
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) throw new Error('PTY 守护进程客户端已关闭')
    const socket = await this.ensureConnected()
    const id = `pty-${++this.reqSeq}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`调用 pty-daemon ${method} 超时`))
      }, CALL_TIMEOUT_MS)
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer
      })
      socket.write(encodeFrame({ jsonrpc: '2.0', id, method, params }))
    })
  }

  pauseOutput(): void {
    if (this.paused || !this.socket || this.socket.destroyed) return
    this.paused = true
    void this.call('daemon/pause_output').catch(() => {})
  }

  resumeOutput(): void {
    if (!this.paused || !this.socket || this.socket.destroyed) return
    this.paused = false
    void this.call('daemon/resume_output').catch(() => {})
  }

  /** 仅断开本地连接，不终止守护进程中的持久 PTY 会话 */
  disconnect(): void {
    this.closed = true
    this.rejectAllPending('PTY 守护进程连接已关闭')
    if (this.socket) {
      this.socket.destroy()
      this.socket = null
    }
  }

  private async ensureConnected(): Promise<net.Socket> {
    if (this.socket && !this.socket.destroyed) return this.socket
    if (this.connecting) return this.connecting

    this.connecting = this.connectOrSpawn().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async connectOrSpawn(): Promise<net.Socket> {
    const targetSocket = this.resolveSocketPath()
    const direct = await this.tryConnect(targetSocket)
    if (direct) return direct

    const launcher = this.options.spawnDaemon ?? (() => defaultSpawnDaemon(this.options.runDir))
    launcher()

    const deadline = Date.now() + SPAWN_WAIT_TIMEOUT_MS
    while (Date.now() < deadline) {
      const sock = await this.tryConnect(this.resolveSocketPath())
      if (sock) return sock
      await new Promise((r) => setTimeout(r, CONNECT_RETRY_INTERVAL_MS))
    }
    throw new Error('无法连接或启动本机 PTY 持久守护进程')
  }

  private resolveSocketPath(): string {
    if (this.options.socketPath) return this.options.socketPath
    return readLivePtyDaemonMeta(this.options.runDir)?.socketPath ?? ptyDaemonSocketPath(this.options.runDir)
  }

  private tryConnect(socketPath: string): Promise<net.Socket | null> {
    return new Promise((resolve) => {
      const sock = net.createConnection(socketPath)
      const onError = () => {
        sock.destroy()
        resolve(null)
      }
      sock.once('error', onError)
      sock.once('connect', () => {
        sock.off('error', onError)
        this.bindSocket(sock)
        resolve(sock)
      })
    })
  }

  private bindSocket(sock: net.Socket): void {
    this.socket = sock
    const decoder = new FrameDecoder(INBOUND_FRAME_LIMIT, (msg) => this.handleFrame(msg))
    sock.on('data', (chunk) => {
      try {
        decoder.push(chunk)
      } catch {
        sock.destroy()
      }
    })
    sock.on('error', () => {})
    sock.on('close', () => {
      if (this.socket === sock) this.socket = null
      this.rejectAllPending('与 PTY 守护进程的连接已断开')
    })
  }

  private handleFrame(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const msg = raw as Record<string, any>
    if (typeof msg.method === 'string' && msg.id === undefined) {
      this.options.onNotification(msg as TerminalNotificationFrame)
      return
    }
    const id = msg.id !== undefined ? String(msg.id) : ''
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    clearTimeout(entry.timer)
    if (msg.error) {
      const err = new Error(msg.error.message || 'PTY 守护进程执行失败') as Error & { code?: number }
      if (typeof msg.error.code === 'number') err.code = msg.error.code
      entry.reject(err)
      return
    }
    entry.resolve(msg.result)
  }

  private rejectAllPending(message: string): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error(message))
    }
    this.pending.clear()
  }
}
