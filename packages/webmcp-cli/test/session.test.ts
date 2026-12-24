import { afterEach, describe, expect, it } from 'vitest'
import net from 'node:net'
import { resolveSession } from '../src/bridge/session.js'
import { discoverHosts } from '../src/bridge/host-client.js'
import { encodeFrame } from '../src/bridge/frame.js'
import { PROTOCOL_VERSION } from '../src/bridge/protocol.js'
import { WxtBrowserAdapter } from '../src/adapters/wxt-adapter.js'
import { runDoctor } from '../src/bridge/install.js'
import { autoRespond, makeRunDir, startReadyHost, stopAllHosts } from './helpers/native-host-harness.js'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  stopAllHosts()
})

describe('resolveSession 取会话标识', () => {
  const agentEnv = {
    CODEX_THREAD_ID: 'thread-1',
    CLAUDE_CODE_SESSION_ID: 'cc-1',
    DSH_SESSION_ID: 'dsh-1'
  }

  it('依次取 --session、WEBMCP_SESSION，显式值原样使用', () => {
    expect(resolveSession({ flag: 'task-a', env: { WEBMCP_SESSION: 'task-b', ...agentEnv } })).toEqual({
      session: 'task-a',
      source: '--session',
      explicit: true
    })
    expect(resolveSession({ env: { WEBMCP_SESSION: 'task-b', ...agentEnv } })).toEqual({
      session: 'task-b',
      source: 'WEBMCP_SESSION',
      explicit: true
    })
  })

  it('复现：--session "$VAR" 在 VAR 为空时被当成未指定，改用自动会话；显式给出的空值应报 -32602。WEBMCP_SESSION 为空视为未设置', () => {
    expect(() => resolveSession({ flag: '', env: agentEnv })).toThrow(/-32602/)
    expect(resolveSession({ env: { WEBMCP_SESSION: '', ...agentEnv } })).toMatchObject({
      session: 'codex:thread-1',
      explicit: false
    })
  })

  it('没有显式值时依次取 Codex、Claude Code、dsh 注入的会话变量，并加客户端前缀', () => {
    expect(resolveSession({ env: agentEnv })).toEqual({ session: 'codex:thread-1', source: 'CODEX_THREAD_ID', explicit: false })
    expect(resolveSession({ env: { CLAUDE_CODE_SESSION_ID: 'cc-1', DSH_SESSION_ID: 'dsh-1' } })).toEqual({
      session: 'claude-code:cc-1',
      source: 'CLAUDE_CODE_SESSION_ID',
      explicit: false
    })
    expect(resolveSession({ env: { DSH_SESSION_ID: 'dsh-1' } })).toMatchObject({ session: 'dsh:dsh-1' })
  })

  it('都没有时：CLI 不带会话，MCP server 每个进程生成一个随机会话', () => {
    const none = resolveSession({ env: {} })
    expect(none.session).toBeUndefined()
    expect(none.explicit).toBe(false)
    const first = resolveSession({ env: {}, mcp: true })
    const second = resolveSession({ env: {}, mcp: true })
    expect(first.session).toMatch(/^mcp:[0-9a-f-]{36}$/)
    expect(first.session).not.toBe(second.session)
  })

  it('显式值格式不合法时报 -32602；自动取得的值不合法时跳过', () => {
    expect(() => resolveSession({ flag: 'a b', env: {} })).toThrow(expect.objectContaining({ code: -32602 }))
    expect(() => resolveSession({ env: { WEBMCP_SESSION: 'x'.repeat(129) } })).toThrow(
      expect.objectContaining({ code: -32602 })
    )
    expect(resolveSession({ env: { CODEX_THREAD_ID: 'bad id', DSH_SESSION_ID: 'dsh-1' } })).toMatchObject({
      session: 'dsh:dsh-1'
    })
  })
})

function makeAdapter(runDir: string, session: ReturnType<typeof resolveSession>, warnings: string[] = []) {
  const adapter = new WxtBrowserAdapter({ runDir, clientName: 'codex', session, warn: (message) => warnings.push(message) })
  cleanups.push(() => adapter.dispose())
  return adapter
}

describe('会话经 host 写入转发的请求', () => {
  it('扩展声明会话能力时，转给扩展的请求带 host 写入的 client（编号、名称、会话）', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir, {}, { capabilities: { session: true } })
    cleanups.push(autoRespond(extension))
    const adapter = makeAdapter(runDir, { session: 'codex:thread-1', source: 'CODEX_THREAD_ID', explicit: false })

    await adapter.getState()

    const forwarded = await extension.next((frame) => frame.method === 'browser/state')
    expect(forwarded.client).toEqual({ id: expect.any(String), name: 'codex', session: 'codex:thread-1' })
  })

  it('客户端请求中自带的 client 字段被 host 写入的值覆盖', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir, {}, { capabilities: { session: true } })
    const [candidate] = await discoverHosts({ runDir })
    const socket = net.connect(candidate.metadata.socketPath)
    cleanups.push(() => void socket.destroy())
    await new Promise((resolve) => socket.once('connect', resolve))
    socket.write(encodeFrame({ type: 'hello', protocolVersion: PROTOCOL_VERSION, name: 'raw', pid: 1, session: 'mine' }))
    socket.write(
      encodeFrame({
        jsonrpc: '2.0',
        id: 1,
        method: 'browser/state',
        params: {},
        client: { id: '999', name: 'spoof', session: 'other' }
      })
    )

    const forwarded = await extension.next((frame) => frame.method === 'browser/state')
    expect(forwarded.client).toEqual({ id: expect.not.stringMatching(/^999$/), name: 'raw', session: 'mine' })
  })

  it('显式指定的会话遇到未声明会话能力的扩展时报 -32067，不发出请求', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir)
    const adapter = makeAdapter(runDir, { session: 'task-a', source: '--session', explicit: true })

    await expect(adapter.getState()).rejects.toMatchObject({ code: -32067 })
    expect(extension.frames.some((frame) => frame.method === 'browser/state')).toBe(false)
  })

  it('自动取得的会话遇到未声明会话能力的扩展时提示一次，按共享会话继续', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir)
    cleanups.push(autoRespond(extension))
    const warnings: string[] = []
    const adapter = makeAdapter(runDir, { session: 'claude-code:cc-1', source: 'CLAUDE_CODE_SESSION_ID', explicit: false }, warnings)

    await adapter.getState()
    await adapter.getState()

    expect(warnings).toHaveLength(1)
    expect(extension.frames.filter((frame) => frame.method === 'browser/state')).toHaveLength(2)
  })
})

describe('doctor 显示当前会话', () => {
  it('写出会话标识与取值来源；没有会话时说明归入共享会话', async () => {
    const previous = process.env.ROBOT_WXT_HOME
    process.env.ROBOT_WXT_HOME = makeRunDir()
    cleanups.push(() => {
      if (previous === undefined) delete process.env.ROBOT_WXT_HOME
      else process.env.ROBOT_WXT_HOME = previous
    })

    const withSession = await runDoctor({ session: { session: 'codex:thread-1', source: 'CODEX_THREAD_ID', explicit: false } })
    const withoutSession = await runDoctor({ session: { source: '未取到', explicit: false } })

    expect(withSession).toContain('当前会话：codex:thread-1（来自 CODEX_THREAD_ID）')
    expect(withoutSession).toContain('当前会话：无，归入共享会话')
  })
})
