/**
 * 旧版（0.1.x，WebSocket + Token）CLI 留在本机的守护进程与文件：只检测并给出提示，不结束进程、不删除文件。
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { installStatePath, robotWxtHome } from './paths.js'
import { isProcessAlive } from './process-util.js'

/** 旧版扩展的面板没有「复制安装命令」，只能升级扩展或继续使用 0.1.x 的 CLI */
export const LEGACY_EXTENSION_TIP =
  '面板上没有「复制安装命令」时，扩展是旧版本：请升级扩展，或把命令与 MCP 配置中的 CLI 改为 @opentiny/webmcp-cli@0.1。'

function legacyTokenFile(): string {
  return path.join(robotWxtHome(), 'bridge-token')
}

/** 只用过旧版 CLI：有它保存的 Token，且没有安装过本机组件 */
export function isLegacyOnly(): boolean {
  return fs.existsSync(legacyTokenFile()) && !fs.existsSync(installStatePath())
}

/** 进程的命令行；取不到时返回空串 */
function processCommand(pid: number): string {
  try {
    if (process.platform === 'win32') {
      const query = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`
      return execFileSync('powershell.exe', ['-NoProfile', '-Command', query], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15_000,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
    }
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

/** 旧版残留的清理提示，每项一行；没有残留时为空 */
export function describeLegacyResidue(): string[] {
  const lines: string[] = []
  const pidFile = path.join(robotWxtHome(), 'daemon.pid')
  let pid = NaN
  try {
    pid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10)
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code !== 'ENOENT') lines.push(`旧版守护进程的 PID 文件无法读取（${code}）：${pidFile}`)
  }
  if (isProcessAlive(pid)) {
    // PID 文件可能在重启后残留，PID 已被其他进程复用：按命令行确认是旧守护进程才建议结束
    const command = processCommand(pid)
    const stop = process.platform === 'win32' ? `taskkill /PID ${pid} /F` : `kill ${pid}`
    if (/--mode wxt (daemon|server)\b/.test(command)) {
      lines.push(`旧版 WebSocket 守护进程仍在运行（PID ${pid}），已不再使用，可执行 ${stop} 停止`)
    } else if (!command) {
      lines.push(`旧版守护进程的 PID 文件存在，但无法读取 PID ${pid} 的命令行，不能确认它是否为守护进程：${pidFile}`)
    } else {
      lines.push(`旧版守护进程的 PID 文件已过期（PID ${pid} 不是守护进程），可删除 ${pidFile}`)
    }
  }
  if (fs.existsSync(legacyTokenFile())) {
    lines.push(
      `旧版 Token 文件已不再使用，可删除 ${legacyTokenFile()}；Agent 的 MCP 配置若从旧版扩展复制，请在扩展面板重新复制`
    )
  }
  return lines
}
