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
  /** 键不存在或没有字符串默认值时返回 null；注册表工具不可用时抛错 */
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

export const userRegistry: WindowsRegistry = {
  read(key) {
    // reg query 按控制台代码页输出，中文路径会变成乱码；reg export 固定写 UTF-16
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webmcp-reg-'))
    try {
      const file = path.join(dir, 'export.reg')
      if (reg(['export', key, file, '/y']).status === 0) return parseExportedDefault(fs.readFileSync(file, 'utf16le'))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
    // 键不存在与 reg.exe 被禁用的退出码相同，用必定存在的根键区分
    const probe = reg(['query', 'HKCU'])
    if (probe.status !== 0) {
      throw new Error(`无法读取注册表（${describeFailure(probe)}），系统策略可能禁用了 reg.exe`)
    }
    return null
  },
  write(key, value) {
    const result = reg(['add', key, '/ve', '/t', 'REG_SZ', '/d', value, '/f'])
    if (result.status !== 0) throw new Error(`写入注册表 ${key} 失败（${describeFailure(result)}）`)
  }
}
