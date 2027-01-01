import { describe, expect, it, vi } from 'vitest'
import { TERMINAL_EVENTS } from '../src/bridge/protocol.js'
import { resolvePtySpawnTarget, type HostPty, type HostPtyExit } from '../src/bridge/pty-backend.js'
import {
  TerminalSessionManager,
  type TerminalNotificationFrame,
  type TerminalSpawnOptions
} from '../src/bridge/terminal-session.js'

interface FakePty extends HostPty {
  emitData: (data: string) => void
  emitExit: (info: HostPtyExit) => void
  writes: string[]
  resizes: Array<{ cols: number; rows: number }>
  killed: boolean
}

function createFakePty(): FakePty {
  let onDataCb: ((data: string) => void) | null = null
  let onExitCb: ((info: HostPtyExit) => void) | null = null
  const pty: FakePty = {
    writes: [],
    resizes: [],
    killed: false,
    write(data) {
      this.writes.push(data)
    },
    resize(cols, rows) {
      this.resizes.push({ cols, rows })
    },
    kill() {
      this.killed = true
      return true
    },
    pause() {},
    resume() {},
    onData(cb) {
      onDataCb = cb
    },
    onExit(cb) {
      onExitCb = cb
    },
    emitData(data) {
      onDataCb?.(data)
    },
    emitExit(info) {
      onExitCb?.(info)
    }
  }
  return pty
}

describe('TerminalSessionManager 持久会话协议 (REQ-20270101 AC2)', () => {
  it('支持 persist、command/args/env 参数传递、detach 后继续缓存 RingBuffer、attach 回放与 update_meta', () => {
    const frames: TerminalNotificationFrame[] = []
    const spawned: Array<{ opts: TerminalSpawnOptions; pty: FakePty }> = []

    const mgr = new TerminalSessionManager({
      coalesceMs: 0,
      replayLimitChars: 20,
      activityThrottleMs: 10_000,
      send: (frame) => frames.push(frame),
      spawnPty: (opts) => {
        const pty = createFakePty()
        spawned.push({ opts, pty })
        return pty
      }
    })

    const opened = mgr.open({
      workspacePath: process.cwd(),
      cols: 100,
      rows: 30,
      persist: true,
      title: 'Claude Code',
      agentType: 'claude',
      command: 'claude',
      args: ['--continue'],
      env: { MY_FLAG: '1' }
    })

    expect(opened).toMatchObject({ title: 'Claude Code', agentType: 'claude', persist: true })
    expect(spawned[0]?.opts).toMatchObject({ command: 'claude', args: ['--continue'], env: { MY_FLAG: '1' } })

    // detach 后不杀 PTY，后台输出不再实时发 terminal_output，但写入受限 RingBuffer
    mgr.detach({ sessionId: opened.sessionId })
    expect(spawned[0]!.pty.killed).toBe(false)
    frames.length = 0

    spawned[0]!.pty.emitData('1234567890')
    spawned[0]!.pty.emitData('abcdefghijklmno')
    expect(frames.filter((f) => f.method === TERMINAL_EVENTS.OUTPUT)).toHaveLength(0)

    // 收到 BEL 时立即推送 activity(bell: true)
    spawned[0]!.pty.emitData('\x07')
    expect(frames.some((f) => f.method === TERMINAL_EVENTS.ACTIVITY && f.params.bell === true)).toBe(true)

    // attach 恢复流式输出并返回按上限截断的 replay 与 resize
    const attached = mgr.attach({ sessionId: opened.sessionId, cols: 120, rows: 40 })
    expect(attached.replay.length).toBeLessThanOrEqual(20)
    expect(attached.replay).toContain('abcdefghijklmno')
    expect(attached.session.cols).toBe(120)
    expect(spawned[0]!.pty.resizes).toEqual([{ cols: 120, rows: 40 }])

    // updateMeta 与 list
    const updated = mgr.updateMeta({ sessionId: opened.sessionId, title: 'Claude 重构' })
    expect(updated.session.title).toBe('Claude 重构')
    expect(mgr.list().sessions[0]?.title).toBe('Claude 重构')

    // 持久会话退出后在 list(includeExited=true) 可见，显式 close 才彻底清理
    spawned[0]!.pty.emitExit({ exitCode: 0, signal: null })
    expect(mgr.list({ includeExited: false }).sessions).toHaveLength(0)
    expect(mgr.list({ includeExited: true }).sessions).toHaveLength(1)
    expect(mgr.list({ includeExited: true }).sessions[0]?.status).toBe('exited')

    mgr.close({ sessionId: opened.sessionId })
    expect(mgr.list({ includeExited: true }).sessions).toHaveLength(0)
  })

  it('resolvePtySpawnTarget 支持无命令交互 shell 与带命令/参数直接启动', () => {
    const direct = resolvePtySpawnTarget({ cwd: '/tmp', cols: 80, rows: 24, command: 'claude', args: ['--continue'] })
    expect(direct.args).toEqual(['--continue'])

    const simple = resolvePtySpawnTarget({ cwd: '/tmp', cols: 80, rows: 24, command: 'codex resume' })
    expect(simple.args).toEqual(['resume'])
  })
})
