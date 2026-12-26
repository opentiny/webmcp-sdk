import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import packageJson from '../package.json'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  WINDOWS_MANIFEST_KEYS,
  compareVersions,
  formatInstallReport,
  runDoctor,
  runInstall,
  type InstallOptions
} from '../src/bridge/install.js'
import type { WindowsRegistry } from '../src/bridge/windows-registry.js'
import { startReadyHost, stopAllHosts } from './helpers/native-host-harness.js'
import { isWindows } from './helpers/platform.js'

const EXT_A = 'a'.repeat(32)
const EXT_B = 'b'.repeat(32)

let home: string
let userDataDir: string
let installed: Array<{ spec: string; prefix: string }>
let registered: Map<string, string>
let registry: WindowsRegistry

function fakeInstallPackage(spec: string, prefix: string): Promise<void> {
  installed.push({ spec, prefix })
  const entry = path.join(prefix, 'node_modules', '@opentiny', 'webmcp-cli', 'dist', 'bin.js')
  fs.mkdirSync(path.dirname(entry), { recursive: true })
  fs.writeFileSync(entry, '')
  return Promise.resolve()
}

function install(overrides: Partial<InstallOptions> = {}) {
  return runInstall({
    extensionIds: [EXT_A],
    userDataDir: isWindows ? undefined : userDataDir,
    registry,
    installPackage: fakeInstallPackage,
    restartHosts: async () => [],
    env: { PATH: '/usr/bin' },
    ...overrides
  })
}

const manifestPath = () =>
  path.join(
    isWindows ? path.join(home, 'host') : path.join(userDataDir, 'NativeMessagingHosts'),
    'com.opentiny.robot_wxt.json'
  )
const readManifest = () => JSON.parse(fs.readFileSync(manifestPath(), 'utf8'))
const wrapperFile = () => path.join(home, 'host', isWindows ? 'native-host.cmd' : 'native-host')
const runDir = () => path.join(home, 'run')

function stateAfter(exited: Promise<number>, ms: number): Promise<'exited' | 'running'> {
  return Promise.race([
    exited.then(() => 'exited' as const),
    new Promise<'running'>((resolve) => setTimeout(() => resolve('running'), ms))
  ])
}

beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wmi-'))
  home = path.join(base, 'robot-wxt')
  userDataDir = path.join(base, 'profile')
  installed = []
  registered = new Map()
  registry = {
    read: (key) => registered.get(key) ?? null,
    write: (key, value) => void registered.set(key, value)
  }
  vi.stubEnv('ROBOT_WXT_HOME', home)
})

afterEach(() => {
  stopAllHosts()
  vi.unstubAllEnvs()
})

describe('install 安装本机组件', () => {
  it('安装当前版本，写包装脚本，清单的 path 指向包装脚本并与已有 allowed_origins 合并', async () => {
    fs.mkdirSync(path.dirname(manifestPath()), { recursive: true })
    fs.writeFileSync(manifestPath(), JSON.stringify({ allowed_origins: [`chrome-extension://${EXT_B}/`] }))

    const report = await install()

    expect(installed).toEqual([
      { spec: `@opentiny/webmcp-cli@${packageJson.version}`, prefix: path.join(home, 'host', packageJson.version) }
    ])
    expect(readManifest()).toMatchObject({
      name: 'com.opentiny.robot_wxt',
      type: 'stdio',
      path: wrapperFile(),
      allowed_origins: [`chrome-extension://${EXT_B}/`, `chrome-extension://${EXT_A}/`]
    })
    expect(report.manifests).toEqual([manifestPath()])
    if (isWindows) return
    const wrapper = fs.readFileSync(wrapperFile(), 'utf8')
    expect(wrapper).toContain(`'${process.execPath}'`)
    expect(wrapper).toContain(`--mode wxt native-host "$@"`)
    expect(wrapper).toContain(`export ROBOT_WXT_HOME='${home}'`)
    expect(fs.statSync(wrapperFile()).mode & 0o111).not.toBe(0)
  })

  it('已安装更高版本时不改包装脚本、不重新安装，只合并清单；--force 才降级', async () => {
    fs.mkdirSync(path.join(home, 'host'), { recursive: true })
    fs.writeFileSync(path.join(home, 'host', 'install.json'), JSON.stringify({ version: '99.0.0' }))
    fs.writeFileSync(wrapperFile(), 'newer wrapper')

    const report = await install({ extensionIds: [EXT_B] })
    expect(report.keptNewerVersion).toBe('99.0.0')
    expect(installed).toEqual([])
    expect(fs.readFileSync(wrapperFile(), 'utf8')).toBe('newer wrapper')
    expect(readManifest().allowed_origins).toEqual([`chrome-extension://${EXT_B}/`])

    await install({ force: true })
    expect(installed).toHaveLength(1)
    expect(fs.readFileSync(wrapperFile(), 'utf8')).toContain('native-host')
  })

  it('包装脚本变化时通知运行中的 host 重启，即使版本相同', async () => {
    const host = await startReadyHost(runDir(), { hostVersion: packageJson.version })

    const report = await install({ restartHosts: undefined })

    expect(report.restarts).toMatchObject([{ outcome: 'restarted' }])
    await expect(host.exited).resolves.toBe(0)
  })

  it('包装脚本未变且 host 已是安装的版本时不通知', async () => {
    await install()
    const host = await startReadyHost(runDir(), { hostVersion: packageJson.version })

    const report = await install({ restartHosts: undefined })

    expect(report.restarts).toEqual([])
    expect(await stateAfter(host.exited, 100)).toBe('running')
    expect(installed).toHaveLength(1)
  })

  it('复现：上次 install 写完包装脚本后中断，重跑时包装脚本未变，仍在运行旧版本的 host 没有收到重启通知', async () => {
    await install()
    const host = await startReadyHost(runDir(), { hostVersion: '0.0.1' })

    const report = await install({ restartHosts: undefined })

    expect(report.restarts).toMatchObject([{ outcome: 'restarted' }])
    await expect(host.exited).resolves.toBe(0)
  })

  it.skipIf(isWindows)('复现：发现运行中的 host 出错时整个 install 报失败；应保留已完成的安装，把错误记为一次通知失败', async () => {
    fs.mkdirSync(runDir(), { recursive: true, mode: 0o755 })
    fs.chmodSync(runDir(), 0o755)

    const report = await install({ restartHosts: undefined })

    expect(readManifest().path).toBe(wrapperFile())
    expect(report.restarts).toMatchObject([{ outcome: 'failed', detail: expect.stringContaining('权限') }])
    expect(formatInstallReport(report)).toContain('重启失败')
  })

  it('保存终端环境：只保留 PATH、LANG、LC_*，PATH 去掉 npx 临时目录与 node_modules/.bin', async () => {
    await install({
      env: {
        PATH: [
          '/Users/me/.npm/_npx/abc/node_modules/.bin',
          '/opt/homebrew/bin',
          '/work/app/node_modules/.bin',
          '/usr/bin'
        ].join(path.delimiter),
        LANG: 'zh_CN.UTF-8',
        LC_ALL: 'zh_CN.UTF-8',
        SECRET_TOKEN: 'x'
      }
    })

    const snapshot = JSON.parse(fs.readFileSync(path.join(home, 'host', 'env.json'), 'utf8'))
    expect(snapshot.env).toEqual({
      PATH: ['/opt/homebrew/bin', '/usr/bin'].join(path.delimiter),
      LANG: 'zh_CN.UTF-8',
      LC_ALL: 'zh_CN.UTF-8'
    })
  })

  it('--refresh-env 只刷新环境快照，不安装、不写清单', async () => {
    await install({ refreshEnvOnly: true, extensionIds: [], userDataDir: undefined })
    expect(fs.existsSync(path.join(home, 'host', 'env.json'))).toBe(true)
    expect(installed).toEqual([])
    expect(fs.existsSync(manifestPath())).toBe(false)
  })

  it('复现：未安装的机器上执行 --refresh-env 也输出「本机组件已安装」；应只报告环境快照', async () => {
    const output = formatInstallReport(await install({ refreshEnvOnly: true, extensionIds: [], userDataDir: undefined }))

    expect(output).not.toContain('已安装')
    expect(output).toContain(path.join(home, 'host', 'env.json'))
  })

  it('拒绝格式不正确的扩展 ID', async () => {
    await expect(install({ extensionIds: ['not-an-id'] })).rejects.toThrow(/扩展 ID 格式不正确/)
    expect(fs.existsSync(manifestPath())).toBe(false)
  })

  it('复现：参数错误的 install 也会覆盖终端环境快照；应在校验通过后才保存', async () => {
    const snapshotFile = path.join(home, 'host', 'env.json')
    fs.mkdirSync(path.dirname(snapshotFile), { recursive: true })
    fs.writeFileSync(snapshotFile, '{"savedAt":"before","env":{"PATH":"/opt/good/bin"}}')

    await expect(install({ extensionIds: ['not-an-id'], env: { PATH: '/tmp/ci-only/bin' } })).rejects.toThrow()
    await expect(install({ extensionIds: [], env: { PATH: '/tmp/ci-only/bin' } })).rejects.toThrow()
    expect(fs.readFileSync(snapshotFile, 'utf8')).toContain('/opt/good/bin')
  })

  it('--refresh-env 与 --extension-id、--force 等安装选项同时使用时报错，不安装也不刷新快照', async () => {
    await expect(install({ refreshEnvOnly: true })).rejects.toThrow(/--refresh-env/)
    await expect(install({ refreshEnvOnly: true, extensionIds: [], force: true })).rejects.toThrow(/--refresh-env/)
    expect(fs.existsSync(path.join(home, 'host', 'env.json'))).toBe(false)
    expect(installed).toEqual([])
  })

  it('复现：已有清单是写入中断留下的半份 JSON 时被当成不存在，覆盖后丢失其他扩展的授权；应报错并保留原文件', async () => {
    const broken = `{"allowed_origins": ["chrome-extension://${EXT_B}/`
    fs.mkdirSync(path.dirname(manifestPath()), { recursive: true })
    fs.writeFileSync(manifestPath(), broken)

    await expect(install()).rejects.toThrow(/清单/)
    expect(fs.readFileSync(manifestPath(), 'utf8')).toBe(broken)
    expect(fs.existsSync(wrapperFile())).toBe(false)

    fs.writeFileSync(manifestPath(), JSON.stringify({ allowed_origins: 'not-an-array' }))
    await expect(install()).rejects.toThrow(/allowed_origins/)
  })

  it('复现：install.json 损坏时被当成未安装，跳过防降级检查；应报错，加 --force 才覆盖', async () => {
    fs.mkdirSync(path.join(home, 'host'), { recursive: true })
    fs.writeFileSync(path.join(home, 'host', 'install.json'), '{"version": "99.')
    fs.writeFileSync(wrapperFile(), 'newer wrapper')

    await expect(install()).rejects.toThrow(/install\.json/)
    expect(fs.readFileSync(wrapperFile(), 'utf8')).toBe('newer wrapper')

    await install({ force: true })
    expect(fs.readFileSync(wrapperFile(), 'utf8')).toContain('native-host')
  })

  it('复现：npm 安装期间更高版本完成了安装，之后旧安装器覆盖包装脚本与 install.json；应在写入前重读版本，保留更高版本', async () => {
    let restartTarget: unknown
    const report = await install({
      installPackage: async (spec, prefix) => {
        fs.mkdirSync(path.join(home, 'host'), { recursive: true })
        fs.writeFileSync(path.join(home, 'host', 'install.json'), JSON.stringify({ version: '99.0.0' }))
        fs.writeFileSync(wrapperFile(), 'newer wrapper')
        await fakeInstallPackage(spec, prefix)
      },
      restartHosts: async (target) => {
        restartTarget = target
        return []
      }
    })

    expect(report.keptNewerVersion).toBe('99.0.0')
    expect(fs.readFileSync(wrapperFile(), 'utf8')).toBe('newer wrapper')
    expect(JSON.parse(fs.readFileSync(path.join(home, 'host', 'install.json'), 'utf8')).version).toBe('99.0.0')
    expect(readManifest().allowed_origins).toEqual([`chrome-extension://${EXT_A}/`])
    expect(restartTarget).toEqual({ version: '99.0.0', wrapperChanged: false })
  })
})

describe.runIf(isWindows)('install 与 doctor（Windows）', () => {
  /** 与浏览器相同：经 cmd.exe 启动包装脚本，并附带扩展来源与窗口句柄两个参数 */
  const wrapperArgs = () => ['/d', '/s', '/c', `""${wrapperFile()}" chrome-extension://${EXT_A}/ --parent-window=0"`]

  function installEntry(source: string) {
    return async (spec: string, prefix: string) => {
      await fakeInstallPackage(spec, prefix)
      const dist = path.join(prefix, 'node_modules', '@opentiny', 'webmcp-cli', 'dist')
      fs.writeFileSync(path.join(dist, 'package.json'), '{"type":"commonjs"}')
      fs.writeFileSync(path.join(dist, 'bin.js'), source)
    }
  }

  it('三个浏览器的注册表键都指向同一份清单；键原先指向其他清单时合并其中的扩展 ID', async () => {
    const other = path.join(path.dirname(home), 'other.json')
    fs.writeFileSync(other, JSON.stringify({ allowed_origins: [`chrome-extension://${EXT_B}/`] }))
    registered.set(WINDOWS_MANIFEST_KEYS[2].key, other)

    const report = await install()

    expect([...registered.keys()].sort()).toEqual([
      'HKCU\\Software\\Chromium\\NativeMessagingHosts\\com.opentiny.robot_wxt',
      'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.opentiny.robot_wxt',
      'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.opentiny.robot_wxt'
    ])
    expect(new Set(registered.values())).toEqual(new Set([manifestPath()]))
    expect(readManifest()).toMatchObject({
      path: wrapperFile(),
      allowed_origins: [`chrome-extension://${EXT_B}/`, `chrome-extension://${EXT_A}/`]
    })
    expect(formatInstallReport(report)).toContain(WINDOWS_MANIFEST_KEYS[0].key)
  })

  it('注册表工具不可用时在安装前报错，不写任何文件', async () => {
    registry.read = () => {
      throw new Error('无法读取注册表')
    }
    await expect(install()).rejects.toThrow('无法读取注册表')
    expect(installed).toEqual([])
    expect(fs.existsSync(path.join(home, 'host'))).toBe(false)
  })

  it('--user-data-dir 在 install 与 doctor 中都报不支持', async () => {
    await expect(install({ userDataDir })).rejects.toThrow('--user-data-dir')
    await expect(runDoctor({ registry, userDataDir })).rejects.toThrow('--user-data-dir')
  })

  it('路径含中文、空格与 & % ! ^ 时，包装脚本能启动入口并传递参数与 ROBOT_WXT_HOME', async () => {
    home = path.join(path.dirname(home), "张三 & (100%)! ^'x")
    vi.stubEnv('ROBOT_WXT_HOME', home)
    await install({
      installPackage: installEntry(
        'console.log(JSON.stringify({ args: process.argv.slice(2), home: process.env.ROBOT_WXT_HOME }))'
      )
    })
    expect(fs.readFileSync(wrapperFile(), 'utf8')).not.toMatch(/[^\r]\n/)

    vi.stubEnv('ROBOT_WXT_HOME', undefined)
    const result = spawnSync('cmd.exe', wrapperArgs(), { windowsVerbatimArguments: true, encoding: 'utf8' })

    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual({
      args: ['--mode', 'wxt', 'native-host', `chrome-extension://${EXT_A}/`, '--parent-window=0'],
      home
    })
  })

  it('host 运行期间包装脚本被新版本替换，host 退出后 cmd.exe 不执行新文件中的内容', async () => {
    await install({
      installPackage: installEntry('process.stdin.on("end", () => process.exit(0)).resume(); console.log("ready")')
    })
    const child = spawn('cmd.exe', wrapperArgs(), { windowsVerbatimArguments: true })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    const closed = new Promise((resolve) => child.once('close', resolve))
    await vi.waitFor(() => expect(output).toContain('ready'), { timeout: 10_000 })

    fs.writeFileSync(`${wrapperFile()}.new`, 'echo REPLACED\r\n'.repeat(200))
    fs.renameSync(`${wrapperFile()}.new`, wrapperFile())
    child.stdin.end()

    expect(await closed).toBe(0)
    expect(output.trim()).toBe('ready')
  }, 20_000)

  it('复现：doctor 查找 .config 目录，已安装仍报告没有清单；应按注册表报告各浏览器的登记情况', async () => {
    await install()
    registered.delete(WINDOWS_MANIFEST_KEYS[1].key)
    registered.set(WINDOWS_MANIFEST_KEYS[2].key, path.join(home, 'gone.json'))

    const output = await runDoctor({ registry })

    expect(output).toContain(`Google Chrome：${manifestPath()}`)
    expect(output).toContain(`chrome-extension://${EXT_A}/`)
    expect(output).toMatch(/Chromium：未登记/)
    expect(output).toMatch(/Microsoft Edge：注册表登记的清单不存在（.*gone\.json）/)
    expect(output).not.toContain('.config')
  })
})

describe('compareVersions 按 SemVer 判断新旧', () => {
  it('复现：已装 0.2.0-alpha.2 时安装 alpha.10 被当成降级；预发布标识应逐段比较，数字段按数值', () => {
    // SemVer 2.0.0 §11 给出的优先级示例，从低到高
    const ordered = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0'
    ]
    for (let i = 0; i < ordered.length - 1; i++) {
      expect(compareVersions(ordered[i], ordered[i + 1]), `${ordered[i]} < ${ordered[i + 1]}`).toBeLessThan(0)
      expect(compareVersions(ordered[i + 1], ordered[i]), `${ordered[i + 1]} > ${ordered[i]}`).toBeGreaterThan(0)
    }
    expect(compareVersions('0.2.0-alpha.10', '0.2.0-alpha.2')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0-alpha-beta.1', '1.0.0-alpha-beta.1')).toBe(0)
    expect(compareVersions('1.0.0+build.5', '1.0.0+build.9')).toBe(0)
  })
})

// Windows 上经 PowerShell 查询进程命令行，首次启动可能超过默认的 5 秒
describe('install 与 doctor 检查旧版残留', { timeout: 20_000 }, () => {
  const children: ChildProcess[] = []
  afterEach(() => {
    for (const child of children.splice(0)) child.kill('SIGKILL')
  })

  function startProcess(args: string[]): number {
    const child = spawn(args[0], args.slice(1), { stdio: 'ignore' })
    children.push(child)
    return child.pid!
  }

  const stopCommand = (pid: number) => (isWindows ? `taskkill /PID ${pid}` : `kill ${pid}`)

  function writeLegacyPid(pid: number) {
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, 'daemon.pid'), String(pid))
  }

  it('PID 文件指向旧守护进程时提示可以 kill', async () => {
    const pid = startProcess([process.execPath, '-e', 'setTimeout(() => {}, 30000)', 'bin.js', '--mode', 'wxt', 'daemon'])
    writeLegacyPid(pid)

    expect(await runDoctor({ registry })).toContain(stopCommand(pid))
  })

  it('复现：从旧版升级时 install 不提旧守护进程与 Token 文件，只有 doctor 才提示；应在安装结果中提示，且不代为清理', async () => {
    const pid = startProcess([process.execPath, '-e', 'setTimeout(() => {}, 30000)', 'bin.js', '--mode', 'wxt', 'daemon'])
    writeLegacyPid(pid)
    const tokenFile = path.join(home, 'bridge-token')
    fs.writeFileSync(tokenFile, 'sentinel-secret')

    const output = formatInstallReport(await install())

    expect(output).toContain(stopCommand(pid))
    expect(output).toContain(tokenFile)
    expect(output).toContain('MCP 配置')
    expect(output).not.toContain('sentinel-secret')
    expect(fs.existsSync(tokenFile)).toBe(true)
    expect(() => process.kill(pid, 0)).not.toThrow()
    expect(await runDoctor({ registry })).toContain(tokenFile)
  })

  it('复现：旧 daemon.pid 无法读取时 install 与 doctor 报错退出；应照常完成，并继续提示 Token 文件', async () => {
    // 目录让 readFileSync 稳定失败，root 用户下同样有效
    fs.mkdirSync(path.join(home, 'daemon.pid'), { recursive: true })
    const tokenFile = path.join(home, 'bridge-token')
    fs.writeFileSync(tokenFile, 'sentinel-secret')

    const output = formatInstallReport(await install())
    expect(output).toContain('已安装')
    expect(output).toContain(path.join(home, 'daemon.pid'))
    expect(output).toContain(tokenFile)
    expect(await runDoctor({ registry })).toContain(tokenFile)
  })

  it('复现：旧 daemon.pid 无法读取时 --refresh-env 报错退出；应照常保存环境快照', async () => {
    fs.mkdirSync(path.join(home, 'daemon.pid'), { recursive: true })
    await install({ refreshEnvOnly: true, extensionIds: [], userDataDir: undefined })
    expect(fs.existsSync(path.join(home, 'host', 'env.json'))).toBe(true)
  })

  it('复现：旧守护进程在安装期间退出时，install 仍建议 kill 该 PID；应按安装完成后的状态提示', async () => {
    const pid = startProcess([process.execPath, '-e', 'setTimeout(() => {}, 30000)', 'bin.js', '--mode', 'wxt', 'daemon'])
    writeLegacyPid(pid)
    const child = children[children.length - 1]

    const report = await install({
      installPackage: async (spec, prefix) => {
        await fakeInstallPackage(spec, prefix)
        const exited = new Promise((resolve) => child.once('exit', resolve))
        child.kill('SIGKILL')
        await exited
      }
    })
    expect(formatInstallReport(report)).not.toContain(stopCommand(pid))
  })

  it('没有旧版残留时 install 不输出清理提示', async () => {
    expect(formatInstallReport(await install())).not.toContain('旧版')
  })

  it('复现：重启电脑后 PID 文件残留、该 PID 被无关进程占用时，doctor 仍建议 kill；应说明 PID 文件已过期', async () => {
    const pid = startProcess([process.execPath, '-e', 'setTimeout(() => {}, 30000)'])
    writeLegacyPid(pid)

    const output = await runDoctor({ registry })
    expect(output).not.toContain(stopCommand(pid))
    expect(output).toContain('已过期')
  })
})
