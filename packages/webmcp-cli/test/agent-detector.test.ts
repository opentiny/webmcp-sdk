import { describe, expect, it, vi } from 'vitest'
import { detectHostAgents } from '../src/bridge/agent-detector.js'

describe('agent-detector 本机 Agent CLI 探测 (REQ-20270101 AC5)', () => {
  it('按 PATH 准确探测已安装与未安装 Agent，并抽取版本号', async () => {
    const existing = new Set(['/usr/local/bin/claude', '/opt/homebrew/bin/codex'])
    const readVersion = vi.fn(async (binPath: string) => {
      if (binPath.endsWith('claude')) return '1.0.42'
      if (binPath.endsWith('codex')) return '0.25.0'
      return undefined
    })

    const res = await detectHostAgents(
      {},
      {
        pathEnv: '/usr/local/bin:/opt/homebrew/bin',
        isWindows: false,
        exists: (p) => existing.has(p),
        readVersion
      }
    )

    const claude = res.detected.find((item) => item.id === 'claude')
    const codex = res.detected.find((item) => item.id === 'codex')
    const aider = res.detected.find((item) => item.id === 'aider')

    expect(claude).toEqual({
      id: 'claude',
      bin: 'claude',
      installed: true,
      resolvedPath: '/usr/local/bin/claude',
      version: '1.0.42'
    })
    expect(codex?.installed).toBe(true)
    expect(codex?.version).toBe('0.25.0')
    expect(aider).toEqual({ id: 'aider', bin: 'aider', installed: false })
  })

  it('支持传入自定义 agents 探测列表', async () => {
    const res = await detectHostAgents(
      { agents: ['kimi', 'claude'] },
      {
        pathEnv: '/custom/bin',
        isWindows: false,
        exists: (p) => p === '/custom/bin/kimi',
        readVersion: async () => '2.3.4'
      }
    )
    expect(res.detected).toEqual([
      { id: 'kimi', bin: 'kimi', installed: true, resolvedPath: '/custom/bin/kimi', version: '2.3.4' },
      { id: 'claude', bin: 'claude', installed: false }
    ])
  })
})
