/**
 * 本机可用的 shell：查找、上报给扩展，以及按请求指定的 shell 启动命令。
 */

import fs from 'node:fs'
import path from 'node:path'
import { windowsSystemExe } from './process-util.js'
import { BashInvalidParamsError } from './workspace-manager.js'

/** system/bash 的 shell 参数。名称即可执行程序，语法差异由调用方按名称判断 */
export type HostShell = 'bash' | 'pwsh' | 'powershell'

function windowsPathDirs(): string[] {
  return (process.env.PATH || '').split(path.delimiter).filter(Boolean)
}

/** WSL 的启动器也叫 bash.exe（系统目录与 WindowsApps 下），用它执行命令会进入 Linux 环境，未安装发行版时只返回提示 */
function isWslLauncherDir(dir: string): boolean {
  const normalized = path.resolve(dir).toLowerCase()
  const systemRoot = path.resolve(process.env.SystemRoot || 'C:\\Windows').toLowerCase()
  return normalized.startsWith(systemRoot + path.sep) || path.basename(normalized) === 'windowsapps'
}

/** 依次查找：PATH 中 git.exe 所在的 Git for Windows、常见安装目录、PATH 中其他非 WSL 的 bash.exe（MSYS2 等） */
export function findWindowsBash(): string | null {
  const pathDirs = windowsPathDirs()
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  // Git for Windows 默认只把 Git\cmd 加入 PATH，bash.exe 在同级的 bin 下；mingw64\bin 里也有 git.exe
  const gitRoots = pathDirs
    .filter((dir) => fs.existsSync(path.join(dir, 'git.exe')))
    .flatMap((dir) => [path.dirname(dir), path.dirname(path.dirname(dir))])
  gitRoots.push(
    path.join(programFiles, 'Git'),
    path.join(process.env.ProgramW6432 || programFiles, 'Git'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git')
  )
  if (process.env.LOCALAPPDATA) gitRoots.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Git'))

  const candidates = [
    ...gitRoots.flatMap((root) => [path.join(root, 'bin', 'bash.exe'), path.join(root, 'usr', 'bin', 'bash.exe')]),
    ...pathDirs.filter((dir) => !isWslLauncherDir(dir)).map((dir) => path.join(dir, 'bash.exe'))
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null
}

function findPwsh(): string | null {
  const programFiles = process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files'
  const candidates = [
    ...windowsPathDirs().map((dir) => path.join(dir, 'pwsh.exe')),
    path.join(programFiles, 'PowerShell', '7', 'pwsh.exe')
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null
}

function findWindowsPowerShell(): string | null {
  const file = windowsSystemExe(path.join('WindowsPowerShell', 'v1.0', 'powershell.exe'))
  return fs.existsSync(file) ? file : null
}

function findHostShell(shell: string): string | null {
  if (process.platform !== 'win32') return shell === 'bash' ? resolveShell() : null
  if (shell === 'bash') return findWindowsBash()
  if (shell === 'pwsh') return findPwsh()
  if (shell === 'powershell') return findWindowsPowerShell()
  return null
}

/** 当前可用的 shell，随 hello_ok 上报。每次重新查找：host 运行期间用户可能安装 Git 或 PowerShell */
export function listHostShells(): HostShell[] {
  return (['bash', 'pwsh', 'powershell'] as const).filter((shell) => findHostShell(shell) !== null)
}

/**
 * 交互终端使用的 shell：
 * - POSIX (macOS/Linux): 优先读取 process.env.SHELL，兜底 /bin/bash
 * - Windows: 优先 bash.exe（见 findWindowsBash），没有时用 powershell.exe
 */
export function resolveShell(platform: string = process.platform): string {
  if (platform !== 'win32') return process.env.SHELL || '/bin/bash'
  return findWindowsBash() ?? 'powershell.exe'
}

/** 以 using、param 或 param 的特性（如 [CmdletBinding()]）开头的命令，前面可以有空白与注释：PowerShell 要求它们位于脚本最前面 */
const LEADING_DECLARATION = /^(?:\s|#[^\r\n]*(?:[\r\n]|$)|<#(?:(?!#>)[\s\S])*#>)*(?:(?:using|param)\b|\[[\w.]+\()/i

/** PowerShell 把弯单引号也当作单引号，重复一次表示字面值 */
function quotePowerShell(text: string): string {
  return `'${text.replace(/['\u2018-\u201B]/g, '$&$&')}'`
}

/**
 * 输出经管道读取，两种 PowerShell 默认按系统代码页写出，中文会变成乱码；精简语言模式下不能设置，忽略错误。
 * -Command 只以 0 或 1 退出，因此在最后一条语句失败时另外传出最近一次外部程序的非零退出码。
 * 开头是声明的命令用 Invoke-Expression 单独解析（精简语言模式下不能调用 [scriptblock]::Create）；
 * 其他命令直接拼接，单独解析时「语句失败后 return」会跳过退出码判断而返回 0。
 */
function buildPowerShellScript(command: string): string {
  const body = `${command}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }`
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    'try { [Console]::OutputEncoding = $OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch {}',
    LEADING_DECLARATION.test(command) ? `Invoke-Expression ${quotePowerShell(body)}` : body
  ].join('\n')
}

/**
 * 按请求指定的 shell 生成启动参数，缺省为 bash。
 * 指定的 shell 不可用时报错，不换用其他 shell：命令与扩展的风险判断都按指定 shell 的语法，
 * 同一段文本在另一种 shell 中含义不同（如 `echo (Remove-Item src)` 在 bash 中是语法错误，在 PowerShell 中会执行删除）。
 */
export function resolveShellInvocation(shell: unknown, command: string): { file: string; args: string[] } {
  const name = shell === undefined ? 'bash' : shell
  const file = typeof name === 'string' ? findHostShell(name) : null
  if (!file) {
    throw new BashInvalidParamsError(
      `命令未执行：shell ${JSON.stringify(name)} 不可用。这台电脑可用的 shell：${listHostShells().join('、') || '无'}`
    )
  }
  if (name === 'bash') return { file, args: ['-c', command] }
  return { file, args: ['-NoProfile', '-NonInteractive', '-Command', buildPowerShellScript(command)] }
}
