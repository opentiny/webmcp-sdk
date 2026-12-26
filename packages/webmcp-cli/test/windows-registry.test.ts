import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseExportedDefault, userRegistry } from '../src/bridge/windows-registry.js'
import { isWindows } from './helpers/platform.js'

type RegResult = { status: number | null; stdout?: Buffer; error?: Error }
/** 替换 reg.exe 的执行结果；返回 undefined 时执行真实命令 */
const fake = vi.hoisted(() => ({ reg: undefined as ((args: string[]) => RegResult | undefined) | undefined }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawnSync: (file: string, args: string[], options: object) =>
      fake.reg?.(args) ?? actual.spawnSync(file, args, options)
  }
})

afterEach(() => {
  fake.reg = undefined
})

describe('parseExportedDefault', () => {
  it('取第一个键的默认值并还原转义，不取其他值与子键的默认值', () => {
    const text = [
      'Windows Registry Editor Version 5.00',
      '',
      '[HKEY_CURRENT_USER\\Software\\Demo]',
      '"Other"="x"',
      '@="C:\\\\Users\\\\张三\\\\a \\"b\\".json"',
      '',
      '[HKEY_CURRENT_USER\\Software\\Demo\\Sub]',
      '@="sub"',
      ''
    ].join('\r\n')
    expect(parseExportedDefault(text)).toBe('C:\\Users\\张三\\a "b".json')
    expect(parseExportedDefault(text.replace(/^@="C:.*$/m, '\r'))).toBeNull()
  })
})

describe('userRegistry 读取失败', () => {
  const HOSTS = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts'
  const KEY = `${HOSTS}\\com.opentiny.robot_wxt`
  const failed: RegResult = { status: 1 }
  /** reg query 的输出：值在前并缩进，子键为完整路径 */
  const listing = (...subkeys: string[]): RegResult => ({
    status: 0,
    stdout: Buffer.from(['', '    (Default)    REG_SZ    x', '', ...subkeys, ''].join('\r\n'))
  })
  /** queries 中没有的键查询失败 */
  const stubReg = (exported: RegResult, queries: Record<string, RegResult>) => {
    fake.reg = ([command, key]) => (command === 'export' ? exported : (queries[key] ?? failed))
  }

  it('复现：键存在但导出失败时被当作未登记，安装会丢失其中的授权；应报错', () => {
    stubReg(failed, {
      [HOSTS]: listing('HKEY_CURRENT_USER\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.opentiny.robot_wxt')
    })
    expect(() => userRegistry.read(KEY)).toThrow(KEY)
  })

  it('上级键存在但无法列出时报错', () => {
    stubReg(failed, {
      'HKCU\\Software\\Google\\Chrome': listing('HKEY_CURRENT_USER\\Software\\Google\\Chrome\\NativeMessagingHosts')
    })
    expect(() => userRegistry.read(KEY)).toThrow(HOSTS)
  })

  it('上级键中没有该键，或上级键也不存在时返回 null', () => {
    stubReg(failed, {
      [HOSTS]: listing('HKEY_CURRENT_USER\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.other')
    })
    expect(userRegistry.read(KEY)).toBeNull()
    stubReg(failed, { 'HKCU\\Software': listing('HKEY_CURRENT_USER\\Software\\Microsoft') })
    expect(userRegistry.read(KEY)).toBeNull()
  })

  it('reg.exe 超时或被禁用时报错', () => {
    stubReg({ status: null, error: new Error('ETIMEDOUT') }, { HKCU: listing() })
    expect(() => userRegistry.read(KEY)).toThrow('ETIMEDOUT')
    stubReg(failed, {})
    expect(() => userRegistry.read(KEY)).toThrow('reg.exe')
  })
})

describe.runIf(isWindows)('userRegistry 读写真实注册表', () => {
  it('写入的中文与特殊字符路径能原样读回；键不存在时返回 null', () => {
    const key = `HKCU\\Software\\webmcp-cli-test-${randomBytes(6).toString('hex')}`
    const value = "C:\\Users\\张三 & (100%)! ^'x\\.robot-wxt\\host\\com.opentiny.robot_wxt.json"
    try {
      expect(userRegistry.read(key)).toBeNull()
      userRegistry.write(key, value)
      expect(userRegistry.read(key)).toBe(value)
      userRegistry.write(key, 'C:\\second.json')
      expect(userRegistry.read(key)).toBe('C:\\second.json')
    } finally {
      spawnSync('reg.exe', ['delete', key, '/f'], { windowsHide: true })
    }
  })

  it('键存在但导出失败时，按 reg query 的真实输出识别并报错', () => {
    const key = `HKCU\\Software\\webmcp-cli-test-${randomBytes(6).toString('hex')}`
    try {
      userRegistry.write(key, 'C:\\first.json')
      fake.reg = ([command]) => (command === 'export' ? { status: 1 } : undefined)
      expect(() => userRegistry.read(key)).toThrow(key)
      expect(userRegistry.read(`${key}-missing`)).toBeNull()
    } finally {
      fake.reg = undefined
      spawnSync('reg.exe', ['delete', key, '/f'], { windowsHide: true })
    }
  })

  it('注册表拒绝写入时报错并写明键名', () => {
    expect(() => userRegistry.write('HKCU\\', 'x')).toThrow(/HKCU/)
  })
})
