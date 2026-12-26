import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isProcessAlive } from '../src/bridge/process-util.js'
import { isWindows, stubPlatform } from './helpers/platform.js'
import {
  describeSpawnHelperChmodError,
  killPtySession,
  resolveSpawnFile,
  spawnHostPty
} from '../src/bridge/pty-backend.js'

describe.skipIf(isWindows)('spawnHostPty', () => {
  it('把输入送进交互式 shell，并把输出读回来', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'host-pty-'))
    const pty = spawnHostPty({ cwd, cols: 80, rows: 24, shell: '/bin/bash' })
    let output = ''
    let exitInfo: { exitCode: number | null; signal: string | null } | null = null
    pty.onData((data) => {
      output += data
    })
    pty.onExit((info) => {
      exitInfo = info
    })

    pty.write('printf PTY_MARKER\\n\n')
    const started = Date.now()
    while (!output.includes('PTY_MARKER') && Date.now() - started < 8000) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    pty.kill()
    const exitStarted = Date.now()
    while (!exitInfo && Date.now() - exitStarted < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    expect(output).toContain('PTY_MARKER')
    expect(exitInfo).not.toBeNull()
  }, 15000)

  it('复现：关闭终端后，忽略 SIGHUP 的前台进程也会退出', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'host-pty-hup-'))
    const pidFile = path.join(cwd, 'ignore-hup.pid')
    writeFileSync(
      path.join(cwd, 'hang.js'),
      `process.on('SIGHUP', () => {})\nrequire('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))\nsetInterval(() => {}, 1000)\n`
    )
    const pty = spawnHostPty({ cwd, cols: 80, rows: 24, shell: '/bin/bash' })
    pty.onData(() => {})
    pty.write('node hang.js\n')

    const started = Date.now()
    while (!existsSync(pidFile) && Date.now() - started < 8000) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(existsSync(pidFile)).toBe(true)
    const pid = parseInt(readFileSync(pidFile, 'utf8').trim(), 10)
    expect(isProcessAlive(pid)).toBe(true)
    pty.kill()

    const killStarted = Date.now()
    while (isProcessAlive(pid) && Date.now() - killStarted < 4000) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(isProcessAlive(pid)).toBe(false)
  }, 20000)
})

describe.runIf(isWindows)('spawnHostPty（Windows）', () => {
  it('复现：终端尚未就绪时关闭，node-pty 延后抛出 Signals not supported，host 因未捕获的异常退出', async () => {
    const uncaught: unknown[] = []
    const record = (err: unknown) => uncaught.push(err)
    process.on('uncaughtException', record)
    try {
      for (let i = 0; i < 3; i++) {
        const pty = spawnHostPty({ cwd: tmpdir(), cols: 80, rows: 24 })
        pty.onData(() => {})
        expect(pty.kill()).toBe(true)
      }
      await new Promise((resolve) => setTimeout(resolve, 4000))
    } finally {
      process.off('uncaughtException', record)
    }
    expect(uncaught).toEqual([])
  }, 20_000)

  it('复现：关闭终端 5 秒后，node-pty 仍按旧 PID 结束进程，PID 已被复用时会误结束其他进程；应不再发送', async () => {
    const signaled: number[] = []
    const kill = process.kill.bind(process)
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal !== 0) signaled.push(pid)
      return kill(pid, signal)
    })
    try {
      const pty = spawnHostPty({ cwd: tmpdir(), cols: 80, rows: 24 })
      pty.onData(() => {})
      expect(pty.kill()).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 7000))
      expect(signaled).toEqual([])
    } finally {
      vi.restoreAllMocks()
    }
  }, 20_000)

  it('读写终端，关闭后 shell 与前台进程都退出', async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), '终端 '))
    const pidFile = path.join(cwd, 'front.pid')
    writeFileSync(
      path.join(cwd, 'hang.js'),
      `require('fs').writeFileSync('front.pid', String(process.pid))\nsetInterval(() => {}, 1000)\n`
    )
    const pty = spawnHostPty({ cwd, cols: 80, rows: 24 })
    let output = ''
    pty.onData((data) => (output += data))
    pty.write('echo "MARK-$((40+2))"\r')
    await vi.waitFor(() => expect(output).toContain('MARK-42'), { timeout: 15_000 })
    pty.write('node hang.js\r')
    await vi.waitFor(() => expect(existsSync(pidFile) && readFileSync(pidFile, 'utf8')).toBeTruthy(), {
      timeout: 10_000
    })
    const pid = Number(readFileSync(pidFile, 'utf8'))

    expect(pty.kill()).toBe(true)
    await vi.waitFor(() => expect(isProcessAlive(pid)).toBe(false), { timeout: 5000 })
  }, 40_000)
})

describe('killPtySession', () => {
  let restorePlatform: () => void = () => {}
  afterEach(() => {
    restorePlatform()
    vi.restoreAllMocks()
  })

  it('Windows 上不带信号参数关闭 node-pty，其他平台发 SIGHUP', () => {
    const calls: unknown[][] = []
    const term = { pid: 0, kill: (...args: unknown[]) => void calls.push(args) }
    restorePlatform = stubPlatform('win32')
    killPtySession(term)
    restorePlatform()
    restorePlatform = stubPlatform('linux')
    killPtySession(term)
    expect(calls).toEqual([[], ['SIGHUP']])
  })

  it('进程已不存在（ESRCH）视为终止成功', () => {
    if (process.platform === 'win32') return
    vi.spyOn(process, 'kill').mockImplementation(() => {
      const err = new Error('kill ESRCH') as NodeJS.ErrnoException
      err.code = 'ESRCH'
      throw err
    })
    expect(killPtySession({ pid: 424242, kill: () => {} })).toBe(true)
  })

  it('复现：生产 kill 路径在非 ESRCH 失败且进程仍存活时返回 false 并保留名额语义', () => {
    if (process.platform === 'win32') return
    vi.spyOn(process, 'kill').mockImplementation((_pid: number, signal?: NodeJS.Signals | number) => {
      if (signal === 0) return true
      const err = new Error('kill EPERM') as NodeJS.ErrnoException
      err.code = 'EPERM'
      throw err
    })
    expect(killPtySession({ pid: 424242, kill: () => {} })).toBe(false)
  })
})

describe('resolveSpawnFile', () => {
  it('复现：可执行文件只在 PATH 最后一项时也解析成绝对路径', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'spawn-file-'))
    const first = path.join(root, 'first')
    const last = path.join(root, 'last')
    mkdirSync(first)
    mkdirSync(last)
    const bin = path.join(last, 'powershell.exe')
    writeFileSync(bin, '')
    expect(resolveSpawnFile('powershell.exe', [first, last].join(path.delimiter))).toBe(bin)
  })

  it('复现：chmod 权限不足时说明 spawn-helper 无法修复', () => {
    const message = describeSpawnHelperChmodError('/opt/node-pty/prebuilds/darwin-arm64/spawn-helper', 'EPERM')
    expect(message).toContain('spawn-helper')
    expect(message).toContain('chmod 755')
    expect(describeSpawnHelperChmodError('/tmp/spawn-helper', 'ENOENT')).toBeNull()
  })
})
