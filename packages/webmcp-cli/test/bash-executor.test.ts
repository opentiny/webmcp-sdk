import { afterEach, beforeEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { executeBash, BashTimeoutError, BashInvalidParamsError } from '../src/bridge/bash-executor.js'
import { findWindowsBash, listHostShells, resolveShell } from '../src/bridge/host-shells.js'
import { isProcessAlive } from '../src/bridge/process-util.js'
import { isWindows, stubPlatform, stubWindowsLocations } from './helpers/platform.js'

describe('BashExecutor', () => {
  it('应成功执行简单命令并捕获 stdout', async () => {
    const res = await executeBash({ command: 'echo "hello host"' })
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toBe('hello host')
    expect(res.stderr).toBe('')
    expect(res.durationMs).toBeGreaterThanOrEqual(0)
    expect(res.truncated).toBeUndefined()
  })

  it('应捕获非零退出码与 stderr 输出', async () => {
    const res = await executeBash({
      command: 'sh -c "echo error_msg >&2; exit 42"'
    })
    expect(res.exitCode).toBe(42)
    expect(res.stderr).toBe('error_msg')
  })

  it('命令为空时应抛出 BashInvalidParamsError 参数错误', async () => {
    await expect(executeBash({ command: '   ' })).rejects.toBeInstanceOf(BashInvalidParamsError)
    await expect(executeBash({ command: '' })).rejects.toThrow('命令不能为空')
  })

  it('执行超时应被终止并抛出 BashTimeoutError 且子进程被彻底杀死', async () => {
    const pidFile = path.join(os.tmpdir(), `test-bash-timeout-${Date.now()}.pid`).replace(/\\/g, '/')
    let thrownError: any = null
    try {
      await executeBash({
        command: `node -e "const fs = require('fs'); fs.writeFileSync('${pidFile}', String(process.pid)); setTimeout(() => {}, 10000)"`,
        timeoutMs: 150
      })
    } catch (err: any) {
      thrownError = err
    }

    expect(thrownError).toBeInstanceOf(BashTimeoutError)
    expect(thrownError.code).toBe('TIMEOUT')
    expect(thrownError.timeoutMs).toBe(150)
    expect(thrownError.message).toMatch(/超时/)

    // 验证子进程已确实被操作系统终止
    await new Promise((r) => setTimeout(r, 200))
    if (fs.existsSync(pidFile)) {
      const recordedPid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10)
      if (recordedPid) {
        expect(isProcessAlive(recordedPid)).toBe(false)
      }
      try {
        fs.unlinkSync(pidFile)
      } catch {
        // ignore
      }
    }
  })

  it('输出超过 maxBuffer 时应基于 UTF-8 字节精准截断并标记 truncated', async () => {
    // 包含中文字符串：每个汉字占用 3 字节 UTF-8
    const multiByteString = '这是一段用来测试字节截断的中文文本'
    const res = await executeBash({
      command: `echo "${multiByteString}"`,
      maxBuffer: 12
    })
    expect(res.exitCode).toBe(0)
    expect(res.truncated).toBe(true)
    const byteLength = Buffer.byteLength(res.stdout, 'utf8')
    expect(byteLength).toBeLessThanOrEqual(12)
  })

  it('命令结束前应把已经写出的标准输出交给回调，最终结果仍包含这些输出', async () => {
    const chunks: string[] = []
    let settled = false
    const pending = executeBash({
      command: 'echo stream_first; sleep 0.4; echo stream_second',
      timeoutMs: 5000,
      onOutput: (chunk) => {
        if (chunk.stream === 'stdout') chunks.push(chunk.text)
      }
    }).then((res) => {
      settled = true
      return res
    })

    await vi.waitFor(() => {
      expect(chunks.join('')).toContain('stream_first')
    })
    expect(settled).toBe(false)

    const res = await pending
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('stream_first')
    expect(res.stdout).toContain('stream_second')
  })

  it('伪终端模式下，命令结束前应推送已写出的文本，并保留在最终 stdout', async () => {
    if (process.platform === 'win32') return
    const chunks: string[] = []
    let settled = false
    const pending = executeBash({
      command: 'echo tty_first; sleep 0.4; echo tty_second',
      tty: true,
      timeoutMs: 5000,
      onOutput: (chunk) => {
        if (chunk.stream === 'stdout') chunks.push(chunk.text)
      }
    }).then((res) => {
      settled = true
      return res
    })

    await vi.waitFor(() => {
      expect(chunks.join('')).toContain('tty_first')
    })
    expect(settled).toBe(false)

    const res = await pending
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('tty_first')
    expect(res.stdout).toContain('tty_second')
  })

  it('伪终端模式去掉颜色转义，并把分页器固定为 cat', async () => {
    if (process.platform === 'win32') return
    const res = await executeBash({
      command: "printf '\\033[31mred\\033[0m\\n'; printf '%s\\n' \"$GIT_PAGER\"",
      tty: true,
      timeoutMs: 5000
    })
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('red')
    expect(res.stdout).not.toContain('\u001B')
    expect(res.stdout).toContain('cat')
  })

  it('复现：伪终端输出里的 OSC 标题序列应被完整去掉', async () => {
    if (process.platform === 'win32') return
    const res = await executeBash({
      command: "printf '\\033]0;secret-title\\007visible\\n\\033]0;other-title\\033\\\\tail\\n'",
      tty: true,
      timeoutMs: 5000
    })
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('visible')
    expect(res.stdout).toContain('tail')
    expect(res.stdout).not.toContain('secret-title')
    expect(res.stdout).not.toContain('other-title')
    expect(res.stdout).not.toContain('\u001B')
  })

  it('标准输入关闭时，读取 stdin 的命令应读到 EOF 而不是一直等待', async () => {
    const res = await executeBash({ command: 'cat', timeoutMs: 1000 })
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toBe('')
  })

  it('复现：伪终端模式下读取 stdin 的命令应读到 EOF 而不是一直等待', async () => {
    if (process.platform === 'win32') return
    const started = Date.now()
    const res = await executeBash({ command: 'cat', tty: true, timeoutMs: 3000 })
    expect(Date.now() - started).toBeLessThan(2500)
    expect(res.exitCode).toBe(0)
  })

  it('复现：超过 maxBuffer 后仍应继续推送后续输出，最终结果保持截断', async () => {
    const chunks: string[] = []
    const res = await executeBash({
      command: 'node -e "process.stdout.write(\'A\'.repeat(80)); process.stdout.write(\'B\'.repeat(80))"',
      maxBuffer: 40,
      timeoutMs: 5000,
      onOutput: (chunk) => {
        if (chunk.stream === 'stdout') chunks.push(chunk.text)
      }
    })
    expect(res.truncated).toBe(true)
    expect(Buffer.byteLength(res.stdout, 'utf8')).toBeLessThanOrEqual(40)
    expect(chunks.join('')).toContain('B')
    expect(res.stdout.includes('B')).toBe(false)
  })

  it('复现：截断落在 UTF-8 字符中间时，最终结果不应包含替换字符', async () => {
    const res = await executeBash({
      command: 'node -e "process.stdout.write(\'中\')"',
      maxBuffer: 2,
      timeoutMs: 5000
    })
    expect(res.truncated).toBe(true)
    expect(res.stdout.includes('\uFFFD')).toBe(false)
    expect(Buffer.byteLength(res.stdout, 'utf8')).toBeLessThanOrEqual(2)
  })

  it('复现：超时应结束 shell 派生的后台进程，且不等它们关闭管道', async () => {
    if (process.platform === 'win32') return
    const pidFile = path.join(os.tmpdir(), `test-bash-tree-${Date.now()}-${process.pid}.pid`)
    const started = Date.now()
    let thrown: unknown
    let stillAlive = false
    try {
      await executeBash({
        command: `sleep 60 & echo $! > '${pidFile}'; wait`,
        timeoutMs: 500
      })
    } catch (err) {
      thrown = err
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 300))
      if (fs.existsSync(pidFile)) {
        const recordedPid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10)
        stillAlive = Boolean(recordedPid) && isProcessAlive(recordedPid)
        if (stillAlive) {
          try {
            process.kill(-recordedPid, 'SIGKILL')
          } catch {
            try {
              process.kill(recordedPid, 'SIGKILL')
            } catch {
              // 已经退出
            }
          }
        }
      }
    }

    expect(thrown).toBeInstanceOf(BashTimeoutError)
    expect(Date.now() - started).toBeLessThan(8000)
    expect(fs.existsSync(pidFile)).toBe(true)
    expect(stillAlive).toBe(false)
    fs.unlinkSync(pidFile)
  })

  it.runIf(process.platform === 'win32')(
    'Windows 上超时后按时返回；有脱离进程树的后台进程时说明命令可能仍在运行',
    async () => {
      const timeoutOf = (command: string) => executeBash({ command, timeoutMs: 1000 }).catch((err) => err)

      expect((await timeoutOf('sleep 9')).message).toBe('命令执行超时 (1s)')

      const started = Date.now()
      expect((await timeoutOf('sleep 9 & wait')).message).toContain('可能仍在运行')
      expect(Date.now() - started).toBeLessThan(8000)
    },
    20_000
  )

  describe('伪终端模式结束整个命令会话', () => {
    // trap 让 shell 与后台 sleep 都忽略 SIGHUP：PTY 关闭不会结束它们。
    // sleep 有限寿命：修复失效时进程自行结束，测试不对从输出解析出的 PID 发信号
    const command = 'trap "" HUP; echo "shell=$$"; sleep 10 & echo "child=$!"; wait'

    async function runUntilPids(options: { signal?: AbortSignal; timeoutMs?: number }) {
      let output = ''
      let resolvePids!: (pids: number[]) => void
      const pidsReady = new Promise<number[]>((resolve) => (resolvePids = resolve))
      const result = executeBash({
        command,
        tty: true,
        ...options,
        onOutput: (chunk) => {
          output += chunk.text
          // 输出可能在 PID 中间分块，只认以换行结束的整行
          const shell = /^shell=([1-9]\d*)\r?\n/m.exec(output)
          const child = /^child=([1-9]\d*)\r?\n/m.exec(output)
          if (shell && child) resolvePids([Number(shell[1]), Number(child[1])])
        }
      }).catch((err) => err)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const pids = await Promise.race([
          pidsReady,
          result.then((settled) => {
            throw new Error(`命令在输出 PID 前结束：${settled?.message ?? JSON.stringify(settled)}；输出：${output}`)
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`5 秒内没有读到 PID；输出：${output}`)), 5000)
          })
        ])
        return { pids, result }
      } finally {
        clearTimeout(timer)
      }
    }

    async function survivors(pids: number[]): Promise<number[]> {
      for (let i = 0; i < 40 && pids.some(isProcessAlive); i++) await new Promise((r) => setTimeout(r, 50))
      return pids.filter(isProcessAlive)
    }

    it('复现：host 退出时中止 tty 命令，忽略 SIGHUP 的命令与其后台进程仍在运行；应全部结束', async () => {
      if (process.platform === 'win32') return
      const controller = new AbortController()
      const { pids, result } = await runUntilPids({ signal: controller.signal, timeoutMs: 20_000 })

      controller.abort()
      await result
      expect(await survivors(pids)).toEqual([])
    })

    it('复现：tty 命令超时后，忽略 SIGHUP 的命令与其后台进程仍在运行；应全部结束', async () => {
      if (process.platform === 'win32') return
      const { pids, result } = await runUntilPids({ timeoutMs: 1500 })

      expect(await result).toBeInstanceOf(BashTimeoutError)
      expect(await survivors(pids)).toEqual([])
    })
  })

  it('应支持自定义环境变量与工作目录', async () => {
    const res = await executeBash({
      command: 'echo $CUSTOM_VAR',
      env: { CUSTOM_VAR: 'TEST_ROBOT_WXT' }
    })
    expect(res.stdout).toBe('TEST_ROBOT_WXT')
  })

  it('跨平台 resolveShell: POSIX 平台应优先读取 SHELL', () => {
    onTestFinished(() => void vi.unstubAllEnvs())
    vi.stubEnv('SHELL', '/bin/custom_sh')
    expect(resolveShell('darwin')).toBe('/bin/custom_sh')
  })

  it('跨平台 resolveShell: Windows 平台应返回可用 shell（bash.exe 或 powershell.exe）', () => {
    const winShell = resolveShell('win32')
    expect(winShell).toMatch(/(bash\.exe|powershell\.exe)$/i)
  })

  describe('Windows 上选择 bash', () => {
    let restorePlatform: () => void = () => {}
    let root: string

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'win-bash-'))
    })

    afterEach(() => {
      restorePlatform()
      vi.unstubAllEnvs()
    })

    /** 在临时目录里放置空的可执行文件，返回其完整路径 */
    function place(...segments: string[]): string {
      const file = path.join(root, ...segments)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, '')
      return file
    }

    it('复现：PATH 只有 System32 与 Git\\cmd 时选中 WSL 的 bash.exe，命令没有执行；应选 Git for Windows 的 bash', () => {
      const wsl = place('Windows', 'System32', 'bash.exe')
      const git = place('自定义 Git', 'cmd', 'git.exe')
      const bash = place('自定义 Git', 'bin', 'bash.exe')
      stubWindowsLocations(root, [path.dirname(wsl), path.dirname(git)])
      expect(findWindowsBash()).toBe(bash)
      expect(resolveShell('win32')).toBe(bash)
    })

    it('Git 不在 PATH 中时查找默认安装目录；只有 WSL 的 bash.exe 时终端用 PowerShell', () => {
      const wsl = place('Windows', 'System32', 'bash.exe')
      const alias = place('Microsoft', 'WindowsApps', 'bash.exe')
      stubWindowsLocations(root, [path.dirname(wsl), path.dirname(alias)])
      expect(findWindowsBash()).toBeNull()
      expect(resolveShell('win32')).toBe('powershell.exe')

      const bash = place('ProgramFiles', 'Git', 'bin', 'bash.exe')
      expect(findWindowsBash()).toBe(bash)
    })

    it('没有 Git for Windows 时使用 PATH 中其他非 WSL 的 bash.exe', () => {
      const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'win-msys-'))
      const bash = place('msys64', 'usr', 'bin', 'bash.exe')
      stubWindowsLocations(empty, [path.dirname(bash)])
      expect(findWindowsBash()).toBe(bash)
    })

    it('没有 bash 且请求未指定 shell 时不执行，不改用 PowerShell，并列出可用的 shell', async () => {
      const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'win-nobash-'))
      fs.mkdirSync(path.join(workspace, 'src'))
      place('Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      stubWindowsLocations(root, [])
      restorePlatform = stubPlatform('win32')

      await expect(
        executeBash({ command: 'echo (Remove-Item -Recurse -Force src)', workspacePath: workspace })
      ).rejects.toThrow('可用的 shell：powershell')
      expect(fs.existsSync(path.join(workspace, 'src'))).toBe(true)
    })

    it('列出已安装的 shell：bash、pwsh、powershell', () => {
      restorePlatform = stubPlatform('win32')
      stubWindowsLocations(root, [])
      expect(listHostShells()).toEqual([])
      place('Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      expect(listHostShells()).toEqual(['powershell'])
      place('ProgramW6432', 'PowerShell', '7', 'pwsh.exe')
      place('ProgramFiles', 'Git', 'bin', 'bash.exe')
      expect(listHostShells()).toEqual(['bash', 'pwsh', 'powershell'])
    })
  })

  it('请求的 shell 不可用时报参数错误，不换用其他 shell', async () => {
    for (const shell of ['cmd', 'PowerShell', '', null, 1]) {
      await expect(executeBash({ command: 'echo should_not_run', shell: shell as string })).rejects.toBeInstanceOf(
        BashInvalidParamsError
      )
    }
  })

  it.skipIf(isWindows)('macOS 与 Linux 只提供 bash', async () => {
    expect(listHostShells()).toEqual(['bash'])
    expect((await executeBash({ command: 'echo ok', shell: 'bash' })).stdout).toBe('ok')
    await expect(executeBash({ command: 'echo ok', shell: 'pwsh' })).rejects.toThrow('可用的 shell：bash')
  })

  // CI 必须覆盖两种 PowerShell；本机没有安装 PowerShell 7 时只执行 powershell
  const powerShells = ['powershell', 'pwsh'].filter(
    (shell) => process.env.CI || listHostShells().some((s) => s === shell)
  )
  describe.runIf(isWindows).each(powerShells)('在 %s 中执行命令', (shell) => {
    it('按 PowerShell 语法执行，中文、引号与多行内容原样输出', async () => {
      const res = await executeBash({
        shell,
        command: `$name = "项目 'A' & B"\nWrite-Output "名称：$name"\nWrite-Output 'say "hi" 100%'\nnode -e "console.log('外部程序：中文')" # 结尾注释`
      })
      expect(res).toMatchObject({ exitCode: 0, stderr: '' })
      expect(res.stdout.replace(/\r/g, '')).toBe(`名称：项目 'A' & B\nsay "hi" 100%\n外部程序：中文`)
    })

    it('中文经管道传给外部程序时不变成问号', async () => {
      const res = await executeBash({
        shell,
        command: `'管道中文' | node -e 'process.stdin.pipe(process.stdout)'`
      })
      expect(res.stdout).toContain('管道中文')
    })

    it('传出外部程序的退出码；语句失败与语法错误时退出码非零', async () => {
      expect((await executeBash({ shell, command: 'node -e "process.exit(42)"' })).exitCode).toBe(42)
      expect((await executeBash({ shell, command: 'Get-Item ./not-exist' })).exitCode).toBe(1)
      const invalid = await executeBash({ shell, command: 'Write-Output before; if (' })
      expect(invalid.exitCode).not.toBe(0)
      expect(invalid.stdout).not.toContain('before')
      expect((await executeBash({ shell, command: 'node -e "process.exit(3)"; Write-Output ok' })).exitCode).toBe(0)
    })

    it('复现：以 using 或 param 开头的命令报错；应正常执行，退出码规则不变', async () => {
      const using = await executeBash({
        shell,
        command: `# 说明\nusing namespace System.Text\n[StringBuilder]::new("it's ’中文’").ToString()`
      })
      expect(using).toMatchObject({ exitCode: 0, stdout: "it's ’中文’", stderr: '' })
      const param = await executeBash({ shell, command: `param($code = 42)\nnode -e "process.exit($code)"` })
      expect(param).toMatchObject({ exitCode: 42, stderr: '' })
      const attribute = await executeBash({ shell, command: `[OutputType([string])]\nparam($text = 'ok')\n$text` })
      expect(attribute).toMatchObject({ exitCode: 0, stdout: 'ok', stderr: '' })
    })

    it('超时后结束命令启动的进程', async () => {
      const pidFile = path.join(os.tmpdir(), `test-${shell}-timeout-${Date.now()}.pid`)
      await expect(
        executeBash({
          shell,
          command: `node -e "require('fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)" '${pidFile}'`,
          timeoutMs: 8000
        })
      ).rejects.toBeInstanceOf(BashTimeoutError)
      const pid = Number(fs.readFileSync(pidFile, 'utf8'))
      await vi.waitFor(() => expect(isProcessAlive(pid)).toBe(false), 3000)
    }, 20_000)
  })

  it('当 timeoutMs 为 0、负数、NaN 或 Infinity 时应安全回退至默认超时而不立即触发', async () => {
    const resZero = await executeBash({
      command: 'echo safe_timeout',
      timeoutMs: 0
    })
    expect(resZero.stdout).toBe('safe_timeout')

    const resNeg = await executeBash({
      command: 'echo safe_timeout_neg',
      timeoutMs: -500
    })
    expect(resNeg.stdout).toBe('safe_timeout_neg')

    const resNaN = await executeBash({
      command: 'echo safe_timeout_nan',
      timeoutMs: NaN
    })
    expect(resNaN.stdout).toBe('safe_timeout_nan')

    const resInf = await executeBash({
      command: 'echo safe_timeout_inf',
      timeoutMs: Infinity
    })
    expect(resInf.stdout).toBe('safe_timeout_inf')
  })

  it('当 timeoutMs 为超大数值（如 1e12）时应被安全钳制在最大上限，避免 32 位整数溢出导致误杀', async () => {
    const resLarge = await executeBash({
      command: 'echo safe_timeout_large',
      timeoutMs: 1e12
    })
    expect(resLarge.stdout).toBe('safe_timeout_large')
  })
})
