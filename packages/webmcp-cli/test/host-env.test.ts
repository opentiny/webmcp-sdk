import { afterEach, describe, expect, it } from 'vitest'
import { applyEnvSnapshot, captureEnvSnapshot } from '../src/bridge/host-env.js'
import { isWindows, stubPlatform } from './helpers/platform.js'

describe('Windows 的环境变量名不区分大小写', () => {
  let restore: () => void = () => {}
  afterEach(() => restore())

  it('复现：变量名是 Path 时快照里没有 PATH，经扩展执行的命令找不到终端里可用的工具；应保存为 PATH', () => {
    restore = stubPlatform('win32')
    expect(captureEnvSnapshot({ Path: 'C:\\tools', Lang: 'zh_CN.UTF-8', Other: 'x' }).env).toEqual({
      PATH: 'C:\\tools',
      LANG: 'zh_CN.UTF-8'
    })
  })

  it('其他平台上 Path 与 PATH 是两个变量，只保存 PATH', () => {
    restore = stubPlatform('linux')
    expect(captureEnvSnapshot({ Path: 'C:\\tools', PATH: '/usr/bin' }).env).toEqual({ PATH: '/usr/bin' })
  })

  it.runIf(isWindows)('写回 host 自身环境后只有一个 PATH 变量', () => {
    const original = process.env.PATH
    try {
      applyEnvSnapshot({ savedAt: '', env: { PATH: 'C:\\from-snapshot' } })
      expect(Object.keys(process.env).filter((key) => /^path$/i.test(key))).toHaveLength(1)
      expect(process.env.Path).toBe('C:\\from-snapshot')
    } finally {
      process.env.PATH = original
    }
  })
})
