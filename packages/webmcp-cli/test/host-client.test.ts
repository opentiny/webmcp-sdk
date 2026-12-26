import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { accessDeniedTip, discoverHosts, selectHost, type HostCandidate } from '../src/bridge/host-client.js'
import { makeRunDir, startReadyHost, stopAllHosts } from './helpers/native-host-harness.js'
import { isWindows } from './helpers/platform.js'

afterEach(() => stopAllHosts())

function candidate(instanceId: string, brands: string[], startedAt = 1): HostCandidate {
  return {
    metadata: {
      pid: 100,
      socketPath: `/tmp/${instanceId}.sock`,
      hostVersion: '0.2.0',
      protocolVersion: '2.0.0',
      startedAt,
      extension: { instanceId, extensionVersion: '1.4.0', browser: { brands } }
    }
  }
}

const chrome = candidate('3f2a9c10-chrome', ['Chromium', 'Google Chrome', 'Not=A?Brand'])
const edge = candidate('7b1e44d2-edge', ['Not A(Brand', 'Microsoft Edge', 'Chromium'])

describe('selectHost 选择目标浏览器', () => {
  it('没有 host 时报 -32063', () => {
    expect(() => selectHost([])).toThrow(expect.objectContaining({ code: -32063 }))
  })

  it('未指定目标且只有一个 host 时直接使用', () => {
    expect(selectHost([edge])).toBe(edge)
  })

  it('未指定目标且有多个 host 时报 -32064，并列出各候选的品牌与 instanceId', () => {
    let error: any
    try {
      selectHost([chrome, edge])
    } catch (err) {
      error = err
    }
    expect(error.code).toBe(-32064)
    expect(error.message).toContain('Google Chrome（instanceId: 3f2a9c10-chrome')
    expect(error.message).toContain('Microsoft Edge（instanceId: 7b1e44d2-edge')
  })

  it('按品牌（不区分大小写，忽略 Chromium）或 instanceId 前缀匹配目标', () => {
    expect(selectHost([chrome, edge], 'edge')).toBe(edge)
    expect(selectHost([chrome, edge], 'Chrome')).toBe(chrome)
    expect(selectHost([chrome, edge], '3f2a')).toBe(chrome)
  })

  it('指定的目标不存在时报 -32065，不改选其他浏览器', () => {
    expect(() => selectHost([chrome, edge], 'firefox')).toThrow(expect.objectContaining({ code: -32065 }))
    expect(() => selectHost([chrome], 'edge')).toThrow(expect.objectContaining({ code: -32065 }))
  })
})

describe('discoverHosts 发现运行中的 host', () => {
  // Windows 没有对应的权限位，命名管道沿用系统默认权限
  describe.skipIf(isWindows)('按 POSIX 权限位校验', () => {
    it('运行目录权限宽于 0700 时拒绝连接', async () => {
      const runDir = makeRunDir()
      await startReadyHost(runDir)
      fs.chmodSync(runDir, 0o755)
      await expect(discoverHosts({ runDir })).rejects.toThrow(/权限不安全/)
    })

    it('跳过权限宽于 0600 的 socket', async () => {
      const runDir = makeRunDir()
      await startReadyHost(runDir)
      const [found] = await discoverHosts({ runDir })
      fs.chmodSync(found.metadata.socketPath, 0o666)
      expect(await discoverHosts({ runDir })).toEqual([])
    })

    it('复现：权限为 0700 的 socket 被当成可信（只检查组与其他用户的位）；Spec 要求不宽于 0600，应跳过', async () => {
      const runDir = makeRunDir()
      await startReadyHost(runDir)
      const [found] = await discoverHosts({ runDir })
      fs.chmodSync(found.metadata.socketPath, 0o700)
      expect(await discoverHosts({ runDir })).toEqual([])
    })

    it('复现：socket 拒绝当前进程连接（Agent 沙箱拦截时为 EPERM/EACCES）时报 -32066 并写明运行目录，而不是 -32063', async () => {
      const runDir = makeRunDir()
      await startReadyHost(runDir)
      const [found] = await discoverHosts({ runDir })
      fs.chmodSync(found.metadata.socketPath, 0o400)
      const error = await discoverHosts({ runDir }).catch((err) => err)
      expect(error.code).toBe(-32066)
      expect(error.message).toContain(runDir)
    })
  })

  it('复现：Linux / WSL2 上也让用户把运行目录加进 allowUnixSockets，而该列表只在 macOS 生效；应改为请用户批准在沙箱外执行', () => {
    const linux = accessDeniedTip('/home/u/.robot-wxt/run', 'linux')
    expect(linux).toContain('/home/u/.robot-wxt/run')
    expect(linux).not.toContain('allowUnixSockets')
    expect(linux).toContain('沙箱外')
    expect(linux).toContain('sandbox_workspace_write.network_access')

    const windows = accessDeniedTip('C:\\Users\\u\\run', 'win32')
    expect(windows).toContain('命名管道')
    expect(windows).not.toContain('socket')

    const mac = accessDeniedTip('/Users/u/.robot-wxt/run', 'darwin')
    expect(mac).toContain('sandbox.network.allowUnixSockets')
    expect(mac).toContain('/Users/u/.robot-wxt/run')
  })

  it('跳过元数据仍在但进程已退出的 host', async () => {
    const runDir = makeRunDir()
    const { id } = await startReadyHost(runDir)
    const file = `${runDir}/${id}.json`
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), pid: 99999999 }))
    expect(await discoverHosts({ runDir })).toEqual([])
  })

  it('同一扩展实例有两个 host 时只保留最新启动的', async () => {
    const runDir = makeRunDir()
    await startReadyHost(runDir, {}, { instanceId: 'same' })
    await new Promise((r) => setTimeout(r, 5))
    const { id: newer } = await startReadyHost(runDir, {}, { instanceId: 'same' })
    await startReadyHost(runDir, {}, { instanceId: 'other' })

    const hosts = await discoverHosts({ runDir })
    expect(hosts.map((host) => host.metadata.extension.instanceId).sort()).toEqual(['other', 'same'])
    const same = hosts.find((host) => host.metadata.extension.instanceId === 'same')!
    expect(same.metadata).toEqual(JSON.parse(fs.readFileSync(`${runDir}/${newer}.json`, 'utf8')))
  })

  it('运行目录不存在时返回空列表', async () => {
    expect(await discoverHosts({ runDir: `${makeRunDir()}-missing` })).toEqual([])
  })
})
