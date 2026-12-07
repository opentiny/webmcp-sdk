import { createRequire } from 'node:module'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BashInvalidParamsError } from '../src/bridge/workspace-manager.js'
import {
  TerminalSessionManager,
  TerminalSessionLimitError,
  applyTerminalBackpressure,
  TERMINAL_OUTPUT_HIGH_WATER
} from '../src/bridge/terminal-session.js'
import { spawnHostPty, type HostPty, type HostPtyExit } from '../src/bridge/pty-backend.js'
import { TERMINAL_EVENTS } from '../src/bridge/protocol.js'

class FakePty implements HostPty {
  writes: string[] = []
  sizes: Array<[number, number]> = []
  killed = false
  paused = false
  killError: Error | null = null
  private dataCb: ((data: string) => void) | null = null
  private exitCb: ((info: HostPtyExit) => void) | null = null

  write(data: string): void {
    this.writes.push(data)
  }

  resize(cols: number, rows: number): void {
    this.sizes.push([cols, rows])
  }

  kill(): boolean {
    if (this.killError) throw this.killError
    if (this.killed) return true
    this.killed = true
    this.exitCb?.({ exitCode: 0, signal: null })
    return true
  }

  pause(): void {
    this.paused = true
  }

  resume(): void {
    this.paused = false
  }

  onData(cb: (data: string) => void): void {
    this.dataCb = cb
  }

  onExit(cb: (info: HostPtyExit) => void): void {
    this.exitCb = cb
  }

  emit(data: string): void {
    this.dataCb?.(data)
  }

  exit(info: HostPtyExit): void {
    this.exitCb?.(info)
  }
}

describe('TerminalSessionManager', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function createManager() {
    const frames: Array<{ method: string; params: Record<string, unknown> }> = []
    const created: FakePty[] = []
    const root = mkdtempSync(path.join(tmpdir(), 'terminal-session-'))
    const manager = new TerminalSessionManager({
      coalesceMs: 0,
      send: (frame) => frames.push({ method: frame.method, params: frame.params }),
      spawnPty: () => {
        const pty = new FakePty()
        created.push(pty)
        return pty
      }
    })
    return { manager, frames, root, created }
  }

  it('打开会话后把 PTY 输出按帧推回，并返回解析后的 cwd', () => {
    const { manager, frames, root, created } = createManager()
    const opened = manager.open({ workspacePath: root, cols: 100, rows: 30 })

    expect(opened.cwd).toBe(root)
    expect(opened.sessionId).toBeTruthy()
    created[0].emit('hello')

    expect(frames).toEqual([
      {
        method: TERMINAL_EVENTS.OUTPUT,
        params: { sessionId: opened.sessionId, data: 'hello' }
      }
    ])
  })

  it('把输入和窗口尺寸交给当前 PTY，并在退出时推送 exit', () => {
    const { manager, frames, root, created } = createManager()
    const opened = manager.open({ workspacePath: root })

    expect(manager.input({ sessionId: opened.sessionId, data: 'ls\n' })).toEqual({ ok: true })
    expect(manager.resize({ sessionId: opened.sessionId, cols: 120, rows: 40 })).toEqual({ ok: true })
    expect(created[0].writes).toEqual(['ls\n'])
    expect(created[0].sizes).toEqual([[120, 40]])

    created[0].exit({ exitCode: 2, signal: null })
    expect(frames.at(-1)).toEqual({
      method: TERMINAL_EVENTS.EXIT,
      params: { sessionId: opened.sessionId, exitCode: 2, signal: null }
    })
  })

  it('拒绝逃出工作空间的 cwd，并拒绝未知会话的输入', () => {
    const { manager, root } = createManager()
    expect(() => manager.open({ workspacePath: root, cwd: '../outside' })).toThrow(BashInvalidParamsError)

    const opened = manager.open({ workspacePath: root })
    expect(() => manager.input({ sessionId: 'missing', data: 'x' })).toThrow('终端会话不存在')
    expect(() => manager.input({ sessionId: opened.sessionId, data: 1 as unknown as string })).toThrow(
      BashInvalidParamsError
    )
  })

  it('支持多个终端会话并行运行、独立收发与按 sessionId 精准关闭，关闭未知会话视为成功', () => {
    const { manager, frames, root, created } = createManager()
    const first = manager.open({ workspacePath: root })
    const second = manager.open({ workspacePath: root })

    expect(first.sessionId).not.toBe(second.sessionId)
    expect(created[0].killed).toBe(false)
    expect(created[1].killed).toBe(false)

    manager.input({ sessionId: first.sessionId, data: 'pnpm dev\n' })
    manager.input({ sessionId: second.sessionId, data: 'git status\n' })
    manager.resize({ sessionId: first.sessionId, cols: 100, rows: 30 })
    manager.resize({ sessionId: second.sessionId, cols: 120, rows: 40 })

    expect(created[0].writes).toEqual(['pnpm dev\n'])
    expect(created[1].writes).toEqual(['git status\n'])
    expect(created[0].sizes).toEqual([[100, 30]])
    expect(created[1].sizes).toEqual([[120, 40]])

    created[0].emit('server ready')
    created[1].emit('clean tree')
    expect(frames).toEqual([
      { method: TERMINAL_EVENTS.OUTPUT, params: { sessionId: first.sessionId, data: 'server ready' } },
      { method: TERMINAL_EVENTS.OUTPUT, params: { sessionId: second.sessionId, data: 'clean tree' } }
    ])

    expect(manager.close({ sessionId: 'missing' })).toEqual({ ok: true })
    expect(created[0].killed).toBe(false)
    expect(created[1].killed).toBe(false)

    expect(manager.close({ sessionId: first.sessionId })).toEqual({ ok: true })
    expect(created[0].killed).toBe(true)
    expect(created[1].killed).toBe(false)

    expect(manager.close({ sessionId: second.sessionId })).toEqual({ ok: true })
    expect(created[1].killed).toBe(true)
  })

  it('复现：close 传入空字符串 sessionId 时不应关闭全部会话，未传时才关闭全部', () => {
    const { manager, frames, root, created } = createManager()
    manager.open({ workspacePath: root })
    manager.open({ workspacePath: root })

    expect(manager.close({ sessionId: '' })).toEqual({ ok: true })
    expect(created[0].killed).toBe(false)
    expect(created[1].killed).toBe(false)

    expect(manager.close({})).toEqual({ ok: true })
    expect(created[0].killed).toBe(true)
    expect(created[1].killed).toBe(true)
    expect(frames.some((frame) => frame.method === TERMINAL_EVENTS.EXIT)).toBe(false)
  })

  it('自定义 spawnPty 的 kill 抛错时仍占并发名额，可重试 close，且不阻断其余会话清理', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'terminal-kill-retain-'))
    const created: FakePty[] = []
    const manager = new TerminalSessionManager({
      coalesceMs: 0,
      maxSessions: 2,
      send: () => {},
      spawnPty: () => {
        const pty = new FakePty()
        created.push(pty)
        return pty
      }
    })
    const first = manager.open({ workspacePath: root })
    const second = manager.open({ workspacePath: root })

    created[0].killError = new Error('kill failed')
    expect(manager.close({ sessionId: first.sessionId })).toEqual({ ok: true })
    expect(created[0].killed).toBe(false)
    expect(created[1].killed).toBe(false)
    expect(() => manager.open({ workspacePath: root })).toThrow(TerminalSessionLimitError)

    created[0].killError = null
    expect(manager.close({ sessionId: first.sessionId })).toEqual({ ok: true })
    expect(created[0].killed).toBe(true)

    const third = manager.open({ workspacePath: root })
    expect(third.sessionId).toBeTruthy()

    created[1].killError = new Error('kill failed again')
    expect(() => manager.disposeAll()).not.toThrow()
    expect(created[2].killed).toBe(true)
    expect(created[1].killed).toBe(false)

    manager.open({ workspacePath: root })
    expect(() => manager.open({ workspacePath: root })).toThrow(TerminalSessionLimitError)

    created[1].killError = null
    expect(manager.close({ sessionId: second.sessionId })).toEqual({ ok: true })
    expect(created[1].killed).toBe(true)
    expect(manager.open({ workspacePath: root }).sessionId).toBeTruthy()
  })

  it('背压暂停期间新 open 的会话立即继承暂停状态', () => {
    const { manager, root, created } = createManager()
    manager.open({ workspacePath: root })
    applyTerminalBackpressure(TERMINAL_OUTPUT_HIGH_WATER + 1, manager)
    expect(created[0].paused).toBe(true)

    manager.open({ workspacePath: root })
    expect(created[1].paused).toBe(true)
    expect(manager.isOutputPaused()).toBe(true)
  })

  it('主动 close 失败后进程自行退出只释放名额，不发 terminal_exit', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'terminal-retained-exit-'))
    const frames: Array<{ method: string; params: Record<string, unknown> }> = []
    const created: FakePty[] = []
    const manager = new TerminalSessionManager({
      coalesceMs: 0,
      maxSessions: 1,
      send: (frame) => frames.push({ method: frame.method, params: frame.params }),
      spawnPty: () => {
        const pty = new FakePty()
        created.push(pty)
        return pty
      }
    })
    const opened = manager.open({ workspacePath: root })
    created[0].killError = new Error('kill failed')
    expect(manager.close({ sessionId: opened.sessionId })).toEqual({ ok: true })
    expect(() => manager.open({ workspacePath: root })).toThrow(TerminalSessionLimitError)

    frames.length = 0
    created[0].exit({ exitCode: 1, signal: null })
    expect(frames).toEqual([])
    expect(manager.open({ workspacePath: root }).sessionId).toBeTruthy()
  })

  it('disposeAll 后清除背压暂停标记，避免重连后新会话误暂停', () => {
    const { manager, root, created } = createManager()
    manager.open({ workspacePath: root })
    applyTerminalBackpressure(TERMINAL_OUTPUT_HIGH_WATER + 1, manager)
    expect(manager.isOutputPaused()).toBe(true)

    manager.disposeAll()
    expect(manager.isOutputPaused()).toBe(false)
    expect(created[0].killed).toBe(true)

    manager.open({ workspacePath: root })
    expect(created[1].paused).toBe(false)
  })

  it('kill 返回 false 时仍占并发名额', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'terminal-kill-false-'))
    let failKill = true
    const manager = new TerminalSessionManager({
      coalesceMs: 0,
      maxSessions: 1,
      send: () => {},
      spawnPty: () => {
        const pty = new FakePty()
        const originalKill = pty.kill.bind(pty)
        pty.kill = () => (failKill ? false : originalKill())
        return pty
      }
    })
    const opened = manager.open({ workspacePath: root })
    expect(manager.close({ sessionId: opened.sessionId })).toEqual({ ok: true })
    expect(() => manager.open({ workspacePath: root })).toThrow(TerminalSessionLimitError)

    failKill = false
    expect(manager.close({ sessionId: opened.sessionId })).toEqual({ ok: true })
    expect(manager.open({ workspacePath: root }).sessionId).toBeTruthy()
  })

  it('多会话的输出合并定时器互不影响，关闭会话会清理自己的定时器', () => {
    vi.useFakeTimers()
    const frames: Array<{ method: string; params: Record<string, unknown> }> = []
    const created: FakePty[] = []
    const root = mkdtempSync(path.join(tmpdir(), 'terminal-coalesce-'))
    const manager = new TerminalSessionManager({
      coalesceMs: 20,
      send: (frame) => frames.push({ method: frame.method, params: frame.params }),
      spawnPty: () => {
        const pty = new FakePty()
        created.push(pty)
        return pty
      }
    })

    const first = manager.open({ workspacePath: root })
    const second = manager.open({ workspacePath: root })

    created[0].emit('first')
    created[1].emit('second')
    vi.advanceTimersByTime(19)
    expect(frames).toEqual([])

    vi.advanceTimersByTime(1)
    expect(frames).toEqual([
      { method: TERMINAL_EVENTS.OUTPUT, params: { sessionId: first.sessionId, data: 'first' } },
      { method: TERMINAL_EVENTS.OUTPUT, params: { sessionId: second.sessionId, data: 'second' } }
    ])

    created[0].emit('third')
    created[1].emit('fourth')
    manager.close({ sessionId: first.sessionId })
    vi.advanceTimersByTime(20)

    expect(frames.slice(2)).toEqual([
      { method: TERMINAL_EVENTS.OUTPUT, params: { sessionId: second.sessionId, data: 'fourth' } }
    ])
  })

  it('超出最大并发终端会话上限时拒绝新建且保留已有会话，关闭后释放名额，disposeAll 终止全部活跃会话', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'terminal-limit-'))
    const created: FakePty[] = []
    const manager = new TerminalSessionManager({
      coalesceMs: 0,
      maxSessions: 2,
      send: () => {},
      spawnPty: () => {
        const pty = new FakePty()
        created.push(pty)
        return pty
      }
    })

    const first = manager.open({ workspacePath: root })
    manager.open({ workspacePath: root })
    expect(() => manager.open({ workspacePath: root })).toThrow(TerminalSessionLimitError)
    expect(() => manager.open({ workspacePath: root })).toThrow(
      '终端会话数量已达上限（最多 2 个），请先关闭不再使用的终端会话'
    )
    expect(created[0].killed).toBe(false)
    expect(created[1].killed).toBe(false)

    applyTerminalBackpressure(TERMINAL_OUTPUT_HIGH_WATER + 1, manager)
    expect(created[0].paused).toBe(true)
    expect(created[1].paused).toBe(true)
    applyTerminalBackpressure(TERMINAL_OUTPUT_HIGH_WATER / 2, manager)
    expect(created[0].paused).toBe(false)
    expect(created[1].paused).toBe(false)

    manager.close({ sessionId: first.sessionId })
    expect(created[0].killed).toBe(true)
    expect(created[1].killed).toBe(false)

    const third = manager.open({ workspacePath: root })
    expect(third.sessionId).toBeTruthy()
    expect(created).toHaveLength(3)
    expect(created[2].killed).toBe(false)

    manager.disposeAll()
    expect(created[1].killed).toBe(true)
    expect(created[2].killed).toBe(true)
  })

  it('复现：终端启动失败的输出和退出通知应晚于 open 返回', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'terminal-fail-'))
    const frames: Array<{ method: string; params: Record<string, unknown> }> = []
    const nodePty = createRequire(import.meta.url)('node-pty') as { spawn: (...args: unknown[]) => unknown }
    const originalSpawn = nodePty.spawn
    nodePty.spawn = () => {
      throw new Error('posix_spawnp failed')
    }
    try {
      const manager = new TerminalSessionManager({
        coalesceMs: 0,
        send: (frame) => frames.push({ method: frame.method, params: frame.params }),
        spawnPty: (opts) => spawnHostPty(opts)
      })
      const opened = manager.open({ workspacePath: root })
      expect(frames).toEqual([])

      await new Promise((resolve) => setImmediate(resolve))

      expect(frames.map((frame) => frame.method)).toEqual([TERMINAL_EVENTS.OUTPUT, TERMINAL_EVENTS.EXIT])
      expect(String(frames[0].params.data)).toContain('终端启动失败')
      expect(String(frames[0].params.data)).toContain('posix_spawnp failed')
      expect(frames[0].params.sessionId).toBe(opened.sessionId)
      expect(frames[1].params).toMatchObject({ sessionId: opened.sessionId, exitCode: null, signal: null })
    } finally {
      nodePty.spawn = originalSpawn
    }
  })

  it('复现：socket 积压超过上限时暂停读取，降到一半以下后恢复', () => {
    const { manager, root, created } = createManager()
    manager.open({ workspacePath: root })
    applyTerminalBackpressure(TERMINAL_OUTPUT_HIGH_WATER + 1, manager)
    expect(created[0].paused).toBe(true)
    applyTerminalBackpressure(TERMINAL_OUTPUT_HIGH_WATER / 2, manager)
    expect(created[0].paused).toBe(false)
  })

  it('超过 32KB 的输出拆成多帧', () => {
    const { manager, frames, root, created } = createManager()
    const opened = manager.open({ workspacePath: root })
    created[0].emit('a'.repeat(32 * 1024 + 10))

    expect(frames).toHaveLength(2)
    expect(frames[0].params.data).toHaveLength(32 * 1024)
    expect(frames[1].params).toMatchObject({ sessionId: opened.sessionId, data: 'a'.repeat(10) })
  })
})
