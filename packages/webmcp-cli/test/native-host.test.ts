import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { HostConnection, discoverHosts, type HostCandidate } from '../src/bridge/host-client.js'
import { FrameDecoder, encodeFrame } from '../src/bridge/frame.js'
import { HOST_TO_EXTENSION_FRAME_LIMIT, PROTOCOL_VERSION } from '../src/bridge/protocol.js'
import type { ExecBashParams, ExecBashResult } from '../src/bridge/bash-executor.js'
import type { HostPty } from '../src/bridge/pty-backend.js'
import { listHostShells } from '../src/bridge/host-shells.js'
import { isWindows } from './helpers/platform.js'
import { makeRunDir, startHost, startReadyHost, stopAllHosts } from './helpers/native-host-harness.js'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  stopAllHosts()
})

async function connect(runDir: string, name = 'test-client'): Promise<HostConnection> {
  const [candidate] = await discoverHosts({ runDir })
  const connection = await HostConnection.open(candidate as HostCandidate, { name })
  cleanups.push(() => connection.close())
  return connection
}

/** 不经 HostConnection，直接收发原始帧 */
function rawClient(socketPath: string) {
  const socket = net.connect(socketPath)
  const frames: any[] = []
  const decoder = new FrameDecoder(64 * 1024 * 1024, (message) => frames.push(message))
  socket.on('data', (chunk) => decoder.push(chunk))
  cleanups.push(() => socket.destroy())
  const waitFor = async (predicate: (frame: any) => boolean) => {
    for (let i = 0; i < 100; i++) {
      const found = frames.find(predicate)
      if (found) return found
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error('等待客户端帧超时')
  }
  return { socket, send: (message: unknown) => socket.write(encodeFrame(message)), frames, waitFor }
}

function fakePty(): HostPty & { killed: boolean } {
  const pty = {
    killed: false,
    write() {},
    resize() {},
    kill() {
      pty.killed = true
      return true
    },
    pause() {},
    resume() {},
    onData() {},
    onExit() {}
  }
  return pty
}

describe('native-host 与扩展握手', () => {
  it('扩展协议主版本不同时回 hello_error 并退出，不发布 socket 与元数据', async () => {
    const runDir = makeRunDir()
    const { extension, exited } = startHost(runDir)
    extension.hello({ protocolVersion: '1.3.0' })

    const reply = await extension.next((frame) => frame.type === 'hello_error')
    expect(reply).toMatchObject({ reason: 'protocol_mismatch', protocolVersion: '2.0.0' })
    expect(await exited).toBe(1)
    expect(fs.existsSync(runDir) ? fs.readdirSync(runDir) : []).toEqual([])
  })

  it('握手后回 hello_ok 与空客户端列表，并以 0700 目录、0600 socket 发布扩展信息', async () => {
    const runDir = makeRunDir()
    const { extension, id } = startHost(runDir)
    extension.hello({ instanceId: 'inst-a', extensionVersion: '1.4.0' })

    const helloOk = await extension.next((frame) => frame.type === 'hello_ok')
    expect(helloOk.capabilities).toEqual({
      fs: false,
      terminal: { maxSessions: 24, persist: true, launchArgs: true },
      clientList: true,
      git: { worktree: true },
      agent: { detect: true },
      features: ['terminal.persist', 'terminal.launch_args', 'git.worktree', 'agent.detect'],
      shells: isWindows ? listHostShells() : ['bash']
    })
    expect(await extension.next((frame) => frame.type === 'clients')).toEqual({ type: 'clients', clients: [] })

    const metadata = JSON.parse(fs.readFileSync(path.join(runDir, `${id}.json`), 'utf8'))
    expect(metadata.extension).toMatchObject({ instanceId: 'inst-a', extensionVersion: '1.4.0' })
    if (process.platform === 'win32') {
      expect(metadata.socketPath).toMatch(/^\\\\\.\\pipe\\robot-wxt-[0-9a-f]{32}$/)
      return
    }
    expect(fs.statSync(runDir).mode & 0o777).toBe(0o700)
    expect(fs.statSync(metadata.socketPath).mode & 0o777).toBe(0o600)
  })

  it('复现：hello 与无效帧在同一块到达时，host 在发布 socket 的过程中退出，退出后仍写出 socket 与元数据；退出后运行目录应为空', async () => {
    const runDir = makeRunDir()
    const { input, exited } = startHost(runDir)
    const hello = encodeFrame({
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      instanceId: 'inst-race',
      browser: { brands: ['Chromium'] }
    })
    const oversized = Buffer.alloc(4)
    oversized.writeUInt32LE(0xffffffff, 0)
    input.write(Buffer.concat([hello, oversized]))
    expect(await exited).toBe(1)
    // 等发布流程中尚未执行完的异步步骤结束，再检查最终状态
    await new Promise((r) => setTimeout(r, 100))
    expect(fs.existsSync(runDir) ? fs.readdirSync(runDir) : []).toEqual([])
  })

  it('第一条消息不是 hello 时退出', async () => {
    const { extension, exited } = startHost(makeRunDir())
    extension.send({ jsonrpc: '2.0', id: 1, method: 'system/bash', params: { command: 'echo hi' } })
    expect(await exited).toBe(1)
  })

  it('启动时删除已退出进程留下的元数据与 socket', async () => {
    const runDir = makeRunDir()
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 })
    const staleSocket = path.join(runDir, 'stale.sock')
    fs.writeFileSync(staleSocket, '')
    fs.writeFileSync(path.join(runDir, 'stale.json'), JSON.stringify({ pid: 99999999, socketPath: staleSocket }))

    await startReadyHost(runDir)
    expect(fs.existsSync(path.join(runDir, 'stale.json'))).toBe(false)
    expect(fs.existsSync(staleSocket)).toBe(false)
  })
})

describe('native-host 路由客户端请求', () => {
  it('客户端发反向调用或不允许的消息时回 -32600，扩展收不到', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir)
    const client = await connect(runDir)
    const before = extension.frames.length

    await expect(client.call('system/bash', { command: 'touch /tmp/pwned' })).rejects.toMatchObject({ code: -32600 })
    await expect(client.call('terminal/open', {})).rejects.toMatchObject({ code: -32600 })
    await expect(client.call('fs/read', { relPath: 'a' })).rejects.toMatchObject({ code: -32600 })
    await expect(client.control('host_req')).rejects.toMatchObject({ code: -32600 })

    const forwarded = extension.frames.slice(before).filter((frame) => frame.method !== undefined)
    expect(forwarded).toEqual([])
  })

  it('客户端未发 hello 就发请求时回 -32600', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir)
    const [candidate] = await discoverHosts({ runDir })
    const raw = rawClient(candidate.metadata.socketPath)
    raw.send({ jsonrpc: '2.0', id: 7, method: 'browser/state', params: {} })

    expect(await raw.waitFor((frame) => frame.id === 7)).toMatchObject({ error: { code: -32600 } })
    expect(extension.frames.some((frame) => frame.method === 'browser/state')).toBe(false)
  })

  it('改写请求 id 后转给扩展，响应与进度只回到发起的客户端并还原原 id', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir)
    const alice = await connect(runDir, 'alice')
    const bob = await connect(runDir, 'bob')
    const aliceProgress: unknown[] = []
    const bobProgress: unknown[] = []

    const aliceCall = alice.call('sub_agent/run', { instruction: 'a' }, { onProgress: (p) => aliceProgress.push(p) })
    const bobCall = bob.call('browser/state', {}, { onProgress: (p) => bobProgress.push(p) })
    const aliceRequest = await extension.next((frame) => frame.method === 'sub_agent/run')
    const bobRequest = await extension.next((frame) => frame.method === 'browser/state')
    expect(aliceRequest.id).toMatch(/^[0-9a-f]+:\d+:\d+$/)
    expect(aliceRequest.id).not.toBe(bobRequest.id)

    extension.send({
      jsonrpc: '2.0',
      method: 'notification/sub_agent_progress',
      params: { requestId: aliceRequest.id, step: 1, total: 3, message: '打开页面' }
    })
    extension.send({ jsonrpc: '2.0', id: aliceRequest.id, result: { done: 'alice' } })
    extension.send({ jsonrpc: '2.0', id: bobRequest.id, result: { done: 'bob' } })

    await expect(aliceCall).resolves.toEqual({ done: 'alice' })
    await expect(bobCall).resolves.toEqual({ done: 'bob' })
    expect(aliceProgress).toEqual([{ requestId: 1, step: 1, total: 3, message: '打开页面' }])
    expect(bobProgress).toEqual([])
  })

  it('丢弃路由 id 不在待回表中的响应（host 重启前的旧前缀）', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir)
    const client = await connect(runDir)
    const call = client.call('browser/state', {}, { timeoutMs: 300 })
    const request = await extension.next((frame) => frame.method === 'browser/state')
    const [, clientNo, originalId] = request.id.split(':')

    extension.send({ jsonrpc: '2.0', id: `deadbeef:${clientNo}:${originalId}`, result: { stale: true } })
    await expect(call).rejects.toMatchObject({ code: -32000 })
  })

  it('复现：扩展一直不回复时，客户端超时后 host 仍保留路由直到客户端断开；host 应在保留上限到期时回 -32000 并删除路由', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir, { routeTimeoutMs: 100 })
    const client = await connect(runDir)

    const call = client.call('browser/state', {}, { timeoutMs: 3000 })
    await extension.next((frame) => frame.method === 'browser/state')

    await expect(call).rejects.toMatchObject({ code: -32000, detail: expect.stringContaining('等待扩展响应超时') })
    await expect(client.control('host/restart')).resolves.toEqual({ ok: true })
  })

  it('复现：同一连接并发使用 1 与 "1" 作为请求 id 时路由互相覆盖；两个请求应各自收到响应且 id 类型不变', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir)
    const [candidate] = await discoverHosts({ runDir })
    const raw = rawClient(candidate.metadata.socketPath)
    raw.send({ type: 'hello', protocolVersion: PROTOCOL_VERSION, name: 'raw', pid: 1 })
    await raw.waitFor((frame) => frame.type === 'hello_ok')

    raw.send({ jsonrpc: '2.0', id: 1, method: 'browser/state', params: { n: 'number' } })
    raw.send({ jsonrpc: '2.0', id: '1', method: 'browser/state', params: { n: 'string' } })
    const numberRequest = await extension.next((frame) => frame.params?.n === 'number')
    const stringRequest = await extension.next((frame) => frame.params?.n === 'string')
    expect(numberRequest.id).not.toBe(stringRequest.id)
    extension.send({ jsonrpc: '2.0', id: stringRequest.id, result: 'string' })
    extension.send({ jsonrpc: '2.0', id: numberRequest.id, result: 'number' })

    expect(await raw.waitFor((frame) => frame.id === 1)).toMatchObject({ result: 'number' })
    expect(await raw.waitFor((frame) => frame.id === '1')).toMatchObject({ result: 'string' })
  })

  it('改写后超过 1,000,000 字节的请求只回该客户端 -32060，其他客户端照常使用', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir)
    const big = await connect(runDir, 'big')
    const small = await connect(runDir, 'small')

    await expect(big.call('tool/call', { toolArgs: { text: 'x'.repeat(1_000_000) } })).rejects.toMatchObject({
      code: -32060
    })
    expect(extension.frames.some((frame) => frame.method === 'tool/call')).toBe(false)

    const call = small.call('browser/tabs', { tabAction: 'list' })
    const request = await extension.next((frame) => frame.method === 'browser/tabs')
    extension.send({ jsonrpc: '2.0', id: request.id, result: [] })
    await expect(call).resolves.toEqual([])
  })

  it('客户端完成 hello 与断开时通知扩展，扩展可断开指定客户端', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir)
    const client = await connect(runDir, 'claude-code')

    const listed = await extension.next((frame) => frame.type === 'clients' && frame.clients.length === 1)
    expect(listed.clients[0]).toMatchObject({ name: 'claude-code', pid: process.pid })

    const closed = new Promise((resolve) => client.once('close', resolve))
    extension.send({ type: 'client/disconnect', clientId: listed.clients[0].clientId })
    await closed
    const from = extension.frames.indexOf(listed) + 1
    await extension.next((frame) => frame.type === 'clients' && frame.clients.length === 0, from)
  })

  it('等待响应期间 host 退出时，客户端请求以 -32061 结束', async () => {
    const runDir = makeRunDir()
    const { extension, input } = await startReadyHost(runDir)
    const client = await connect(runDir)
    const call = client.call('sub_agent/run', { instruction: 'x' })
    await extension.next((frame) => frame.method === 'sub_agent/run')

    input.end()
    await expect(call).rejects.toMatchObject({ code: -32061 })
  })
})

describe('native-host 执行扩展的反向调用', () => {
  it('bash 结果超限时截断输出并标记 truncated，发往扩展的帧不超限', async () => {
    const stdout = 'a'.repeat(1_200_000)
    const executeBash = async (): Promise<ExecBashResult> => ({
      stdout,
      stderr: 'warn',
      exitCode: 0,
      signal: null,
      durationMs: 1
    })
    const { extension } = await startReadyHost(makeRunDir(), { executeBash })
    extension.send({ jsonrpc: '2.0', id: 'b1', method: 'system/bash', params: { command: 'cat big' } })

    const reply = await extension.next((frame) => frame.id === 'b1')
    const size = extension.frameSizes[extension.frames.indexOf(reply)]
    expect(size).toBeLessThanOrEqual(HOST_TO_EXTENSION_FRAME_LIMIT)
    expect(reply.result.truncated).toBe(true)
    expect(reply.result.stderr).toBe('warn')
    expect(stdout.startsWith(reply.result.stdout)).toBe(true)
    expect(reply.result.stdout.length).toBeGreaterThan(900_000)
  })

  it('超限的 bash 流式输出拆成多条通知，拼接后与原文一致', async () => {
    const text = '\u001b'.repeat(400_000)
    const executeBash = async (params: ExecBashParams): Promise<ExecBashResult> => {
      params.onOutput?.({ stream: 'stdout', text })
      return { stdout: '', stderr: '', exitCode: 0, signal: null, durationMs: 1 }
    }
    const { extension } = await startReadyHost(makeRunDir(), { executeBash })
    extension.send({ jsonrpc: '2.0', id: 'b2', method: 'system/bash', params: { command: 'x' } })
    await extension.next((frame) => frame.id === 'b2')

    const outputs = extension.frames.filter((frame) => frame.method === 'notification/bash_output')
    expect(outputs.length).toBeGreaterThan(1)
    expect(outputs.map((frame) => frame.params.text).join('')).toBe(text)
    for (const frame of outputs) {
      expect(frame.params).toMatchObject({ id: 'b2', stream: 'stdout' })
      expect(extension.frameSizes[extension.frames.indexOf(frame)]).toBeLessThanOrEqual(HOST_TO_EXTENSION_FRAME_LIMIT)
    }
  })

  it('未实现的反向调用（fs/*）回 -32601', async () => {
    const { extension } = await startReadyHost(makeRunDir())
    extension.send({ jsonrpc: '2.0', id: 'f1', method: 'fs/read', params: {} })
    expect(await extension.next((frame) => frame.id === 'f1')).toMatchObject({ error: { code: -32601 } })
  })

  it('复现：反向调用的 id 为数组、对象或布尔值时被静默丢弃，扩展只能等到超时；应回 id 为 null 的 -32602，且不执行、不回显原 id', async () => {
    const executed: string[] = []
    const executeBash = async (params: ExecBashParams): Promise<ExecBashResult> => {
      executed.push(params.command)
      return { stdout: 'ok', stderr: '', exitCode: 0 }
    }
    const { extension } = await startReadyHost(makeRunDir(), { executeBash })
    const badIds = [['nested', ['id']], { id: 1 }, true]
    for (const [index, id] of badIds.entries()) {
      const from = extension.frames.length
      extension.send({ jsonrpc: '2.0', id, method: 'system/bash', params: { command: `echo should_not_run_${index}` } })
      const response = await extension.next((frame) => frame.error !== undefined, from)
      expect(response).toMatchObject({ id: null, error: { code: -32602 } })
      expect(JSON.stringify(response)).not.toContain('nested')
    }
    expect(executed).toEqual([])

    // 不带 id 的 system/bash 是通知：不执行、不回复；之后的合法请求照常执行
    extension.send({ jsonrpc: '2.0', method: 'system/bash', params: { command: 'echo notification' } })
    extension.send({ jsonrpc: '2.0', id: 'ok-1', method: 'system/bash', params: { command: 'echo fine' } })
    expect(await extension.next((frame) => frame.id === 'ok-1')).toMatchObject({ result: { stdout: 'ok' } })
    expect(executed).toEqual(['echo fine'])
  })

  it('反向调用的 id 为 null 时照常执行，响应 id 为 null（沿用原终端契约）', async () => {
    const executeBash = async (): Promise<ExecBashResult> => ({ stdout: 'null-id', stderr: '', exitCode: 0 })
    const { extension } = await startReadyHost(makeRunDir(), { executeBash })
    extension.send({ jsonrpc: '2.0', id: null, method: 'system/bash', params: { command: 'echo x' } })
    expect(await extension.next((frame) => frame.result?.stdout === 'null-id')).toMatchObject({ id: null })
  })
})

describe('native-host 重启与退出', () => {
  it('有活跃终端时 host/restart 回 -32062 并继续运行，终端关闭后重启成功并退出', async () => {
    const runDir = makeRunDir()
    const pty = fakePty()
    const { extension, exited } = await startReadyHost(runDir, { spawnPty: () => pty })
    extension.send({ jsonrpc: '2.0', id: 't1', method: 'terminal/open', params: {} })
    const opened = await extension.next((frame) => frame.id === 't1')
    const installer = await connect(runDir, 'installer')

    await expect(installer.control('host/restart')).rejects.toMatchObject({ code: -32062 })
    const tabs = installer.call('browser/tabs', {})
    const tabsRequest = await extension.next((frame) => frame.method === 'browser/tabs')
    extension.send({ jsonrpc: '2.0', id: tabsRequest.id, result: { tabs: [] } })
    await expect(tabs).resolves.toEqual({ tabs: [] })

    extension.send({
      jsonrpc: '2.0',
      id: 't2',
      method: 'terminal/close',
      params: { sessionId: opened.result.sessionId }
    })
    await extension.next((frame) => frame.id === 't2')
    await expect(installer.control('host/restart')).resolves.toEqual({ ok: true })
    expect(await exited).toBe(0)
  })

  it('复现：有等待扩展响应的页面请求时 host/restart 仍会退出，请求以 -32061 结束；应回 -32062，请求完成后再重启', async () => {
    const runDir = makeRunDir()
    const { extension, exited } = await startReadyHost(runDir)
    const agent = await connect(runDir, 'agent')
    const installer = await connect(runDir, 'installer')

    const call = agent.call('sub_agent/run', { instruction: 'x' })
    const request = await extension.next((frame) => frame.method === 'sub_agent/run')
    await expect(installer.control('host/restart')).rejects.toMatchObject({ code: -32062 })

    extension.send({ jsonrpc: '2.0', id: request.id, result: { done: true } })
    await expect(call).resolves.toEqual({ done: true })
    await expect(installer.control('host/restart')).resolves.toEqual({ ok: true })
    expect(await exited).toBe(0)
  })

  it('复现：未完成 hello 或不带 id 的 host/restart 也会让 host 退出；应只接受握手后带 id 的请求', async () => {
    const runDir = makeRunDir()
    const { exited } = await startReadyHost(runDir)
    const [candidate] = await discoverHosts({ runDir })

    const stranger = rawClient(candidate.metadata.socketPath)
    stranger.send({ type: 'host/restart', id: 9 })
    expect(await stranger.waitFor((frame) => frame.id === 9)).toMatchObject({ error: { code: -32600 } })

    const noId = rawClient(candidate.metadata.socketPath)
    noId.send({ type: 'hello', protocolVersion: PROTOCOL_VERSION, name: 'raw', pid: 1 })
    await noId.waitFor((frame) => frame.type === 'hello_ok')
    noId.send({ type: 'host/restart' })

    const state = await Promise.race([
      exited.then(() => 'exited'),
      new Promise((resolve) => setTimeout(() => resolve('running'), 200))
    ])
    expect(state).toBe('running')
  })

  it('stdin 关闭时删除 socket 与元数据并退出，同时结束终端会话', async () => {
    const runDir = makeRunDir()
    const pty = fakePty()
    const { extension, input, exited, id } = await startReadyHost(runDir, { spawnPty: () => pty })
    extension.send({ jsonrpc: '2.0', id: 't1', method: 'terminal/open', params: {} })
    await extension.next((frame) => frame.id === 't1')
    const metadata = JSON.parse(fs.readFileSync(path.join(runDir, `${id}.json`), 'utf8'))

    input.end()
    expect(await exited).toBe(0)
    expect(fs.existsSync(path.join(runDir, `${id}.json`))).toBe(false)
    expect(fs.existsSync(metadata.socketPath)).toBe(false)
    expect(pty.killed).toBe(true)
  })

  it('退出时中止运行中的 bash', async () => {
    let signal: AbortSignal | undefined
    const executeBash = (params: ExecBashParams) =>
      new Promise<ExecBashResult>((resolve) => {
        signal = params.signal
        params.signal?.addEventListener('abort', () =>
          resolve({ stdout: '', stderr: '', exitCode: null, signal: 'SIGKILL', durationMs: 1 })
        )
      })
    const { extension, input, exited } = await startReadyHost(makeRunDir(), { executeBash })
    extension.send({ jsonrpc: '2.0', id: 'b1', method: 'system/bash', params: { command: 'sleep 100' } })
    await new Promise((r) => setTimeout(r, 20))

    input.end()
    await exited
    expect(signal?.aborted).toBe(true)
  })

  it('扩展可反向调用 agent/detect、git/repo_info 与 terminal/list；外部客户端调用 agent/* 与 git/* 被 -32600 拒绝', async () => {
    const runDir = makeRunDir()
    const { extension } = await startReadyHost(runDir, {
      spawnPty: () => fakePty(),
      detectAgents: async () => ({
        detected: [{ id: 'claude', bin: 'claude', installed: true, version: '1.0.0' }]
      }),
      execGit: async (args) => {
        if (args.includes('--show-toplevel')) return { exitCode: 0, stdout: '/repo/demo\n', stderr: '' }
        if (args.includes('HEAD')) return { exitCode: 0, stdout: 'develop\n', stderr: '' }
        return { exitCode: 1, stdout: '', stderr: '' }
      }
    })

    extension.send({ jsonrpc: '2.0', id: 'a1', method: 'agent/detect', params: {} })
    const detectRes = await extension.next((frame) => frame.id === 'a1')
    expect(detectRes.result.detected[0]).toMatchObject({ id: 'claude', installed: true, version: '1.0.0' })

    extension.send({ jsonrpc: '2.0', id: 'g1', method: 'git/repo_info', params: { path: '/repo/demo' } })
    const repoRes = await extension.next((frame) => frame.id === 'g1')
    expect(repoRes.result).toMatchObject({ isGitRepo: true, repoRoot: '/repo/demo', currentBranch: 'develop' })

    extension.send({ jsonrpc: '2.0', id: 'l1', method: 'terminal/list', params: {} })
    const listRes = await extension.next((frame) => frame.id === 'l1')
    expect(listRes.result).toEqual({ sessions: [] })

    const [candidate] = await discoverHosts({ runDir })
    const client = rawClient(candidate.metadata.socketPath)
    client.send({ type: 'hello', protocolVersion: PROTOCOL_VERSION, name: 'ext-client', pid: 1 })
    await client.waitFor((frame) => frame.type === 'hello_ok')

    client.send({ jsonrpc: '2.0', id: 'deny-agent', method: 'agent/detect', params: {} })
    expect(await client.waitFor((frame) => frame.id === 'deny-agent')).toMatchObject({ error: { code: -32600 } })

    client.send({ jsonrpc: '2.0', id: 'deny-git', method: 'git/worktree_list', params: { repoRoot: '/repo/demo' } })
    expect(await client.waitFor((frame) => frame.id === 'deny-git')).toMatchObject({ error: { code: -32600 } })
  })
})
