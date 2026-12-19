import { randomUUID } from 'node:crypto'
import { BashInvalidParamsError, resolveWorkspaceDir, type WorkspaceResolveParams } from './workspace-manager.js'
import { spawnHostPty, type HostPty } from './pty-backend.js'
import { TERMINAL_EVENTS } from './protocol.js'

const OUTPUT_CHUNK = 32 * 1024
const MAX_INPUT = 64 * 1024
const DEFAULT_COALESCE_MS = 16
export const DEFAULT_MAX_TERMINAL_SESSIONS = 12
export const TERMINAL_OUTPUT_HIGH_WATER = 1024 * 1024

export class TerminalSessionLimitError extends Error {
  readonly code = 'TERMINAL_SESSION_LIMIT' as const

  constructor(message: string) {
    super(message)
    this.name = 'TerminalSessionLimitError'
  }
}

export function applyTerminalBackpressure(
  bufferedAmount: number,
  flow: { pauseOutput(): void; resumeOutput(): void }
): void {
  if (bufferedAmount > TERMINAL_OUTPUT_HIGH_WATER) flow.pauseOutput()
  else if (bufferedAmount <= TERMINAL_OUTPUT_HIGH_WATER / 2) flow.resumeOutput()
}

export interface TerminalNotificationFrame {
  jsonrpc: '2.0'
  method: (typeof TERMINAL_EVENTS)[keyof typeof TERMINAL_EVENTS]
  params: Record<string, unknown>
}

export interface TerminalSpawnOptions {
  cwd: string
  cols: number
  rows: number
}

export type TerminalPtySpawn = (options: TerminalSpawnOptions) => HostPty

export interface TerminalSessionManagerOptions {
  send: (frame: TerminalNotificationFrame) => void
  spawnPty?: TerminalPtySpawn
  coalesceMs?: number
  maxSessions?: number
}

export interface TerminalOpenParams extends WorkspaceResolveParams {
  cols?: number
  rows?: number
}

interface ManagedTerminalSession {
  id: string
  pty: HostPty
  cwd: string
  buffer: string
  timer: ReturnType<typeof setTimeout> | null
}

function clampDimension(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(2, Math.min(500, Math.floor(parsed)))
}

export class TerminalSessionManager {
  private readonly sessions = new Map<string, ManagedTerminalSession>()
  /** kill() 抛错后仍占并发名额，供 close 重试与上限核算 */
  private readonly retainedSessions = new Map<string, ManagedTerminalSession>()
  private readonly send: (frame: TerminalNotificationFrame) => void
  private readonly spawnPty: TerminalPtySpawn
  private readonly coalesceMs: number
  private readonly maxSessions: number
  private outputPaused = false

  constructor(options: TerminalSessionManagerOptions) {
    this.send = options.send
    this.spawnPty = options.spawnPty ?? ((opts) => spawnHostPty(opts))
    this.coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_TERMINAL_SESSIONS
  }

  isOutputPaused(): boolean {
    return this.outputPaused
  }

  /** 是否还有会话（含 kill 失败后保留的），host 据此拒绝重启 */
  hasSessions(): boolean {
    return this.trackedSessionCount() > 0
  }

  open(params: TerminalOpenParams = {}): { sessionId: string; cwd: string } {
    if (this.trackedSessionCount() >= this.maxSessions) {
      throw new TerminalSessionLimitError(
        `终端会话数量已达上限（最多 ${this.maxSessions} 个），请先关闭不再使用的终端会话`
      )
    }
    const cwd = resolveWorkspaceDir(params)
    const cols = clampDimension(params.cols, 80)
    const rows = clampDimension(params.rows, 24)

    const id = randomUUID()
    const pty = this.spawnPty({ cwd, cols, rows })
    if (this.outputPaused) {
      try {
        pty.pause()
      } catch {
        // 进程已退出
      }
    }
    const entry: ManagedTerminalSession = { id, pty, cwd, buffer: '', timer: null }
    this.sessions.set(id, entry)

    pty.onData((data) => this.pushOutput(id, data))
    pty.onExit((info) => {
      const active = this.sessions.get(id)
      if (active) {
        this.flush(id)
        this.clearTimer(active)
        this.sessions.delete(id)
        this.send({
          jsonrpc: '2.0',
          method: TERMINAL_EVENTS.EXIT,
          params: {
            sessionId: id,
            exitCode: info.exitCode,
            signal: info.signal
          }
        })
        return
      }
      // 主动 close 失败后保留的会话：进程稍后自行退出时只释放名额，不再发 exit
      if (this.retainedSessions.delete(id)) {
        this.clearTimer(entry)
        entry.buffer = ''
      }
    })
    return { sessionId: id, cwd }
  }

  input(params: { sessionId?: string; data?: unknown }): { ok: true } {
    const session = this.requireSession(params.sessionId)
    if (typeof params.data !== 'string') {
      throw new BashInvalidParamsError('data 必须是字符串')
    }
    if (params.data.length > MAX_INPUT) {
      throw new BashInvalidParamsError('单次输入过长')
    }
    session.pty.write(params.data)
    return { ok: true }
  }

  resize(params: { sessionId?: string; cols?: number; rows?: number }): { ok: true } {
    const session = this.requireSession(params.sessionId)
    session.pty.resize(clampDimension(params.cols, 80), clampDimension(params.rows, 24))
    return { ok: true }
  }

  close(params: { sessionId?: string } = {}): { ok: true } {
    if (params.sessionId === undefined) {
      this.disposeAll()
      return { ok: true }
    }
    const active = this.sessions.get(params.sessionId)
    if (active) {
      this.terminateSession(active)
      return { ok: true }
    }
    const retained = this.retainedSessions.get(params.sessionId)
    if (retained) {
      this.retryRetainedSession(retained)
      return { ok: true }
    }
    return { ok: true }
  }

  disposeAll(): void {
    const activeList = [...this.sessions.values(), ...this.retainedSessions.values()]
    this.sessions.clear()
    this.retainedSessions.clear()
    this.outputPaused = false
    for (const entry of activeList) {
      this.clearTimer(entry)
      entry.buffer = ''
      if (!this.killSession(entry)) {
        this.retainedSessions.set(entry.id, entry)
      }
    }
  }

  pauseOutput(): void {
    this.outputPaused = true
    for (const session of this.sessions.values()) {
      try {
        session.pty.pause()
      } catch {
        // 进程已退出
      }
    }
  }

  resumeOutput(): void {
    this.outputPaused = false
    for (const session of this.sessions.values()) {
      try {
        session.pty.resume()
      } catch {
        // 进程已退出
      }
    }
  }

  private trackedSessionCount(): number {
    return this.sessions.size + this.retainedSessions.size
  }

  private requireSession(sessionId?: string): ManagedTerminalSession {
    if (!sessionId) {
      throw new Error('终端会话不存在')
    }
    const session = this.sessions.get(sessionId)
    if (!session) {
      throw new Error('终端会话不存在')
    }
    return session
  }

  private terminateSession(entry: ManagedTerminalSession): void {
    this.sessions.delete(entry.id)
    this.clearTimer(entry)
    entry.buffer = ''
    if (!this.killSession(entry)) {
      this.retainedSessions.set(entry.id, entry)
    }
  }

  private retryRetainedSession(entry: ManagedTerminalSession): void {
    this.clearTimer(entry)
    entry.buffer = ''
    if (this.killSession(entry)) {
      this.retainedSessions.delete(entry.id)
    }
  }

  private killSession(entry: ManagedTerminalSession): boolean {
    try {
      return entry.pty.kill() !== false
    } catch {
      // kill 为尽力而为；失败时由调用方保留名额供重试
      return false
    }
  }

  private clearTimer(entry: ManagedTerminalSession): void {
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
  }

  private pushOutput(sessionId: string, chunk: string): void {
    const entry = this.sessions.get(sessionId)
    if (!entry || !chunk) return
    entry.buffer += chunk
    this.flushFullChunks(entry)
    if (!entry.buffer) return
    if (this.coalesceMs <= 0) {
      this.flush(sessionId)
      return
    }
    if (!entry.timer) {
      entry.timer = setTimeout(() => this.flush(sessionId), this.coalesceMs)
    }
  }

  private flushFullChunks(entry: ManagedTerminalSession): void {
    while (entry.buffer.length >= OUTPUT_CHUNK) {
      const data = entry.buffer.slice(0, OUTPUT_CHUNK)
      entry.buffer = entry.buffer.slice(OUTPUT_CHUNK)
      this.emitOutput(entry.id, data)
    }
  }

  private flush(sessionId: string): void {
    const entry = this.sessions.get(sessionId)
    if (!entry) return
    this.clearTimer(entry)
    if (!entry.buffer) return
    const data = entry.buffer
    entry.buffer = ''
    this.emitOutput(sessionId, data)
  }

  private emitOutput(sessionId: string, data: string): void {
    this.send({
      jsonrpc: '2.0',
      method: TERMINAL_EVENTS.OUTPUT,
      params: { sessionId, data }
    })
  }
}
