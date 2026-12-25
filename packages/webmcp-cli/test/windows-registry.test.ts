import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { parseExportedDefault, userRegistry } from '../src/bridge/windows-registry.js'
import { isWindows } from './helpers/platform.js'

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

  it('注册表拒绝写入时报错并写明键名', () => {
    expect(() => userRegistry.write('HKCU\\', 'x')).toThrow(/HKCU/)
  })
})
