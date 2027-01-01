import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { constants } from 'node:os'
import type { IPty } from 'node-pty'
import { resolveShell } from './host-shells.js'
import { windowsSystemExe } from './process-util.js'

export interface HostPtyExit {
  exitCode: number | null
  signal: string | null
}

export interface HostPty {
  write(data: string): void
  resize(cols: number, rows: number): void
  /** @returns false 表示终止失败且进程可能仍存活；已退出视为成功 */
  kill(): boolean
  pause(): void
  resume(): void
  onData(cb: (data: string) => void): void
  onExit(cb: (info: HostPtyExit) => void): void
}

export interface SpawnHostPtyOptions {
  cwd: string
  cols: number
  rows: number
  shell?: string
  /** 可选直接启动命令（如 claude / codex），不经过交互式 shell 历史 */
  command?: string
  /** 配合 command 使用的参数数组 */
  args?: string[]
  /** 注入 PTY 的额外环境变量 */
  env?: Record<string, string>
}

/** POSIX 用登录式交互 shell：浏览器启动的 host 环境很少，登录 shell 会读取 profile 补齐 PATH 等变量 */
function interactiveArgs(shell: string): string[] {
  if (process.platform !== 'win32') return ['-il']
  const base = path.basename(shell).toLowerCase()
  if (base === 'powershell.exe' || base === 'pwsh.exe') return ['-NoLogo']
  if (base === 'cmd.exe') return []
  return ['-i']
}

function ptyEnvironment(extraEnv?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (typeof value === 'string') env[key] = value
    }
  }
  env.TERM = 'xterm-256color'
  return env
}

const SHELL_META_RE = /[|&;<>()$`\\"'\n\r]/

/** 解析实际 spawn 的可执行文件与参数：支持无 command 的交互式 shell 以及带 command/args 的直接启动 */
export function resolvePtySpawnTarget(options: SpawnHostPtyOptions): { file: string; args: string[] } {
  const shell = resolveSpawnFile(options.shell || resolveShell())
  const rawCommand = options.command?.trim()
  if (!rawCommand) {
    return { file: shell, args: interactiveArgs(shell) }
  }
  if (Array.isArray(options.args)) {
    return { file: resolveSpawnFile(rawCommand), args: options.args.map(String) }
  }
  if (!SHELL_META_RE.test(rawCommand)) {
    const parts = rawCommand.split(/\s+/).filter(Boolean)
    const [bin, ...rest] = parts
    if (bin) return { file: resolveSpawnFile(bin), args: rest }
  }
  if (process.platform === 'win32') {
    const base = path.basename(shell).toLowerCase()
    if (base === 'cmd.exe') return { file: shell, args: ['/c', rawCommand] }
    return { file: shell, args: ['-NoLogo', '-Command', rawCommand] }
  }
  return { file: shell, args: ['-ilc', rawCommand] }
}

/** node-pty 1.1.0 解析不到 PATH 最后一项里的 powershell.exe，因此这里先解析成绝对路径。 */
export function resolveSpawnFile(shell: string, pathEnv = process.env.PATH || ''): string {
  if (!shell || path.isAbsolute(shell)) return shell
  const names =
    process.platform === 'win32' && !shell.toLowerCase().endsWith('.exe') ? [shell, `${shell}.exe`] : [shell]
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    for (const name of names) {
      const candidate = path.join(dir, name)
      try {
        if (existsSync(candidate)) return candidate
      } catch {
        // 忽略无法访问的目录
      }
    }
  }
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    const fallbacks = [
      path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      path.join(systemRoot, 'Sysnative', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    ]
    for (const candidate of fallbacks) {
      try {
        if (existsSync(candidate)) return candidate
      } catch {
        // 忽略
      }
    }
  }
  return shell
}

export function describeSpawnHelperChmodError(helper: string, code: string | undefined): string | null {
  if (code !== 'EPERM' && code !== 'EACCES') return null
  return `spawn-helper 无法设置为可执行（${helper}）。当前用户没有权限修改该文件。请用安装时的用户重新安装 @opentiny/webmcp-cli，或对该文件执行 chmod 755。`
}

function loadNodePty(): typeof import('node-pty') {
  try {
    return createRequire(import.meta.url)('node-pty') as typeof import('node-pty')
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`交互终端不可用：未能加载 node-pty（${detail}）。其余桥接命令仍可使用。`)
  }
}

function spawnHelperPath(): string | null {
  try {
    const pkgJson = createRequire(import.meta.url).resolve('node-pty/package.json')
    return path.join(path.dirname(pkgJson), 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper')
  } catch {
    return null
  }
}

function ensureSpawnHelper(): string | null {
  if (process.platform === 'win32') return null
  const helper = spawnHelperPath()
  if (!helper || !existsSync(helper)) return null
  try {
    chmodSync(helper, 0o755)
    return null
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : undefined
    return describeSpawnHelperChmodError(helper, code)
  }
}

function signalName(code: number | undefined): string | null {
  if (!code) return null
  for (const [name, value] of Object.entries(constants.signals)) {
    if (value === code) return name
  }
  return String(code)
}

function descendantPids(rootPid: number): number[] {
  const result = spawnSync('ps', ['-ax', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 3000 })
  if (result.status !== 0 || !result.stdout) return []
  const children = new Map<number, number[]>()
  for (const line of result.stdout.split('\n')) {
    const [pidText, ppidText] = line.trim().split(/\s+/)
    const pid = Number(pidText)
    const ppid = Number(ppidText)
    if (!pid || !ppid) continue
    const list = children.get(ppid)
    if (list) list.push(pid)
    else children.set(ppid, [pid])
  }
  const out: number[] = []
  const walk = (pid: number) => {
    for (const child of children.get(pid) || []) {
      walk(child)
      out.push(child)
    }
  }
  walk(rootPid)
  return out
}

function isNoSuchProcessError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as NodeJS.ErrnoException).code === 'ESRCH')
}

function isPidAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * node-pty 关闭 Windows 终端时，要附加到 shell 的控制台查询进程列表并逐个结束；shell 已结束时查询失败，
 * 5 秒后仍按 shell 的 PID 结束进程，而该 PID 可能已被其他进程复用。taskkill 已结束进程树，不需要这一步。
 */
function skipConsoleProcessKill(term: object): void {
  const agent = (term as { _agent?: { _getConsoleProcessList?: () => Promise<number[]> } })._agent
  if (agent?._getConsoleProcessList) agent._getConsoleProcessList = () => Promise.resolve([])
}

/** 终止 PTY 会话。已退出视为成功；其它失败且进程仍存活时返回 false。 */
export function killPtySession(term: Pick<IPty, 'pid' | 'kill'>): boolean {
  const pid = term.pid
  let shellKillFailed = false
  if (pid && pid > 0) {
    if (process.platform === 'win32') {
      try {
        const result = spawnSync(windowsSystemExe('taskkill.exe'), ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 3000
        })
        // 128：进程不存在；其它非零且进程仍在则视为失败
        if (result.error || (result.status !== 0 && result.status !== 128 && isPidAlive(pid))) {
          shellKillFailed = true
        }
      } catch {
        if (isPidAlive(pid)) shellKillFailed = true
      }
    } else {
      // 前台作业会另起进程组，并且可能忽略 SIGHUP。先记下子孙再 SIGKILL。
      for (const victim of descendantPids(pid)) {
        try {
          process.kill(victim, 'SIGKILL')
        } catch {
          // 子孙进程尽力清理
        }
      }
      try {
        process.kill(pid, 'SIGKILL')
      } catch (err) {
        if (!isNoSuchProcessError(err)) shellKillFailed = true
      }
    }
  }
  // Windows 上不能提前到 taskkill 之前：断开时 host 关闭终端后立即退出，提前调用会让 host 进程残留
  try {
    // Windows 版 node-pty 不接受信号参数，终端未就绪时会延后抛错，下面的 catch 捕获不到，host 会随之退出
    if (process.platform === 'win32') {
      if (!shellKillFailed) skipConsoleProcessKill(term)
      term.kill()
    } else term.kill('SIGHUP')
  } catch {
    // node-pty 侧可能已退出
  }
  if (shellKillFailed && pid && pid > 0 && isPidAlive(pid)) return false
  return true
}

export function spawnHostPty(options: SpawnHostPtyOptions): HostPty {
  const pty = loadNodePty()
  const helperError = ensureSpawnHelper()
  const target = resolvePtySpawnTarget(options)
  const pending: string[] = []
  let dataCb: ((data: string) => void) | null = null
  let exitCb: ((info: HostPtyExit) => void) | null = null
  let pendingExit: HostPtyExit | null = null
  let settled = false
  let term: IPty | null = null

  const emitData = (data: string) => {
    if (!data) return
    if (dataCb) dataCb(data)
    else pending.push(data)
  }

  const finish = (info: HostPtyExit) => {
    if (settled) return
    settled = true
    if (exitCb) exitCb(info)
    else pendingExit = info
  }

  try {
    term = pty.spawn(target.file, target.args, {
      name: 'xterm-256color',
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env: ptyEnvironment(options.env)
    })
    term.onData((data) => emitData(data))
    term.onExit((event) => {
      finish({ exitCode: event.exitCode, signal: signalName(event.signal) })
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const detail = helperError ? `${helperError} ${message}` : message
    // open() 返回后，JSON-RPC 响应在微任务里发出。失败通知放到下一轮，避免客户端先收到未知 sessionId 的帧。
    setImmediate(() => {
      emitData(`\r\n[终端启动失败] ${detail}\r\n`)
      finish({ exitCode: null, signal: null })
    })
  }

  return {
    write(data: string) {
      try {
        term?.write(data)
      } catch {
        // 进程已退出
      }
    },
    resize(cols: number, rows: number) {
      try {
        term?.resize(cols, rows)
      } catch {
        // 进程已退出
      }
    },
    kill() {
      if (!term) return true
      return killPtySession(term)
    },
    pause() {
      try {
        term?.pause()
      } catch {
        // 进程已退出
      }
    },
    resume() {
      try {
        term?.resume()
      } catch {
        // 进程已退出
      }
    },
    onData(cb) {
      dataCb = cb
      for (const chunk of pending) cb(chunk)
      pending.length = 0
    },
    onExit(cb) {
      exitCb = cb
      if (pendingExit) cb(pendingExit)
    }
  }
}
