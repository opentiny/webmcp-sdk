import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BRIDGE_METHODS, TERMINAL_EVENTS } from '../src/bridge/protocol.js'
import { PtyDaemonServer } from '../src/bridge/pty-daemon.js'
import { PtyDaemonClient } from '../src/bridge/pty-daemon-client.js'
import type { HostPty, HostPtyExit } from '../src/bridge/pty-backend.js'
import type { TerminalNotificationFrame } from '../src/bridge/terminal-session.js'

interface FakePty extends HostPty {
  emitData: (data: string) => void
  emitExit: (info: HostPtyExit) => void
  writes: string[]
  killed: boolean
}

function createFakePty(): FakePty {
  let onDataCb: ((data: string) => void) | null = null
  let onExitCb: ((info: HostPtyExit) => void) | null = null
  return {
    writes: [],
    killed: false,
    write(data) {
      this.writes.push(data)
    },
    resize() {},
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
}

describe('PtyDaemonServer + PtyDaemonClient 跨 host 进程保活 (REQ-20270101 AC3)', () => {
  const dirs: string[] = []
  let server: PtyDaemonServer | null = null

  afterEach(() => {
    server?.shutdown(0)
    server = null
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('host 断开后持久会话继续存活并记录输出，瞬态会话自动终止；新 host 重连后无损 attach 回放', async () => {
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webmcp-pty-daemon-'))
    dirs.push(runDir)
    const ptys: FakePty[] = []

    server = new PtyDaemonServer({
      runDir,
      idleExitMs: 0,
      spawnPty: () => {
        const pty = createFakePty()
        ptys.push(pty)
        return pty
      }
    })
    await server.start()

    const client1Frames: TerminalNotificationFrame[] = []
    const client1 = new PtyDaemonClient({
      runDir,
      socketPath: server.getSocketPath(),
      onNotification: (f) => client1Frames.push(f),
      spawnDaemon: () => {
        throw new Error('should connect to existing daemon')
      }
    })

    const persistent = await client1.call<{ sessionId: string }>(BRIDGE_METHODS.TERMINAL_OPEN, {
      workspacePath: runDir,
      persist: true,
      title: 'Claude Persist',
      agentType: 'claude'
    })
    const transient = await client1.call<{ sessionId: string }>(BRIDGE_METHODS.TERMINAL_OPEN, {
      workspacePath: runDir,
      persist: false,
      title: 'Temp Shell'
    })
    expect(ptys).toHaveLength(2)

    // 模拟 native-host 1 退出断开
    client1.disconnect()
    await new Promise((r) => setTimeout(r, 80))

    // 持久会话存活，瞬态会话已终止
    expect(ptys[0]!.killed).toBe(false)
    expect(ptys[1]!.killed).toBe(true)

    // 断线期间后台持续产生输出
    ptys[0]!.emitData('background-output-line\r\n')

    // 模拟 native-host 2 重启连入同一个 pty-daemon
    const client2Frames: TerminalNotificationFrame[] = []
    const client2 = new PtyDaemonClient({
      runDir,
      socketPath: server.getSocketPath(),
      onNotification: (f) => client2Frames.push(f),
      spawnDaemon: () => {
        throw new Error('should connect to existing daemon')
      }
    })

    const listed = await client2.call<{ sessions: Array<{ sessionId: string; title?: string }> }>(
      BRIDGE_METHODS.TERMINAL_LIST,
      { includeExited: true }
    )
    expect(listed.sessions).toHaveLength(1)
    expect(listed.sessions[0]).toMatchObject({ sessionId: persistent.sessionId, title: 'Claude Persist' })

    const attached = await client2.call<{ replay: string }>(BRIDGE_METHODS.TERMINAL_ATTACH, {
      sessionId: persistent.sessionId,
      cols: 100,
      rows: 30
    })
    expect(attached.replay).toContain('background-output-line')

    // 继续写入与接收实时输出
    await client2.call(BRIDGE_METHODS.TERMINAL_INPUT, { sessionId: persistent.sessionId, data: 'ls\r' })
    expect(ptys[0]!.writes).toEqual(['ls\r'])
    ptys[0]!.emitData('live-after-reattach')
    await new Promise((r) => setTimeout(r, 60))
    expect(client2Frames.some((f) => f.method === TERMINAL_EVENTS.OUTPUT && f.params.data === 'live-after-reattach')).toBe(
      true
    )

    // 显式关闭释放
    await client2.call(BRIDGE_METHODS.TERMINAL_CLOSE, { sessionId: persistent.sessionId })
    expect(ptys[0]!.killed).toBe(true)
    expect(transient.sessionId).toBeTruthy()
    client2.disconnect()
  })
})
