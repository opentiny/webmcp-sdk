import { randomUUID } from 'node:crypto'
import { BashInvalidParamsError, resolveWorkspaceDir, type WorkspaceResolveParams } from './workspace-manager.js'
import { spawnHostPty, type HostPty } from './pty-backend.js'
import { TERMINAL_EVENTS, type RemoteTerminalSession } from './protocol.js'

const OUTPUT_CHUNK = 32 * 1024
const MAX_INPUT = 64 * 1024
const DEFAULT_COALESCE_MS = 16
export const DEFAULT_MAX_TERMINAL_SESSIONS = 24
export const TERMINAL_OUTPUT_HIGH_WATER = 1024 * 1024
/** 单会话 RingBuffer 回放上限（字符数），低于浏览器单帧 1 MiB 上限 */
export const DEFAULT_REPLAY_BUFFER_CHARS = 256 * 1024
const DEFAULT_ACTIVITY_THROTTLE_MS = 1_000
const MAX_EXITED_PERSISTENT_HISTORY = 24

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
  command?: string
  args?: string[]
  env?: Record<string, string>
}

export type TerminalPtySpawn = (options: TerminalSpawnOptions) => HostPty

export interface TerminalSessionManagerOptions {
  send: (frame: TerminalNotificationFrame) => void
  spawnPty?: TerminalPtySpawn
  coalesceMs?: number
  maxSessions?: number
  replayLimitChars?: number
  activityThrottleMs?: number
}

export interface TerminalOpenParams extends WorkspaceResolveParams {
  cols?: number
  rows?: number
  persist?: boolean
  title?: string
  agentType?: string
  repoRoot?: string
  worktreePath?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
}

export interface TerminalAttachParams {
  sessionId?: string
  cols?: number
  rows?: number
}

export interface TerminalUpdateMetaParams {
  sessionId?: string
  title?: string
  agentType?: string
  worktreePath?: string
}

interface ManagedTerminalSession {
  id: string
  pty: HostPty
  cwd: string
  cols: number
  rows: number
  persist: boolean
  attached: boolean
  title?: string
  agentType?: string
  repoRoot?: string
  worktreePath?: string
  foregroundProcess?: string
  createdAt: number
  lastOutputAt: number
  buffer: string
  replay: string
  timer: ReturnType<typeof setTimeout> | null
  activityTimer: ReturnType<typeof setTimeout> | null
  lastActivitySentAt: number
  pendingBell: boolean
}

interface ExitedPersistentSession {
  snapshot: RemoteTerminalSession
  replay: string
}

function clampDimension(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(2, Math.min(500, Math.floor(parsed)))
}

function appendReplayBuffer(current: string, chunk: string, limit: number): string {
  if (!chunk || limit <= 0) return current
  const next = current + chunk
  if (next.length <= limit) return next
  let cut = next.length - limit
  // 跳过被截断的低代理码元，避免残留非法 UTF-16 字符
  const code = next.charCodeAt(cut)
  if (code >= 0xdc00 && code <= 0xdfff) cut += 1
  return next.slice(cut)
}

function sanitizeOptionalString(value: unknown, maxLen = 256): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLen) : undefined
}

function sanitizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.map((item) => String(item))
}

function sanitizeEnvRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const env: Record<string, string> = {}
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (typeof val === 'string') env[key] = val
  }
  return Object.keys(env).length > 0 ? env : undefined
}

function toRemoteSessionSnapshot(
  entry: ManagedTerminalSession,
  status: 'running' | 'exited' = 'running',
  exitCode: number | null = null,
  signal: string | null = null
): RemoteTerminalSession {
  return {
    sessionId: entry.id,
    cwd: entry.cwd,
    ...(entry.repoRoot ? { repoRoot: entry.repoRoot } : {}),
    ...(entry.worktreePath ? { worktreePath: entry.worktreePath } : {}),
    ...(entry.title ? { title: entry.title } : {}),
    ...(entry.agentType ? { agentType: entry.agentType } : {}),
    persist: entry.persist,
    status,
    ...(status === 'exited' ? { exitCode, signal } : {}),
    createdAt: entry.createdAt,
    lastOutputAt: entry.lastOutputAt,
    ...(entry.foregroundProcess ? { foregroundProcess: entry.foregroundProcess } : {}),
    cols: entry.cols,
    rows: entry.rows
  }
}

export class TerminalSessionManager {
  private readonly sessions = new Map<string, ManagedTerminalSession>()
  /** kill() 抛错后仍占并发名额，供 close 重试与上限核算 */
  private readonly retainedSessions = new Map<string, ManagedTerminalSession>()
  /** 已退出的持久会话元数据与回放缓存，供重开页面查看并在显式 close 时清理 */
  private readonly exitedPersistent = new Map<string, ExitedPersistentSession>()
  private readonly send: (frame: TerminalNotificationFrame) => void
  private readonly spawnPty: TerminalPtySpawn
  private readonly coalesceMs: number
  private readonly maxSessions: number
  private readonly replayLimitChars: number
  private readonly activityThrottleMs: number
  private outputPaused = false

  constructor(options: TerminalSessionManagerOptions) {
    this.send = options.send
    this.spawnPty = options.spawnPty ?? ((opts) => spawnHostPty(opts))
    this.coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_TERMINAL_SESSIONS
    this.replayLimitChars = options.replayLimitChars ?? DEFAULT_REPLAY_BUFFER_CHARS
    this.activityThrottleMs = options.activityThrottleMs ?? DEFAULT_ACTIVITY_THROTTLE_MS
  }

  isOutputPaused(): boolean {
    return this.outputPaused
  }

  /** 是否还有运行中会话（含 kill 失败后保留的），host 据此拒绝重启 */
  hasSessions(): boolean {
    return this.trackedSessionCount() > 0
  }

  /** 返回所有运行中会话的当前工作目录（供 Git Worktree 安全删除校验） */
  listActiveCwds(): string[] {
    const cwds: string[] = []
    for (const session of this.sessions.values()) {
      if (session.worktreePath) cwds.push(session.worktreePath)
      if (session.cwd) cwds.push(session.cwd)
    }
    return cwds
  }

  open(params: TerminalOpenParams = {}): {
    sessionId: string
    cwd: string
    title?: string
    agentType?: string
    persist?: boolean
  } {
    if (this.trackedSessionCount() >= this.maxSessions) {
      throw new TerminalSessionLimitError(
        `终端会话数量已达上限（最多 ${this.maxSessions} 个），请先关闭不再使用的终端会话`
      )
    }
    const cwd = resolveWorkspaceDir(params)
    const cols = clampDimension(params.cols, 80)
    const rows = clampDimension(params.rows, 24)
    const persist = Boolean(params.persist)
    const title = sanitizeOptionalString(params.title, 120)
    const agentType = sanitizeOptionalString(params.agentType, 64)
    const repoRoot = sanitizeOptionalString(params.repoRoot, 1024)
    const worktreePath = sanitizeOptionalString(params.worktreePath, 1024)
    const command = sanitizeOptionalString(params.command, 2048)
    const args = sanitizeStringArray(params.args)
    const env = sanitizeEnvRecord(params.env)

    const id = randomUUID()
    const spawnOpts: TerminalSpawnOptions = {
      cwd,
      cols,
      rows,
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      ...(env ? { env } : {})
    }
    const pty = this.spawnPty(spawnOpts)
    if (this.outputPaused) {
      try {
        pty.pause()
      } catch {
        // 进程已退出
      }
    }
    const now = Date.now()
    const entry: ManagedTerminalSession = {
      id,
      pty,
      cwd,
      cols,
      rows,
      persist,
      attached: true,
      title,
      agentType,
      repoRoot,
      worktreePath,
      foregroundProcess: command ? command.split(/\s+/)[0] : undefined,
      createdAt: now,
      lastOutputAt: now,
      buffer: '',
      replay: '',
      timer: null,
      activityTimer: null,
      lastActivitySentAt: 0,
      pendingBell: false
    }
    this.sessions.set(id, entry)

    pty.onData((data) => this.pushOutput(id, data))
    pty.onExit((info) => {
      const active = this.sessions.get(id)
      if (active) {
        this.flush(id)
        this.clearTimers(active)
        this.sessions.delete(id)
        if (active.persist) {
          this.rememberExitedPersistent(active, info.exitCode, info.signal)
        }
        if (active.attached) {
          this.send({
            jsonrpc: '2.0',
            method: TERMINAL_EVENTS.EXIT,
            params: {
              sessionId: id,
              exitCode: info.exitCode,
              signal: info.signal
            }
          })
        }
        return
      }
      // 主动 close 失败后保留的会话：进程稍后自行退出时只释放名额，不再发 exit
      if (this.retainedSessions.delete(id)) {
        this.clearTimers(entry)
        entry.buffer = ''
      }
    })
    return {
      sessionId: id,
      cwd,
      ...(title ? { title } : {}),
      ...(agentType ? { agentType } : {}),
      ...(persist ? { persist: true } : {})
    }
  }

  list(params: { includeExited?: boolean } = {}): { sessions: RemoteTerminalSession[] } {
    const list: RemoteTerminalSession[] = []
    for (const entry of this.sessions.values()) {
      list.push(toRemoteSessionSnapshot(entry, 'running'))
    }
    if (params.includeExited !== false) {
      for (const exited of this.exitedPersistent.values()) {
        list.push({ ...exited.snapshot })
      }
    }
    return { sessions: list }
  }

  attach(params: TerminalAttachParams): { session: RemoteTerminalSession; replay: string } {
    const sessionId = params.sessionId
    if (!sessionId) throw new Error('终端会话不存在')
    const active = this.sessions.get(sessionId)
    if (active) {
      active.attached = true
      if (params.cols !== undefined || params.rows !== undefined) {
        active.cols = clampDimension(params.cols, active.cols)
        active.rows = clampDimension(params.rows, active.rows)
        active.pty.resize(active.cols, active.rows)
      }
      return { session: toRemoteSessionSnapshot(active, 'running'), replay: active.replay }
    }
    const exited = this.exitedPersistent.get(sessionId)
    if (exited) {
      return { session: { ...exited.snapshot }, replay: exited.replay }
    }
    throw new Error('终端会话不存在')
  }

  detach(params: { sessionId?: string } = {}): { ok: true } {
    if (!params.sessionId) {
      for (const session of this.sessions.values()) {
        session.attached = false
        this.clearOutputTimer(session)
        session.buffer = ''
      }
      return { ok: true }
    }
    const session = this.sessions.get(params.sessionId)
    if (session) {
      session.attached = false
      this.clearOutputTimer(session)
      session.buffer = ''
    }
    return { ok: true }
  }

  /** 客户端断开时的双模式清理：持久会话仅 detach 保留 PTY，非持久会话立即终止 */
  detachPersistentAndCloseTransient(): void {
    const toClose: ManagedTerminalSession[] = []
    for (const session of this.sessions.values()) {
      if (session.persist) {
        session.attached = false
        this.clearOutputTimer(session)
        session.buffer = ''
      } else {
        toClose.push(session)
      }
    }
    for (const session of toClose) {
      this.terminateSession(session)
    }
  }

  updateMeta(params: TerminalUpdateMetaParams): { session: RemoteTerminalSession } {
    const sessionId = params.sessionId
    if (!sessionId) throw new Error('终端会话不存在')
    const active = this.sessions.get(sessionId)
    if (active) {
      const title = sanitizeOptionalString(params.title, 120)
      const agentType = sanitizeOptionalString(params.agentType, 64)
      const worktreePath = sanitizeOptionalString(params.worktreePath, 1024)
      if (title !== undefined) active.title = title
      if (agentType !== undefined) active.agentType = agentType
      if (worktreePath !== undefined) active.worktreePath = worktreePath
      return { session: toRemoteSessionSnapshot(active, 'running') }
    }
    const exited = this.exitedPersistent.get(sessionId)
    if (exited) {
      const title = sanitizeOptionalString(params.title, 120)
      const agentType = sanitizeOptionalString(params.agentType, 64)
      const worktreePath = sanitizeOptionalString(params.worktreePath, 1024)
      if (title !== undefined) exited.snapshot.title = title
      if (agentType !== undefined) exited.snapshot.agentType = agentType
      if (worktreePath !== undefined) exited.snapshot.worktreePath = worktreePath
      return { session: { ...exited.snapshot } }
    }
    throw new Error('终端会话不存在')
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
    session.cols = clampDimension(params.cols, 80)
    session.rows = clampDimension(params.rows, 24)
    session.pty.resize(session.cols, session.rows)
    return { ok: true }
  }

  close(params: { sessionId?: string } = {}): { ok: true } {
    if (params.sessionId === undefined) {
      this.disposeAll()
      return { ok: true }
    }
    this.exitedPersistent.delete(params.sessionId)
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
    this.exitedPersistent.clear()
    this.outputPaused = false
    for (const entry of activeList) {
      this.clearTimers(entry)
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

  private rememberExitedPersistent(entry: ManagedTerminalSession, exitCode: number | null, signal: string | null): void {
    this.exitedPersistent.set(entry.id, {
      snapshot: toRemoteSessionSnapshot(entry, 'exited', exitCode, signal),
      replay: entry.replay
    })
    while (this.exitedPersistent.size > MAX_EXITED_PERSISTENT_HISTORY) {
      const oldestKey = this.exitedPersistent.keys().next().value
      if (!oldestKey) break
      this.exitedPersistent.delete(oldestKey)
    }
  }

  private terminateSession(entry: ManagedTerminalSession): void {
    this.sessions.delete(entry.id)
    this.clearTimers(entry)
    entry.buffer = ''
    if (!this.killSession(entry)) {
      this.retainedSessions.set(entry.id, entry)
    }
  }

  private retryRetainedSession(entry: ManagedTerminalSession): void {
    this.clearTimers(entry)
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

  private clearOutputTimer(entry: ManagedTerminalSession): void {
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
  }

  private clearTimers(entry: ManagedTerminalSession): void {
    this.clearOutputTimer(entry)
    if (entry.activityTimer) {
      clearTimeout(entry.activityTimer)
      entry.activityTimer = null
    }
  }

  private pushOutput(sessionId: string, chunk: string): void {
    const entry = this.sessions.get(sessionId)
    if (!entry || !chunk) return
    entry.lastOutputAt = Date.now()
    entry.replay = appendReplayBuffer(entry.replay, chunk, this.replayLimitChars)
    if (entry.persist) this.scheduleActivity(entry, chunk.includes('\x07'))
    if (!entry.attached) return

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

  private scheduleActivity(entry: ManagedTerminalSession, hasBell: boolean): void {
    if (hasBell) entry.pendingBell = true
    const now = Date.now()
    const elapsed = now - entry.lastActivitySentAt
    if (hasBell || elapsed >= this.activityThrottleMs) {
      this.emitActivity(entry)
      return
    }
    if (!entry.activityTimer) {
      entry.activityTimer = setTimeout(() => {
        entry.activityTimer = null
        if (this.sessions.has(entry.id)) this.emitActivity(entry)
      }, this.activityThrottleMs - elapsed)
      entry.activityTimer.unref?.()
    }
  }

  private emitActivity(entry: ManagedTerminalSession): void {
    if (entry.activityTimer) {
      clearTimeout(entry.activityTimer)
      entry.activityTimer = null
    }
    const bell = entry.pendingBell
    entry.pendingBell = false
    entry.lastActivitySentAt = Date.now()
    this.send({
      jsonrpc: '2.0',
      method: TERMINAL_EVENTS.ACTIVITY,
      params: {
        sessionId: entry.id,
        lastOutputAt: entry.lastOutputAt,
        ...(entry.foregroundProcess ? { foregroundProcess: entry.foregroundProcess } : {}),
        ...(bell ? { bell: true } : {})
      }
    })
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
    this.clearOutputTimer(entry)
    if (!entry.buffer) return
    const data = entry.buffer
    entry.buffer = ''
    if (entry.attached) this.emitOutput(entry.id, data)
  }

  private emitOutput(sessionId: string, data: string): void {
    this.send({
      jsonrpc: '2.0',
      method: TERMINAL_EVENTS.OUTPUT,
      params: { sessionId, data }
    })
  }
}
