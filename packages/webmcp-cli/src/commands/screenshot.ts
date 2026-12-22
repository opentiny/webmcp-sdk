/**
 * WXT 模式 `screenshot [--tab <id>] [--out <file>]`：截取本会话一个 Tab 的可见视口并写成 JPEG 文件。
 * 契约见 specs/REQ-20261215-wxt-screenshot §3。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { WxtBrowserAdapter } from '../adapters/wxt-adapter.js'
import { BridgeError } from '../bridge/host-client.js'
import { BRIDGE_ERROR_CODE } from '../bridge/protocol.js'

export interface ScreenshotCommandEnv {
  /** `--out` 相对路径的基准目录，默认 process.cwd() */
  cwd?: string
  /** 默认输出目录的父目录，默认 os.tmpdir() */
  tmpDir?: string
}

interface ScreenshotArgs {
  tabId?: number
  out?: string
}

function invalidParams(message: string): BridgeError {
  return new BridgeError(BRIDGE_ERROR_CODE.INVALID_PARAMS, message)
}

/** `--tab` 只接受正整数：非法值若当成未指定，截图会落到目标 Tab；`--out` 的值不能是下一个选项 */
function parseArgs(args: string[]): ScreenshotArgs {
  const parsed: ScreenshotArgs = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const value = args[i + 1]
    if (arg === '--tab') {
      const tabId = Number(value)
      if (value === undefined || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(tabId)) {
        throw invalidParams(`--tab 需要正整数 Tab ID，收到: ${value ?? '（缺值）'}`)
      }
      parsed.tabId = tabId
      i++
    } else if (arg === '--out') {
      if (value === undefined || value === '' || value.startsWith('-')) {
        throw invalidParams('--out 需要文件路径（以 - 开头的文件名写成 ./-name）')
      }
      parsed.out = value
      i++
    } else {
      throw invalidParams(`screenshot 不支持参数: ${arg}`)
    }
  }
  return parsed
}

/** 系统临时目录可能多用户共享：已存在的目录必须是当前用户的真实目录且权限不宽于 0700 */
function defaultOutputPath(tmpDir: string): string {
  const dir = path.resolve(tmpDir, 'webmcp-cli')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(dir)
  const ownedByOther = typeof process.getuid === 'function' && stat.uid !== process.getuid()
  if (!stat.isDirectory() || ownedByOther || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
    throw new Error(`截图目录 ${dir} 不是当前用户独占的目录（要求非符号链接、权限 0700），请删除后重试或用 --out 指定路径`)
  }
  return path.join(dir, `screenshot-${Date.now()}-${randomUUID().slice(0, 8)}.jpg`)
}

/** `wx` 在路径已存在时失败，且不跟随符号链接 */
function writeNewFile(filePath: string, data: Buffer): void {
  try {
    fs.writeFileSync(filePath, data, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`输出文件已存在，不覆盖: ${filePath}`)
    }
    throw error
  }
}

export async function screenshotCommand(
  adapter: Pick<WxtBrowserAdapter, 'screenshot'>,
  args: string[],
  env: ScreenshotCommandEnv = {}
): Promise<{ filePath: string; receipt: Record<string, unknown> }> {
  const { tabId, out } = parseArgs(args)
  const result = await adapter.screenshot(tabId)
  if (result.status !== 'captured') {
    throw new Error(`截图失败（${result.code}）：${result.message}`)
  }
  const filePath = out ? path.resolve(env.cwd ?? process.cwd(), out) : defaultOutputPath(env.tmpDir ?? os.tmpdir())
  writeNewFile(filePath, Buffer.from(result.image.data, 'base64'))
  return { filePath, receipt: result.receipt }
}
