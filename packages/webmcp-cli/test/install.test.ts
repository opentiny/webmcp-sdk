import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import packageJson from '../package.json'
import { runInstall, type InstallOptions } from '../src/bridge/install.js'

const EXT_A = 'a'.repeat(32)
const EXT_B = 'b'.repeat(32)

let home: string
let userDataDir: string
let installed: Array<{ spec: string; prefix: string }>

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
    userDataDir,
    installPackage: fakeInstallPackage,
    restartHosts: async () => [],
    env: { PATH: '/usr/bin' },
    ...overrides
  })
}

const manifestPath = () => path.join(userDataDir, 'NativeMessagingHosts', 'com.opentiny.robot_wxt.json')
const readManifest = () => JSON.parse(fs.readFileSync(manifestPath(), 'utf8'))
const wrapperFile = () => path.join(home, 'host', 'native-host')

beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wmi-'))
  home = path.join(base, 'robot-wxt')
  userDataDir = path.join(base, 'profile')
  installed = []
  vi.stubEnv('ROBOT_WXT_HOME', home)
})

afterEach(() => {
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
    const wrapper = fs.readFileSync(wrapperFile(), 'utf8')
    expect(wrapper).toContain(`'${process.execPath}'`)
    expect(wrapper).toContain(`--mode wxt native-host "$@"`)
    expect(wrapper).toContain(`export ROBOT_WXT_HOME='${home}'`)
    expect(fs.statSync(wrapperFile()).mode & 0o111).not.toBe(0)
    expect(report.manifests).toEqual([manifestPath()])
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

  it('包装脚本变化时通知运行中的 host 重启，未变化时不通知', async () => {
    const restartHosts = vi.fn(async () => [])
    await install({ restartHosts })
    expect(restartHosts).toHaveBeenCalledTimes(1)

    await install({ restartHosts })
    expect(restartHosts).toHaveBeenCalledTimes(1)
    expect(installed).toHaveLength(1)
  })

  it('保存终端环境：只保留 PATH、LANG、LC_*，PATH 去掉 npx 临时目录与 node_modules/.bin', async () => {
    await install({
      env: {
        PATH: '/Users/me/.npm/_npx/abc/node_modules/.bin:/opt/homebrew/bin:/work/app/node_modules/.bin:/usr/bin',
        LANG: 'zh_CN.UTF-8',
        LC_ALL: 'zh_CN.UTF-8',
        SECRET_TOKEN: 'x'
      }
    })

    const snapshot = JSON.parse(fs.readFileSync(path.join(home, 'host', 'env.json'), 'utf8'))
    expect(snapshot.env).toEqual({ PATH: '/opt/homebrew/bin:/usr/bin', LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' })
  })

  it('--refresh-env 只刷新环境快照，不安装、不写清单', async () => {
    await install({ refreshEnvOnly: true, extensionIds: [] })
    expect(fs.existsSync(path.join(home, 'host', 'env.json'))).toBe(true)
    expect(installed).toEqual([])
    expect(fs.existsSync(manifestPath())).toBe(false)
  })

  it('拒绝格式不正确的扩展 ID', async () => {
    await expect(install({ extensionIds: ['not-an-id'] })).rejects.toThrow(/扩展 ID 格式不正确/)
    expect(fs.existsSync(manifestPath())).toBe(false)
  })
})
