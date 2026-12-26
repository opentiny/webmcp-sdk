/**
 * 用 reg.exe 读写当前用户注册表键的默认值。浏览器在 Windows 上按这些值查找 Native Messaging 清单。
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { windowsSystemExe } from './process-util.js'

const REG_TIMEOUT_MS = 10_000

export interface WindowsRegistry {
  /** 键不存在或没有字符串默认值时返回 null；不能确认键不存在时抛错 */
  read(key: string): string | null
  write(key: string, value: string): void
}

function reg(args: string[]) {
  return spawnSync(windowsSystemExe('reg.exe'), args, { windowsHide: true, timeout: REG_TIMEOUT_MS })
}

function describeFailure(result: ReturnType<typeof reg>): string {
  return result.error ? result.error.message : `退出码 ${result.status}`
}

/** 取 `reg export` 结果中第一个键的默认值（`@="..."`，反斜杠与双引号带转义） */
export function parseExportedDefault(text: string): string | null {
  const [, section = ''] = text.split(/^\[.*\]\r?$/m)
  const match = /^@="((?:[^"\\]|\\.)*)"\r?$/m.exec(section)
  return match ? match[1].replace(/\\(.)/g, '$1') : null
}

/**
 * 导出失败后确认键确实不存在，否则抛错。键不存在、无权访问与 reg.exe 被禁用时退出码相同，提示文字随系统语言变化，
 * 因此在上级键的子键列表中查找；上级键也无法列出时，先确认上级键不存在。
 */
function assertKeyAbsent(key: string): void {
  const separator = key.lastIndexOf('\\')
  if (separator === -1) throw new Error('无法读取注册表，系统策略可能禁用了 reg.exe')
  const parent = key.slice(0, separator)
  const listing = reg(['query', parent])
  if (listing.error) throw new Error(`无法读取注册表 ${parent}（${describeFailure(listing)}）`)
  if (listing.status !== 0) return assertKeyAbsent(parent)
  const fullName = key.replace(/^HKCU/, 'HKEY_CURRENT_USER').toLowerCase()
  const subkeys = listing.stdout.toString().split('\n')
  if (subkeys.some((line) => line.trimEnd().toLowerCase() === fullName)) throw new Error(`无法读取注册表 ${key}`)
}

export const userRegistry: WindowsRegistry = {
  read(key) {
    // reg query 按控制台代码页输出，中文路径会变成乱码；reg export 固定写 UTF-16
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webmcp-reg-'))
    try {
      const file = path.join(dir, 'export.reg')
      const exported = reg(['export', key, file, '/y'])
      if (exported.status === 0) return parseExportedDefault(fs.readFileSync(file, 'utf16le'))
      if (exported.error) throw new Error(`无法读取注册表 ${key}（${describeFailure(exported)}）`)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
    assertKeyAbsent(key)
    return null
  },
  write(key, value) {
    const result = reg(['add', key, '/ve', '/t', 'REG_SZ', '/d', value, '/f'])
    if (result.status !== 0) throw new Error(`写入注册表 ${key} 失败（${describeFailure(result)}）`)
  }
}
