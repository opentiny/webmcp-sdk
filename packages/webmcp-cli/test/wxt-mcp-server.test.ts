import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerWxtMcpServer } from '../src/mcp/server.js'
import { WxtBrowserAdapter } from '../src/adapters/wxt-adapter.js'
import { autoRespond, makeRunDir, startReadyHost, stopAllHosts } from './helpers/native-host-harness.js'

const cleanups: Array<() => void | Promise<void>> = []
// 开发者本机设置的会话变量会让 MCP server 带上显式会话，测试用的 host 不声明会话能力时请求被拒
beforeEach(() => {
  for (const name of ['WEBMCP_SESSION', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID', 'DSH_SESSION_ID']) {
    vi.stubEnv(name, undefined)
  }
})
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  stopAllHosts()
  vi.unstubAllEnvs()
})

async function startMcp(runDir: string) {
  const server = new McpServer({ name: 'webmcp-cli', version: 'test' })
  const { adapter } = await registerWxtMcpServer(server, false, { mode: 'wxt', runDir })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  const client = new Client({ name: 'claude-code', version: '1.0.0' })
  await client.connect(clientTransport)
  cleanups.push(async () => {
    await adapter.dispose()
    await client.close()
  })
  return client
}

function resultText(result: any): string {
  return result.content.map((item: any) => item.text).join('\n')
}

describe('WXT 模式 MCP server 按需连接浏览器', () => {
  it('浏览器在 MCP 之后启动：初始化成功，首次调用报 -32063，host 出现后调用成功', async () => {
    const runDir = makeRunDir()
    const client = await startMcp(runDir)
    expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('browser_state')

    const before = await client.callTool({ name: 'browser_state', arguments: {} })
    expect(before.isError).toBe(true)
    expect(resultText(before)).toContain('-32063')

    const { extension } = await startReadyHost(runDir, {}, { instanceId: 'inst-a' })
    cleanups.push(autoRespond(extension))
    const after = await client.callTool({ name: 'browser_state', arguments: {} })
    expect(after.isError).toBeFalsy()
    expect(JSON.parse(resultText(after))).toMatchObject({ echo: 'browser/state' })

    const listed = await extension.next((frame) => frame.type === 'clients' && frame.clients.length === 1)
    expect(listed.clients[0].name).toBe('claude-code')
  })

  it('固定的实例消失后报 -32065，同一实例的 host 重启后可继续使用，不改连其他浏览器', async () => {
    const runDir = makeRunDir()
    const client = await startMcp(runDir)
    const first = await startReadyHost(runDir, {}, { instanceId: 'inst-a' })
    cleanups.push(autoRespond(first.extension))
    expect((await client.callTool({ name: 'browser_state', arguments: {} })).isError).toBeFalsy()

    first.input.end()
    await first.exited
    // 等客户端一侧处理完 socket 关闭；在此之前发出的请求按 -32061（是否送达未知）结束
    await new Promise((r) => setTimeout(r, 50))
    const other = await startReadyHost(runDir, {}, { instanceId: 'inst-b' })
    cleanups.push(autoRespond(other.extension))
    const gone = await client.callTool({ name: 'browser_state', arguments: {} })
    expect(gone.isError).toBe(true)
    expect(resultText(gone)).toContain('-32065')

    const restarted = await startReadyHost(runDir, {}, { instanceId: 'inst-a' })
    cleanups.push(autoRespond(restarted.extension))
    expect((await client.callTool({ name: 'browser_state', arguments: {} })).isError).toBeFalsy()
    expect(other.extension.frames.some((frame) => frame.method === 'browser/state')).toBe(false)
  })

  it('复现：扩展握手不带 instanceId 时没有固定实例，断开后改连另一个浏览器；应报 -32065 且不向其他浏览器发请求', async () => {
    const runDir = makeRunDir()
    const client = await startMcp(runDir)
    const first = await startReadyHost(runDir, {}, { instanceId: undefined })
    cleanups.push(autoRespond(first.extension))
    expect((await client.callTool({ name: 'browser_state', arguments: {} })).isError).toBeFalsy()
    expect((await client.callTool({ name: 'browser_state', arguments: {} })).isError).toBeFalsy()

    first.input.end()
    await first.exited
    await new Promise((r) => setTimeout(r, 50))
    const other = await startReadyHost(runDir, {}, { instanceId: 'inst-b' })
    cleanups.push(autoRespond(other.extension))
    const gone = await client.callTool({ name: 'browser_state', arguments: {} })
    expect(gone.isError).toBe(true)
    expect(resultText(gone)).toContain('-32065')
    expect(other.extension.frames.some((frame) => frame.method === 'browser/state')).toBe(false)
  })

  it('元数据中的 instanceId 与握手返回的不一致时关闭连接，不发请求', async () => {
    const runDir = makeRunDir()
    const real = await startReadyHost(runDir, {}, { instanceId: 'inst-a' })
    cleanups.push(autoRespond(real.extension))
    // 另一份元数据声明 inst-x，socket 却指向 inst-a 的 host
    const metadata = JSON.parse(fs.readFileSync(path.join(runDir, `${real.id}.json`), 'utf8'))
    metadata.extension.instanceId = 'inst-x'
    metadata.startedAt += 1
    fs.writeFileSync(path.join(runDir, 'forged.json'), JSON.stringify(metadata), { mode: 0o600 })

    const adapter = new WxtBrowserAdapter({ runDir, target: 'inst-x', clientName: 'test' })
    cleanups.push(() => adapter.dispose())
    await expect(adapter.getState()).rejects.toThrow(/-32065/)
    expect(real.extension.frames.some((frame) => frame.method === 'browser/state')).toBe(false)
  })
})
